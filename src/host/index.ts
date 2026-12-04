import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Schema from '@deepseek-ai/schemastery';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { WorkflowService } from './service.js';
import { WorkflowRpcService } from './rpc.js';
import { parseSkill } from './skill.js';
import { transformSkillBody } from './skill-body.js';
import { WORKFLOW_COMMAND_BODY, WORKFLOW_COMMAND_USAGE } from './command.js';
import { dispatch, type WorkflowHostService } from './dispatch.js';
import { isAutoSubagentModel } from './settings.js';
import type { ApprovalPort, HostApprovalOutcome, ServiceCallOptions } from './service-api.js';
import { validateEvalInput } from './service-helpers.js';
import { CompileError } from '../core/compile.js';
import {
  LIST_MODELS_TOOL_DESCRIPTION,
  LIST_MODELS_TOOL_NAME,
  LIST_MODELS_TOOL_OUTPUT_SCHEMA,
  LIST_MODELS_TOOL_PARAMETERS,
  WORKFLOW_MODELS_TOOL_DESCRIPTION,
  WORKFLOW_MODELS_TOOL_NAME,
  WORKFLOW_MODELS_TOOL_OUTPUT_SCHEMA,
  WORKFLOW_MODELS_TOOL_PARAMETERS,
  WORKFLOW_TOOL_NAMES,
  WORKFLOW_TOOL_PARAMETERS,
  WORKFLOW_TOOL_OUTPUT_SCHEMAS,
  WORKFLOW_TOOL_DESCRIPTIONS,
  amendWorkflowNeedsSkill,
  applyListModelsBudget,
  applyToolBudget,
  createWorkflowNeedsSkill,
  formatListModelsOutput,
  formatToolOutput,
  type WorkflowToolName,
} from './tool-contracts.js';

export const name = 'dsh-workflow';
export const inject = [
  'agents', 'subagents', 'sessionPersistence', 'sessionQuery', 'ptcRuntime', 'sandboxPolicy',
  'sandbox', 'subprocess', 'workingDirectory', 'fs', 'tools', 'skills', 'commands', 'llm',
  'typertGateway', 'approval',
];
export const Config = Schema.object({ dataDir: Schema.string().default('') });

/** compaction 之后模型不再看得见技能正文：把「已加载」重新关掉，与 Edit 要求重读同义。 */
const COMPACTION_EVENTS = new Set(['compaction/start', 'compaction/end', 'compaction/prune', 'compaction/summary']);

