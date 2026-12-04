import { Context } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createUserMessage } from '@deepseek-ai/dsh-llm';

vi.mock('@deepseek-ai/dsh-llm', () => ({ createUserMessage: vi.fn((input: unknown) => input) }));
vi.mock('@deepseek-ai/dsh-home-paths', () => ({ resolveDshHome: () => '.' }));

const mocks = vi.hoisted(() => ({ lastService: undefined as any }));

vi.mock('../src/host/service.js', () => ({
  WorkflowService: class {
    backend = {};
    journal = {};
    approvals = new Map();
    panels = new Map<string, string>();
    close = vi.fn();
    setApprovalPort = vi.fn();
    hasPanelSubscribers = vi.fn(() => false);
    presentApprovalRequest = vi.fn(async () => 'allowed-once');
    parent = vi.fn((id: string) => ({ id }));
    cwd = vi.fn(async () => 'C:/project');
    create = vi.fn(async () => ({ ok: true, diagnostics: [], response: 'started', status: 'backgrounded', backgroundTaskId: 'run-1' }));
    amend = vi.fn(async () => ({ ok: true, diagnostics: [], response: 'amended' }));
    fill = vi.fn(async () => ({ ok: true, diagnostics: [], response: 'filled', fill: { siteId: 'hole#1', name: 'h' } }));
    snippet = vi.fn(async () => ({ ok: true, diagnostics: [], logs: [], response: 'done', durationMs: 1 }));
    list = vi.fn(async () => ({ runs: [] }));
    toolSnapshot = vi.fn(async () => ({ runId: 'run-1' }));
    uiSnapshot = vi.fn(async () => ({ runId: 'run-1' }));
    resume = vi.fn(async () => ({ ok: true, runId: 'run-1', response: 'resumed', status: 'backgrounded', backgroundTaskId: 'run-1' }));
    answer = vi.fn(async () => ({ ok: true, qid: 'q', response: 'answered' }));
    reportItems = vi.fn(async () => ({ items: [] }));
    subscribePanel = vi.fn(() => 'sub-1');
    unsubscribePanel = vi.fn();
    stop = vi.fn(async () => ({ stopped: true }));
    wait = vi.fn(async () => 0);
    models = vi.fn(async () => []);
    artifact = vi.fn(async () => ({}));
    transcript = vi.fn(async () => ({ events: [] }));
    approve = vi.fn(() => ({ decided: true }));
    runForProject = vi.fn();
    getSettings = vi.fn(() => ({ triggerMode: 'alwaysOn', approvalMode: 'ask', defaultSubagentPermission: 'inherit', defaultSubagentModel: '', subagentModelGuide: '', subagentModelNotes: {} }));
    settings = vi.fn(async () => this.getSettings());
    updateSettings = vi.fn(async (patch: any) => ({ ...this.getSettings(), ...patch }));
    listModels = vi.fn(async (_parent?: any) => ({
      current: 'provider-a/model-1',
      models: [
        {
          id: 'provider-a/model-1',
          providerId: 'provider-a',
          modelId: 'model-1',
          providerLabel: 'Provider A',
          reasoningLevels: ['low', 'high'],
          defaultReasoningLevel: 'low',
        },
      ],
    }));
    manageWorkflowModels = vi.fn(async (input: any) => ({
      defaultSubagentModel: 'auto',
      routingGuide: typeof input?.routing_guide === 'string' ? input.routing_guide : '',
      modelNotes: [],
      models: [],
      summary: 'ok',
    }));
    activateSession = vi.fn();
    syncSessionToolGate = vi.fn();
    assertToolExecutionAllowed = vi.fn();
    configureRun = vi.fn(async () => ({ runId: 'run-1' }));
    configureActor = vi.fn(async () => ({ runId: 'run-1' }));
    constructor() { mocks.lastService = this; }
  },
}));

import * as host from '../src/host/index.js';
import { CompileError } from '../src/core/compile.js';
import { WORKFLOW_COMMAND_USAGE } from '../src/host/command.js';
import { LIST_MODELS_TOOL_NAME, WORKFLOW_MODELS_TOOL_NAME, WORKFLOW_TOOL_NAMES } from '../src/host/tool-contracts.js';

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  vi.mocked(createUserMessage).mockClear();
});

interface Harness {
  ctx: Context;
  fiber: any;
  registerTool: ReturnType<typeof vi.fn>;
  registerSkill: ReturnType<typeof vi.fn>;
  registerCommand: ReturnType<typeof vi.fn>;
  findCommand: ReturnType<typeof vi.fn>;
  approvalRequest: ReturnType<typeof vi.fn>;
  warn: ReturnType<typeof vi.spyOn>;
}

async function activate(options: { findCommand?: (agent: unknown, name: string) => unknown } = {}): Promise<Harness> {
  const ctx = root = new Context();
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {});
  const registerTool = vi.fn(() => () => {});
  const registerSkill = vi.fn(() => () => {});
  const registerCommand = vi.fn(() => () => {});
  const findCommand = vi.fn(options.findCommand ?? (() => undefined));
  const approvalRequest = vi.fn(async () => 'allowed-once');
  ctx.plugin({ apply(provider: any) {
    const services: Record<string, unknown> = {
      agents: { get: vi.fn() },
      subagents: { registerProvider: vi.fn(() => () => {}) },
      skills: { register: registerSkill },
      tools: { register: registerTool },
      commands: { register: registerCommand, find: findCommand },
      approval: { request: approvalRequest },
      remoteAccess: { decide: () => ({ kind: 'allow' }) },
    };
    for (const name of host.inject) provider.reflect.provide(name, services[name] ?? {});
  } });
  const fiber = ctx.plugin(host);
  await vi.waitFor(async () => {
    if (fiber.state === 3) await fiber.await();
    expect(fiber.state).toBe(2);
  });
  return { ctx, fiber, registerTool, registerSkill, registerCommand, findCommand, approvalRequest, warn };
}

function registeredTool(harness: Harness, name: string): any {
  const definition = harness.registerTool.mock.calls.map(call => call[0]).find(candidate => candidate.name === name);
  if (!definition) throw new Error(`Tool ${name} was not registered`);
  return definition;
}

function exec(agentId = 'agent-1') {
  return { agent: { id: agentId }, signal: new AbortController().signal, callId: 'call-1' };
}

describe('Host entry activation', () => {
  it('registers the eight workflow tools, ListModels, WorkflowModels, and the adapted skill', async () => {
    const harness = await activate();
    const names = harness.registerTool.mock.calls.map(call => call[0].name).sort();
    expect(names).toEqual([...WORKFLOW_TOOL_NAMES, LIST_MODELS_TOOL_NAME, WORKFLOW_MODELS_TOOL_NAME].sort());
    expect(names).not.toContain('StopWorkflowRun');
    expect(names).not.toContain('GetWorkflowRunRoster');

    const listModelsTool = registeredTool(harness, LIST_MODELS_TOOL_NAME);
    const listed = await listModelsTool.execute({}, exec());
    expect(mocks.lastService.listModels).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-1' }));
    expect(listed).toMatchObject({ current: 'provider-a/model-1' });
    const rendered = listModelsTool.output.render({}, listed);
    expect(rendered[0].text).toContain('<models count="1">');
    expect(rendered[0].text).toContain('provider-a/model-1 — Provider A; levels: low,high (default low) [current]');
    await expect(listModelsTool.execute({ extra: true }, exec())).rejects.toThrow(/no arguments/i);

    const modelsTool = registeredTool(harness, WORKFLOW_MODELS_TOOL_NAME);
    const updated = await modelsTool.execute({ action: 'update', routing_guide: '调研用 flash' }, exec());
    expect(mocks.lastService.manageWorkflowModels).toHaveBeenCalledWith({ action: 'update', routing_guide: '调研用 flash' });
    expect(updated).toMatchObject({ routingGuide: '调研用 flash' });

    expect(harness.registerSkill).toHaveBeenCalledOnce();
    const skill = harness.registerSkill.mock.calls[0][0];
    expect(skill.name).toBe('dynamic-workflows');
    expect(skill.description).toContain('CreateWorkflow');
    expect(skill.whenToUse).toContain('CreateWorkflow');
    expect(skill.content.startsWith('## When to use')).toBe(true);
    expect(skill.content).not.toContain('.zcode/');

    expect(mocks.lastService.setApprovalPort).toHaveBeenCalledOnce();
    expect(harness.ctx.get('dshWorkflow')).toBeDefined();
    await harness.fiber.dispose();
    expect(mocks.lastService.close).toHaveBeenCalledOnce();
  });

  it('renders tool output through the shared formatter and budget', async () => {
    const harness = await activate();
    const tool = registeredTool(harness, 'CreateWorkflow');
    const content = tool.output.render({}, { ok: true, diagnostics: [], response: 'x'.repeat(30_000) });
    expect(content).toHaveLength(1);
    expect(Buffer.byteLength(content[0].text, 'utf8')).toBeLessThanOrEqual(24_000);
    expect(content[0].text).toContain('truncated');
  });
});