const SOURCE_MESSAGES = {
  createMissing: 'No workflow source arrived. Pass `script` for a one-off script written inline, or `path` for a script file on disk.',
  createConflict: 'Provide exactly one workflow source: `script` or `path`. Passing more than one is ambiguous.',
  amendConflict: 'Provide at most one revised script: `path` or `script`. Passing both is ambiguous; omit both to keep the predecessor\'s script.',
  fillConflict: 'Provide exactly one body source: `script` for the hole\'s statements written inline, or `path` for a file holding them.',
  evalConflict: 'Provide exactly one snippet source: `code` for the snippet inline, or `path` for a file holding it.',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateToolInput(toolName: WorkflowToolName, args: unknown): void {
  const input = isRecord(args) ? args : {};
  const present = (fields: string[]) => fields.filter(field => input[field] !== undefined);
  switch (toolName) {
    case 'CreateWorkflow': {
      const sources = present(['script', 'path']);
      if (sources.length === 0) throw new Error(SOURCE_MESSAGES.createMissing);
      if (sources.length > 1) throw new Error(SOURCE_MESSAGES.createConflict);
      return;
    }
    case 'AmendWorkflow':
      if (input.script !== undefined && input.path !== undefined) throw new Error(SOURCE_MESSAGES.amendConflict);
      return;
    case 'FillWorkflowHole':
      if (present(['script', 'path']).length !== 1) throw new Error(SOURCE_MESSAGES.fillConflict);
      return;
    case 'EvalWorkflowSnippet':
      validateEvalInput(input);
      if (present(['code', 'path']).length !== 1) throw new Error(SOURCE_MESSAGES.evalConflict);
      return;
    default:
      return;
  }
}

function needsSkill(toolName: WorkflowToolName, args: unknown): boolean {
  switch (toolName) {
    case 'CreateWorkflow': return createWorkflowNeedsSkill(args);
    case 'AmendWorkflow': return amendWorkflowNeedsSkill(args);
    case 'FillWorkflowHole':
    case 'EvalWorkflowSnippet':
      return true;
    default:
      return false;
  }
}

function skillNotLoaded(toolName: WorkflowToolName): string {
  return `${toolName} needs the \`dynamic-workflows\` skill loaded in this session before it accepts a script. Call the Skill tool with skill "dynamic-workflows" first — it carries the facade declarations the script is checked against, the authoring rules and this tool's full contract — then call ${toolName} again. Nothing was started.`;
}

/**
 * 模型面工具一律以 `origin:'tool'` 进入 service：审批通道是 dsh 的 `ctx.approval.request`
 * （headless 时 fail closed），WorkflowCenter 只是这个请求的展示与应答者。面板存在与否
 * 不改变工具 origin——`approval/request` 监听器负责把请求投影给面板。
 */
function toolCallOptions(toolName: WorkflowToolName, exec: any): ServiceCallOptions {
  return { origin: 'tool', toolName, ...(exec?.callId ? { toolCallId: String(exec.callId) } : {}) };
}

function resolveLiveParent(service: WorkflowHostService, exec: any): any {
  const agent = exec?.agent;
  const id = typeof agent?.id === 'string' ? agent.id : '';
  if (id === '') return agent;
  try { return service.parent(id); } catch { return agent; }
}

async function runTool(service: WorkflowHostService, toolName: WorkflowToolName, args: any, exec: any): Promise<unknown> {
  const options = toolCallOptions(toolName, exec);
  // `exec.agent` is the tool-scope agent handed to `execute`; in the Desktop it can be a
  // facade without the durable `session.header` that `ctx.subagents.startActivation`
  // reads (`childSessionMeta` → `parent.session.header.id`). Resolve the exact live agent
  // from `ctx.agents` by id, falling back to the facade only when the session is gone.
  const parent = resolveLiveParent(service, exec);
  switch (toolName) {
    case 'CreateWorkflow':
      return service.create(parent, args, exec.signal, options);
    case 'AmendWorkflow':
      return service.amend(parent, args, exec.signal, options);
    case 'FillWorkflowHole':
      return service.fill(
        parent,
        {
          runId: String(args.run_id),
          holeId: String(args.hole_id),
          ...(args.script !== undefined ? { script: args.script } : {}),
          ...(args.path !== undefined ? { path: args.path } : {}),
        },
        exec.signal,
        options,
      );
    case 'GetWorkflowRun':
      return service.toolSnapshot(parent, String(args.run_id));
    case 'ListWorkflowRuns':
      return service.list(parent, {
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
        ...(args.statuses !== undefined ? { statuses: args.statuses } : {}),
        projection: 'tool',
      });
    case 'ResumeWorkflowRun':
      return service.resume(parent, String(args.run_id), exec.signal, options);
    case 'ResolveWorkflowQuestion':
      return service.answer(parent, String(args.question_id), String(args.answer));
    case 'EvalWorkflowSnippet':
      // snippet 的第四参同样是调用身份：authorize 用 toolName/callId 登记 hostPending，
      // 没有它 dsh 的 approval/request 会退化成 `eval`，面板无法按 `EvalWorkflowSnippet:<callId>` 取回。
      return service.snippet(
        parent,
        {
          ...(args.code !== undefined ? { code: args.code } : {}),
          ...(args.path !== undefined ? { path: args.path } : {}),
          ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
        },
        exec.signal,
        options,
      );
    default:
      throw new Error(`Unknown workflow tool: ${String(toolName)}`);
  }
}

/** service 的编译失败若以 `CompileError` 逃逸，仍按工具契约回传结构化诊断。 */
function compileFailure(toolName: WorkflowToolName, error: CompileError): Record<string, unknown> {
  return {
    ok: false,
    diagnostics: error.diagnostics,
    response: `${toolName} could not compile the workflow script. Fix the diagnostics below and resubmit; nothing was started.`,
  };
}

export async function apply(ctx: any, config: { dataDir?: string } = {}) {
  const home = config.dataDir || resolveDshHome();
  // 直接按契约类型接收：接口一旦漂移（例如审批桥退回 optional）这里就编译失败，而不是
  // 被 `as unknown as` 掩盖到运行时。
  const service: WorkflowHostService = new WorkflowService(ctx, home);
  // cleanup 必须早于任何可能失败的操作（读技能、注册工具）：否则 apply 抛错时会漏掉 SQLite 句柄。
  ctx.effect(() => () => service.close());
  ctx.effect(() => ctx.subagents.registerProvider(service.backend));

  const loaded = new Set<string>();
  ctx.on('tools/result', (exec: any, result: any) => {
    if (exec?.name === 'skill' && exec.arguments?.name === 'dynamic-workflows' && !result?.isError && exec.agent) {
      loaded.add(exec.agent.id);
    }
  });
  ctx.on('session/event', (session: any, event: any) => {
    if (COMPACTION_EVENTS.has(event?.type)) loaded.delete(session?.id);
  });

  const base = fileURLToPath(new URL('../../', import.meta.url));
  try {
    const skill = parseSkill(await fs.readFile(path.join(base, 'skills/dynamic-workflows/SKILL.md'), 'utf8'));
    const body = transformSkillBody(skill.body);
    const content = skill.whenToUse ? `## When to use\n\n${skill.whenToUse}\n\n${body}` : body;
    ctx.effect(() => ctx.skills.register({
      name: 'dynamic-workflows',
      description: skill.description,
      ...(skill.whenToUse ? { whenToUse: skill.whenToUse } : {}),
      source: 'bundled',
      content,
      resourceBase: { kind: 'directory', path: path.join(base, 'skills/dynamic-workflows') },
    }));
  } catch (error) {
    // 技能缺失不能拖垮整个 host entry：工具、RPC 与命令仍然注册，缺的只是创作说明。
    ctx.logger.warn(`dsh-workflow: could not load the bundled dynamic-workflows skill; tools remain registered: ${String(error)}`);
  }

  const approval = (() => {
    try {
      return ctx.get?.('approval') ?? ctx.approval;
    } catch {
      return undefined;
    }
  })();
  const approvalPort: ApprovalPort = {
    available: () => typeof approval?.request === 'function',
    request: request => approval.request(request),
  };
  service.setApprovalPort?.(approvalPort);
  // dsh 的审批请求到达时，面板订阅者就是应答者；没有订阅者时交回 dsh 自己的 answerer 链
  // （headless 会话因此 fail closed，而不是被插件静默放行）。监听器只回 dsh 认的四个结果，
  // 会话级授权由 service 按 `${owner}:${operation}` 另记，绝不把 `allowed-session` 交出去。
  ctx.on('approval/request', async (request: any, next: any) => {
    if (!WORKFLOW_TOOL_NAMES.includes(request?.toolName)) return next();
    if (!service.hasPanelSubscribers()) return next();
    const outcome: HostApprovalOutcome = await service.presentApprovalRequest(request);
    return outcome;
  }, { prepend: true });

  ctx.on('agent/created', ({ agent }: any) => {
    service.syncSessionToolGate(agent);
  });

  for (const toolName of WORKFLOW_TOOL_NAMES) {
    ctx.effect(() => ctx.tools.register({
      name: toolName,
      description: WORKFLOW_TOOL_DESCRIPTIONS[toolName],
      parameters: WORKFLOW_TOOL_PARAMETERS[toolName],
      output: {
        schema: WORKFLOW_TOOL_OUTPUT_SCHEMAS[toolName],
        render: (_args: unknown, value: unknown) => [
          { type: 'text', text: formatToolOutput(toolName, value) },
        ],
      },
      async execute(args: unknown, exec: any) {
        if (!exec.agent) throw new Error('Workflow tools require a live DSH session');
        service.assertToolExecutionAllowed(exec.agent, toolName);
        // 入参冲突在进 service 之前就抛：这是模型调用错误，不是编译结果，不能折叠成 ok:false。
        validateToolInput(toolName, args);
        if (needsSkill(toolName, args) && !loaded.has(exec.agent.id)) throw new Error(skillNotLoaded(toolName));
        try {
          const value = await runTool(service, toolName, args, exec);
          return applyToolBudget(toolName, value);
        } catch (error) {
          // 只接住编译失败：审批拒绝、所有权、运行期错误必须原样抛给 dsh 的调用方。
          if (error instanceof CompileError) return applyToolBudget(toolName, compileFailure(toolName, error));
          throw error;
        }
      },
    }));
  }

  ctx.effect(() => ctx.tools.register({
    name: LIST_MODELS_TOOL_NAME,
    description: LIST_MODELS_TOOL_DESCRIPTION,
    parameters: LIST_MODELS_TOOL_PARAMETERS,
    output: {
      schema: LIST_MODELS_TOOL_OUTPUT_SCHEMA,
      render: (_args: unknown, value: unknown) => [
        { type: 'text', text: formatListModelsOutput(value) },
      ],
    },
    async execute(args: unknown, exec: any) {
      if (!exec.agent) throw new Error('Workflow tools require a live DSH session');
      service.assertToolExecutionAllowed(exec.agent, LIST_MODELS_TOOL_NAME);
      if (args !== undefined) {
        if (!isRecord(args) || Object.keys(args).length > 0) {
          throw new Error('ListModels takes no arguments.');
        }
      }
      if (typeof service.listModels !== 'function') {
        throw new Error(
          'model_catalog_unavailable: this session cannot list models — the host did not provide a model catalog. This is a capability gap, not an empty configuration. Omit `subagent_model` on CreateWorkflow and AmendWorkflow; the workflow\'s subagents will run on the session model.',
        );
      }
      const parent = resolveLiveParent(service, exec);
      const value = await service.listModels(parent);
      return applyListModelsBudget(value);
    },
  }));

  ctx.effect(() => ctx.tools.register({
    name: WORKFLOW_MODELS_TOOL_NAME,
    description: WORKFLOW_MODELS_TOOL_DESCRIPTION,
    parameters: WORKFLOW_MODELS_TOOL_PARAMETERS,
    output: {
      schema: WORKFLOW_MODELS_TOOL_OUTPUT_SCHEMA,
      render: (_args: unknown, value: any) => [
        { type: 'text', text: typeof value?.summary === 'string' ? value.summary : JSON.stringify(value) },
      ],
    },
    async execute(args: unknown, exec: any) {
      if (!exec.agent) throw new Error('Workflow tools require a live DSH session');
      service.assertToolExecutionAllowed(exec.agent, WORKFLOW_MODELS_TOOL_NAME);
      if (typeof service.manageWorkflowModels !== 'function') {
        throw new Error('Workflow model preferences are unavailable in this host');
      }
      return await service.manageWorkflowModels(isRecord(args) ? args : {});
    },
  }));

  for (const existingAgent of (typeof ctx?.agents?.list === 'function' ? ctx.agents.list() : [])) {
    service.syncSessionToolGate(existingAgent);
  }

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['systemPrompt'], (inner: any) => {
      if (typeof inner?.systemPrompt?.section !== 'function') return;
      inner.systemPrompt.section({
        name: 'dsh-workflow:subagent-model',
        order: inner.systemPrompt.getSectionOrder?.('TOOL_SUBAGENT') ?? 90,
        interpolate: false,
        text: (context: any) => {
          const agentId = typeof context?.agent?.id === 'string' ? context.agent.id : '';
          if (agentId.startsWith('dwfa-')) return '';
          const currentSettings = service.getSettings();
          if (currentSettings.triggerMode === 'disabled') return '';
          if (!isAutoSubagentModel(currentSettings.defaultSubagentModel)) return '';
          return service.getAutoModelGuidanceSync?.() ?? '';
        },
      });
    });
  }

  const existing = ctx.commands.find?.(undefined, 'workflow');
  if (existing) {
    ctx.logger.warn('dsh-workflow: a /workflow command is already registered in this profile; skipping the workflow command to avoid replacing it');
  } else {
    ctx.effect(() => ctx.commands.register({
      name: 'workflow',
      description: 'Design and launch a typed workflow',
      input: { hint: '<instructions>' },
      handler: async ({ agent, rawInput }: any) => {
        if (service.getSettings().triggerMode === 'disabled') {
          return {
            kind: 'success',
            text: 'Workflow trigger mode is disabled in settings (triggerMode: disabled). Switch Trigger Mode in Workflow Settings to re-enable /workflow.',
          };
        }
        if (!String(rawInput ?? '').trim()) {
          return { kind: 'success', text: WORKFLOW_COMMAND_USAGE };
        }
        if (typeof agent?.id === 'string') {
          service.activateSession(agent.id);
        }
        const baseBody = WORKFLOW_COMMAND_BODY(String(rawInput));
        const autoGuidance = isAutoSubagentModel(service.getSettings().defaultSubagentModel)
          ? (await service.buildAutoModelGuidance?.().catch(() => '')) ?? ''
          : '';
        await agent.followup(createUserMessage({
          content: [{ type: 'text', text: autoGuidance ? `${baseBody}\n${autoGuidance}\n` : baseBody }],
          source: { kind: 'user' },
        }));
        return { kind: 'success' };
      },
    }));
  }

  new WorkflowRpcService(ctx, (endpoint: string, payload: Record<string, any> | undefined, signal: AbortSignal, peer: any) =>
    dispatch(ctx, service, endpoint, payload, signal, peer));
}