describe('workflow command', () => {
  it('submits the workflow request as a user-sourced message', async () => {
    const harness = await activate();
    expect(harness.registerCommand).toHaveBeenCalledOnce();
    const definition = harness.registerCommand.mock.calls[0][0];
    expect(definition.name).toBe('workflow');
    const followup = vi.fn();
    const result = await definition.handler({ agent: { followup }, rawInput: 'review the diff' });
    expect(result).toEqual({ kind: 'success' });
    expect(followup).toHaveBeenCalledOnce();
    const message = vi.mocked(createUserMessage).mock.calls[0][0] as any;
    expect(message.source).toEqual({ kind: 'user' });
    expect(message.content[0].text).toContain('Required skills: dynamic-workflows');
    expect(message.content[0].text).toContain('review the diff');
    expect(message.content[0].text).toContain('Do not substitute the Agent tool');
  });

  it('returns usage text without calling followup for empty input', async () => {
    const harness = await activate();
    const definition = harness.registerCommand.mock.calls[0][0];
    const followup = vi.fn();
    const result = await definition.handler({ agent: { followup }, rawInput: '   ' });
    expect(result).toEqual({ kind: 'success', text: WORKFLOW_COMMAND_USAGE });
    expect(followup).not.toHaveBeenCalled();
    expect(createUserMessage).not.toHaveBeenCalled();
  });

  it('skips the command when the profile already owns /workflow and still activates', async () => {
    const harness = await activate({ findCommand: () => ({ name: 'workflow' }) });
    expect(harness.findCommand).toHaveBeenCalledWith(undefined, 'workflow');
    expect(harness.registerCommand).not.toHaveBeenCalled();
    expect(harness.fiber.state).toBe(2);
    expect(harness.warn).toHaveBeenCalledWith(expect.stringContaining('/workflow'));
  });
});

describe('workflow skill gate', () => {
  it('refuses script-bearing calls until the skill is loaded and re-closes after compaction', async () => {
    const harness = await activate();
    const create = registeredTool(harness, 'CreateWorkflow');
    const agent = exec();
    await expect(create.execute({ script: 'return 1;' }, agent)).rejects.toThrow(/dynamic-workflows/);
    expect(mocks.lastService.create).not.toHaveBeenCalled();

    // settings-only Amend is exempt.
    const amend = registeredTool(harness, 'AmendWorkflow');
    await amend.execute({ run_id: 'run-1', max_concurrency: 2 }, agent);
    expect(mocks.lastService.amend).toHaveBeenCalledOnce();

    for (const [name, args] of [
      ['FillWorkflowHole', { run_id: 'run-1', hole_id: 'hole#1', script: 'return 1;' }],
      ['EvalWorkflowSnippet', { code: 'return 1;' }],
    ] as const) {
      await expect(registeredTool(harness, name).execute(args, agent)).rejects.toThrow(/dynamic-workflows/);
    }

    (harness.ctx as any).emit('tools/result', { name: 'skill', arguments: { name: 'dynamic-workflows' }, agent: { id: 'agent-1' } }, { isError: false });
    await create.execute({ script: 'return 1;' }, agent);
    expect(mocks.lastService.create).toHaveBeenCalledOnce();

    (harness.ctx as any).emit('session/event', { id: 'agent-1' }, { type: 'compaction/start' });
    await expect(create.execute({ script: 'return 1;' }, agent)).rejects.toThrow(/dynamic-workflows/);

    // 重新加载技能后，脚本类工具全部放行（Fill/Eval 与提交脚本的 Create 同一道门）。
    (harness.ctx as any).emit('tools/result', { name: 'skill', arguments: { name: 'dynamic-workflows' }, agent: { id: 'agent-1' } }, { isError: false });
    await registeredTool(harness, 'FillWorkflowHole').execute({ run_id: 'run-1', hole_id: 'hole#1', script: 'return 1;' }, agent);
    await registeredTool(harness, 'EvalWorkflowSnippet').execute({ code: 'return 1;' }, agent);
    expect(mocks.lastService.fill).toHaveBeenCalledOnce();
    expect(mocks.lastService.snippet).toHaveBeenCalledOnce();
  });

  it('rejects ambiguous or missing sources before touching the service', async () => {
    const harness = await activate();
    const agent = exec();
    await expect(registeredTool(harness, 'CreateWorkflow').execute({}, agent)).rejects.toThrow('No workflow source');
    await expect(registeredTool(harness, 'CreateWorkflow').execute({ script: 'return 1;', path: 'a.ts' }, agent)).rejects.toThrow('exactly one workflow source');
    await expect(registeredTool(harness, 'AmendWorkflow').execute({ run_id: 'run-1', script: 'return 1;', path: 'a.ts' }, agent)).rejects.toThrow('at most one revised script');
    await expect(registeredTool(harness, 'FillWorkflowHole').execute({ run_id: 'run-1', hole_id: 'hole#1', script: 'return 1;', path: 'a.ts' }, agent)).rejects.toThrow('exactly one body source');
    await expect(registeredTool(harness, 'EvalWorkflowSnippet').execute({ code: 'return 1;', path: 'a.ts' }, agent)).rejects.toThrow('exactly one snippet source');
    await expect(registeredTool(harness, 'EvalWorkflowSnippet').execute({ code: '' }, agent)).rejects.toThrow('non-empty string');
    await expect(registeredTool(harness, 'EvalWorkflowSnippet').execute({ path: '' }, agent)).rejects.toThrow('non-empty string');
    await expect(registeredTool(harness, 'EvalWorkflowSnippet').execute({ code: 'return 1;', timeoutMs: 999 }, agent)).rejects.toThrow('between 1000 and 600000');
    await expect(registeredTool(harness, 'EvalWorkflowSnippet').execute({ code: 'return 1;', timeoutMs: 600_001 }, agent)).rejects.toThrow('between 1000 and 600000');
    await expect(registeredTool(harness, 'EvalWorkflowSnippet').execute({ code: 'return 1;', timeoutMs: 1200.5 }, agent)).rejects.toThrow('integer');
    expect(mocks.lastService.create).not.toHaveBeenCalled();
    expect(mocks.lastService.amend).not.toHaveBeenCalled();
    expect(mocks.lastService.fill).not.toHaveBeenCalled();
    expect(mocks.lastService.snippet).not.toHaveBeenCalled();
  });

  it('turns a CompileError escaping the service into structured diagnostics and rethrows other failures', async () => {
    const harness = await activate();
    const agent = exec();
    (harness.ctx as any).emit('tools/result', { name: 'skill', arguments: { name: 'dynamic-workflows' }, agent: { id: 'agent-1' } }, { isError: false });

    mocks.lastService.create.mockRejectedValueOnce(new CompileError([
      { code: 2322, line: 3, column: 5, message: 'Type string is not assignable to number.' },
    ]));
    const value = await registeredTool(harness, 'CreateWorkflow').execute({ script: 'return 1;' }, agent) as any;
    expect(value).toMatchObject({
      ok: false,
      diagnostics: [{ code: 2322, line: 3, column: 5, message: 'Type string is not assignable to number.' }],
    });
    expect(value.response).toContain('could not compile');

    // 审批拒绝/所有权等运行期错误不是编译结果，必须原样抛给 dsh。
    mocks.lastService.amend.mockRejectedValueOnce(new Error('Workflow declined by the user'));
    await expect(registeredTool(harness, 'AmendWorkflow').execute({ run_id: 'run-1', script: 'return 1;' }, agent))
      .rejects.toThrow('Workflow declined by the user');
  });

  it('applies the per-tool output budget to the execute return value', async () => {
    const harness = await activate();
    const agent = exec();
    (harness.ctx as any).emit('tools/result', { name: 'skill', arguments: { name: 'dynamic-workflows' }, agent: { id: 'agent-1' } }, { isError: false });
    mocks.lastService.create.mockResolvedValueOnce({ ok: true, diagnostics: [], response: 'x'.repeat(30_000) });
    const value = await registeredTool(harness, 'CreateWorkflow').execute({ script: 'return 1;' }, agent) as any;
    expect(value.truncated).toBe(true);
  });

  it('keeps model tools on tool origin even when a WorkflowCenter subscriber is attached', async () => {
    const harness = await activate();
    const agent = exec();
    (harness.ctx as any).emit('tools/result', { name: 'skill', arguments: { name: 'dynamic-workflows' }, agent: { id: 'agent-1' } }, { isError: false });
    mocks.lastService.panels.set('sub-1', 'peer-1');
    await registeredTool(harness, 'CreateWorkflow').execute({ script: 'return 1;' }, agent);
    expect(mocks.lastService.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'agent-1' }),
      { script: 'return 1;' },
      expect.any(AbortSignal),
      expect.objectContaining({ origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-1' }),
    );
    mocks.lastService.panels.clear();
  });

  it('delegates the eight tools to the service API with tool-origin options', async () => {
    const harness = await activate();
    const agent = exec();
    (harness.ctx as any).emit('tools/result', { name: 'skill', arguments: { name: 'dynamic-workflows' }, agent: { id: 'agent-1' } }, { isError: false });

    await registeredTool(harness, 'CreateWorkflow').execute({ script: 'return 1;' }, agent);
    expect(mocks.lastService.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'agent-1' }),
      { script: 'return 1;' },
      expect.any(AbortSignal),
      expect.objectContaining({ origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-1' }),
    );

    await registeredTool(harness, 'AmendWorkflow').execute({ run_id: 'run-1', path: 'a.ts' }, agent);
    expect(mocks.lastService.amend).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'agent-1' }),
      { run_id: 'run-1', path: 'a.ts' },
      expect.any(AbortSignal),
      expect.objectContaining({ origin: 'tool', toolName: 'AmendWorkflow' }),
    );

    await registeredTool(harness, 'FillWorkflowHole').execute({ run_id: 'run-1', hole_id: 'hole#1', script: 'return 1;' }, agent);
    expect(mocks.lastService.fill).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'agent-1' }),
      { runId: 'run-1', holeId: 'hole#1', script: 'return 1;' },
      expect.any(AbortSignal),
      expect.objectContaining({ origin: 'tool', toolName: 'FillWorkflowHole' }),
    );

    await registeredTool(harness, 'GetWorkflowRun').execute({ run_id: 'run-1' }, agent);
    expect(mocks.lastService.toolSnapshot).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-1' }), 'run-1');

    await registeredTool(harness, 'ListWorkflowRuns').execute({ limit: 5 }, agent);
    expect(mocks.lastService.list).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-1' }), { limit: 5, projection: 'tool' });

    await registeredTool(harness, 'ResumeWorkflowRun').execute({ run_id: 'run-1' }, agent);
    expect(mocks.lastService.resume).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-1' }), 'run-1', expect.any(AbortSignal), expect.objectContaining({ origin: 'tool' }));

    await registeredTool(harness, 'ResolveWorkflowQuestion').execute({ question_id: 'q-1', answer: 'yes' }, agent);
    expect(mocks.lastService.answer).toHaveBeenCalledWith(expect.objectContaining({ id: 'agent-1' }), 'q-1', 'yes');

    await registeredTool(harness, 'EvalWorkflowSnippet').execute({ code: 'return 1;', timeoutMs: 2000 }, agent);
    expect(mocks.lastService.snippet).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'agent-1' }),
      { code: 'return 1;', timeoutMs: 2000 },
      expect.any(AbortSignal),
      { origin: 'tool', toolName: 'EvalWorkflowSnippet', toolCallId: 'call-1' },
    );
  });
});

describe('dsh approval bridge', () => {
  it('projects workflow tool requests only when the service reports panel subscribers', async () => {
    const harness = await activate();
    const terminal = vi.fn(async () => 'unavailable');

    // 面板 Map 本身不再决定投影：service 的 hasPanelSubscribers() 才是唯一开关。
    mocks.lastService.panels.set('sub-1', 'peer-1');
    mocks.lastService.hasPanelSubscribers.mockReturnValue(false);
    await expect((harness.ctx as any).waterfall('approval/request', { toolName: 'CreateWorkflow', agent: { id: 'a' } }, terminal))
      .resolves.toBe('unavailable');
    expect(terminal).toHaveBeenCalledOnce();
    expect(mocks.lastService.presentApprovalRequest).not.toHaveBeenCalled();

    mocks.lastService.hasPanelSubscribers.mockReturnValue(true);
    await expect((harness.ctx as any).waterfall('approval/request', { toolName: 'CreateWorkflow', agent: { id: 'a' } }, terminal))
      .resolves.toBe('allowed-once');
    expect(mocks.lastService.presentApprovalRequest).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'CreateWorkflow' }));
  });

  it('relays the host approval outcome for eval requests', async () => {
    const harness = await activate();
    const terminal = vi.fn(async () => 'unavailable');
    mocks.lastService.hasPanelSubscribers.mockReturnValue(true);
    mocks.lastService.presentApprovalRequest.mockResolvedValueOnce('rejected');
    await expect((harness.ctx as any).waterfall('approval/request', { toolName: 'EvalWorkflowSnippet', agent: { id: 'a' } }, terminal))
      .resolves.toBe('rejected');
    expect(mocks.lastService.presentApprovalRequest).toHaveBeenLastCalledWith(expect.objectContaining({ toolName: 'EvalWorkflowSnippet' }));
  });

  it('leaves non-workflow tool requests to the next answerer', async () => {
    const harness = await activate();
    const terminal = vi.fn(async () => 'unavailable');
    mocks.lastService.panels.set('sub-1', 'peer-1');
    await expect((harness.ctx as any).waterfall('approval/request', { toolName: 'Bash', agent: { id: 'a' } }, terminal))
      .resolves.toBe('unavailable');
    expect(terminal).toHaveBeenCalledOnce();
    expect(mocks.lastService.presentApprovalRequest).not.toHaveBeenCalled();
  });

  it('exposes the dsh approval service through the ApprovalPort', async () => {
    const harness = await activate();
    const port = mocks.lastService.setApprovalPort.mock.calls[0][0];
    expect(port.available()).toBe(true);
    const request = { agent: { id: 'a' }, toolName: 'CreateWorkflow', callId: 'c', signal: new AbortController().signal };
    await expect(port.request(request)).resolves.toBe('allowed-once');
    expect(harness.approvalRequest).toHaveBeenCalledWith(request);
  });

  it('activates the session on /workflow and short-circuits when triggerMode is disabled', async () => {
    const harness = await activate();
    const command = harness.registerCommand.mock.calls[0]?.[0];
    expect(command).toBeDefined();

    const followup = vi.fn();
    const agent = { id: 'sess-cmd', followup };
    const enabled = await command.handler({ agent, rawInput: 'review the repo' });
    expect(enabled).toEqual({ kind: 'success' });
    expect(mocks.lastService.activateSession).toHaveBeenCalledWith('sess-cmd');
    expect(followup).toHaveBeenCalledOnce();

    followup.mockClear();
    mocks.lastService.getSettings.mockReturnValueOnce({
      triggerMode: 'disabled',
      approvalMode: 'ask',
      defaultSubagentPermission: 'inherit',
      defaultSubagentModel: '',
    });
    const disabled = await command.handler({ agent, rawInput: 'review the repo' });
    expect(disabled.kind).toBe('success');
    expect(disabled.text).toContain('disabled');
    expect(followup).not.toHaveBeenCalled();
  });
});
