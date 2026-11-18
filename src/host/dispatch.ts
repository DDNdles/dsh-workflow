// Workflow UI 的 RPC 分派：从 index.ts 的 switch 里搬出来，便于按端点做访问检查与错误映射。
//
// 命名端点（rpc.ts 的 @Remote 方法）与兼容的 `dshWorkflow/call` 都走这里：Gateway 对
// `call` 只看见一个端点，所以兼容包装必须在 peer 检查后按 action='dshWorkflow/'+endpoint
// 再问一次 ctx.remoteAccess，插件内的变更闸门才没有死角。

import type { SaveWorkflowInput, WorkflowApprovalBridge, WorkflowPluginSettings, WorkflowServiceApi } from './service-api.js';

export type { ApprovalPort, HostApprovalOutcome } from './service-api.js';

export type WorkflowRpcErrorCode =
  | 'workflow/not-found'
  | 'workflow/conflict'
  | 'workflow/unauthorized'
  /** 会话不在内存里（未打开或被关闭）：只读面可以照常回答，写入必须等会话打开。 */
  | 'workflow/session-closed'
  | 'workflow/error';

export interface WorkflowRpcFailure {
  code: string;
  message: string;
  details: Record<string, unknown>;
}

export type WorkflowRpcResult =
  | { ok: true; value: unknown }
  | { ok: false; error: WorkflowRpcFailure };

export type WorkflowRpcHandler = (
  endpoint: string,
  payload: Record<string, any> | undefined,
  signal: AbortSignal,
  peer: any,
) => Promise<WorkflowRpcResult>;


/**
 * service-api 的 Host 侧扩展：RPC 面还需要父会话解析、close 与面板订阅表，这些不是模型面
 * 工具契约的一部分，但由同一个 WorkflowService 实例提供。审批桥的两个方法是冻结契约的
 * required 成员（`WorkflowApprovalBridge`），工具层不再按 optional 探测。
 */
export interface WorkflowHostService extends WorkflowServiceApi, WorkflowApprovalBridge {
  readonly backend: unknown;
  /** 已订阅 WorkflowCenter 的 peer（id → peerId）；非空时面板就是审批应答者。 */
  readonly panels?: Map<string, string>;
  parent(sessionId: string): any;
  readParent(sessionId: string): any;
  cwd(parent: any): Promise<string>;
  close(): void;
  approve(parent: any, id: string, decision: string, feedback?: string, adjustment?: unknown): unknown;
  getSettings(): WorkflowPluginSettings;
  activateSession(sessionId: string): void;
  syncSessionToolGate(agent: any): void;
  assertToolExecutionAllowed(agent: any, toolName: string): void;
}

/** 带稳定错误码的业务失败；dispatch 原样透出 code，不再靠文本猜。 */
export class WorkflowRequestError extends Error {
  constructor(readonly code: WorkflowRpcErrorCode, message: string, readonly details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'WorkflowRequestError';
  }
}

const MUTATING_ENDPOINTS = new Set([
  'approve', 'create', 'runSaved', 'stop', 'resume', 'amend', 'fill', 'answer', 'save', 'delete',
  'updateSettings', 'configureRun', 'configureActor',
]);

function failure(code: string, message: string, details: Record<string, unknown> = {}): WorkflowRpcResult {
  return { ok: false, error: { code, message, details } };
}

/**
 * 会话不在内存里。`SessionClosedError` 自带 code；旧路径只抛出文案，所以按文案再认一次。
 * 必须排在通用 unauthorized 之前——两者都含 "session ... open"。
 */
function isSessionClosed(error: unknown, message: string): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'workflow/session-closed') return true;
  return /owning DSH session must be open/i.test(message);
}

function remoteAccessOf(ctx: any): { decide?: (request: unknown) => { kind: string; reason?: string } } | undefined {
  try {
    return ctx?.get?.('remoteAccess') ?? ctx?.remoteAccess;
  } catch {
    return undefined;
  }
}

function decideAccess(ctx: any, endpoint: string, payload: unknown, principal: unknown) {
  const access = remoteAccessOf(ctx);
  if (!access?.decide) return { kind: 'allow' as const };
  try {
    return access.decide({
      principal,
      action: `dshWorkflow/${endpoint}`,
      resources: [{ kind: 'global' }],
      args: payload ?? {},
    });
  } catch (error) {
    return { kind: 'deny' as const, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** 把 service 抛出的业务失败折叠到 contract 28 的四个 code；未知错误一律 workflow/error。 */
export function mapWorkflowError(error: unknown): WorkflowRpcFailure {
  if (error instanceof WorkflowRequestError) {
    return { code: error.code, message: error.message, details: error.details };
  }
  const record = error as { code?: unknown; message?: unknown } | null;
  const message = error instanceof Error ? error.message : String(error);
  const code = typeof record?.code === 'string' ? record.code : undefined;
  if (code && (code.startsWith('workflow/') || code === 'remote-access/denied')) {
    return { code, message, details: {} };
  }
  if (isSessionClosed(error, message)) {
    return { code: 'workflow/session-closed', message, details: {} };
  }
  if (/not owned|not owner|owner|authenticated|session must be open|permission|not allowed/i.test(message)) {
    return { code: 'workflow/unauthorized', message, details: {} };
  }
  if (/not found|does not exist|unknown (?:run|hole|workflow|question|approval|saved)|unavailable|no longer waiting|missing/i.test(message)) {
    return { code: 'workflow/not-found', message, details: {} };
  }
  if (/already running|changed while|hash|mismatch|superseded|not active|not resumable|only a stopped|is not stopped|already|ambiguous|exactly one|provide exactly|not waiting|invalid concurrency|not live/i.test(message)) {
    return { code: 'workflow/conflict', message, details: {} };
  }
  return { code: 'workflow/error', message, details: {} };
}

function requireSessionId(payload: Record<string, any>): string {
  const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
  if (!sessionId) throw new WorkflowRequestError('workflow/unauthorized', 'Workflow RPC requires the owning session id');
  return sessionId;
}

function requireParent(service: WorkflowHostService, payload: Record<string, any>): any {
  return service.parent(requireSessionId(payload));
}

/**
 * 只读端点的父会话：会话未打开时退化成 owner id 字符串，让 journal 读面照常工作。
 * 写入端点仍走 `requireParent`，会话没打开就返回 `workflow/session-closed`。
 */
function readParent(service: WorkflowHostService, payload: Record<string, any>): any {
  return service.readParent(requireSessionId(payload));
}

/**
 * 分派一次 UI RPC。`peer` 是 Gateway 的 Peer；非 owner 先过 remoteAccess，
 * 变更端点还要求 `interactions === 'answer'`。所有业务失败都转成结果包，由 rpc.ts 抛
 * RemoteError。
 */
export async function dispatch(
  ctx: any,
  service: WorkflowHostService,
  endpoint: string,
  payload: Record<string, any> | undefined,
  signal: AbortSignal,
  peer: any,
): Promise<WorkflowRpcResult> {
  const input = payload ?? {};
  try {
    const principal = peer?.principal;
    if (!principal) {
      return failure('workflow/unauthorized', 'Workflow RPC requires an authenticated peer');
    }
    // 非 owner 的访问由 remoteAccess 按内层端点裁决；owner 由 Gateway 直接放行。
    if (principal.kind !== 'owner') {
      const decision = decideAccess(ctx, endpoint, input, principal);
      if (decision.kind !== 'allow') {
        return failure(
          'remote-access/denied',
          `dshWorkflow/${endpoint}: access denied (${decision.reason ?? 'not-owner'})`,
          { action: `dshWorkflow/${endpoint}`, reason: decision.reason ?? 'not-owner' },
        );
      }
    }
    if (MUTATING_ENDPOINTS.has(endpoint) && peer.interactions !== 'answer') {
      return failure('workflow/unauthorized', 'Peer cannot change workflows');
    }

    let value: unknown;
    switch (endpoint) {
      case 'list':
        value = await service.list(readParent(service, input), {
          ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
          ...(Array.isArray(input.statuses) ? { statuses: input.statuses } : {}),
          projection: 'ui',
        });
        break;
      case 'get':
        value = await service.uiSnapshot(readParent(service, input), String(input.runId));
        break;
      case 'wait':
        value = await service.wait(Number(input.cursor ?? 0), signal);
        break;
      case 'approve':
        value = service.approve(
          requireSessionId(input),
          String(input.id),
          String(input.decision ?? 'deny'),
          typeof input.feedback === 'string' ? input.feedback : undefined,
          input.adjustment,
        );
        break;
      case 'create':
        value = await service.create(
          requireParent(service, input),
          input.input ?? input,
          signal,
          { origin: 'ui', toolName: 'CreateWorkflow' },
        );
        break;
      case 'runSaved':
        value = await service.create(
          requireParent(service, input),
          {
            saved: { name: input.name, ...(input.scope ? { scope: input.scope } : {}), ...(input.args ? { args: input.args } : {}) },
            ...(input.maxConcurrency !== undefined ? { max_concurrency: input.maxConcurrency } : {}),
            ...(input.model !== undefined ? { subagent_model: input.model } : {}),
            ...(input.subagentPermission !== undefined ? { subagent_permission: input.subagentPermission } : {}),
          },
          signal,
          { origin: 'ui', toolName: 'CreateWorkflow' },
        );
        break;
      case 'stop':
        value = await service.stop(requireSessionId(input), String(input.runId), 'user');
        break;
      case 'resume':
        value = await service.resume(requireParent(service, input), String(input.runId), signal, { origin: 'ui', toolName: 'ResumeWorkflowRun' });
        break;
      case 'amend': {
        const revised = input.input ?? {
          ...(input.script !== undefined ? { script: input.script } : {}),
          ...(input.path !== undefined ? { path: input.path } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.max_concurrency !== undefined ? { max_concurrency: input.max_concurrency } : {}),
          ...(input.subagent_model !== undefined ? { subagent_model: input.subagent_model } : {}),
          ...(input.subagent_permission !== undefined ? { subagent_permission: input.subagent_permission } : {}),
        };
        value = await service.amend(
          requireParent(service, input),
          { ...revised, run_id: input.runId },
          signal,
          { origin: 'ui', toolName: 'AmendWorkflow' },
        );
        break;
      }
      case 'fill':
        value = await service.fill(
          requireParent(service, input),
          {
            runId: String(input.runId),
            holeId: String(input.holeId ?? input.hole_id ?? ''),
            ...(input.script !== undefined ? { script: input.script } : {}),
            ...(input.path !== undefined ? { path: input.path } : {}),
          },
          signal,
          { origin: 'ui', toolName: 'FillWorkflowHole' },
        );
        break;
      case 'answer': {
        const parent = requireParent(service, input);
        value = await service.answer(parent, String(input.id ?? input.qid ?? input.question_id), String(input.answer));
        break;
      }
      case 'saved': {
        const parent = readParent(service, input);
        value = await service.saved.list(await service.cwd(parent));
        break;
      }
      case 'savedGet': {
        const parent = readParent(service, input);
        value = await service.saved.get(await service.cwd(parent), String(input.name), input.scope);
        break;
      }
      case 'save':
        value = await service.save(requireParent(service, input), input as unknown as SaveWorkflowInput, signal, { origin: 'ui', toolName: 'SaveWorkflow' });
        break;
      case 'delete': {
        const parent = requireParent(service, input);
        value = await service.saved.delete(await service.cwd(parent), String(input.name), input.scope as 'project' | 'global');
        break;
      }
      case 'models':
        value = await service.models();
        break;
      case 'artifact':
        value = await service.artifact(requireSessionId(input), String(input.runId), String(input.id), Number(input.version));
        break;
      case 'transcript':
        value = await service.transcript(requireSessionId(input), String(input.runId), String(input.actorId));
        break;
      case 'reports':
        value = await service.reportItems(readParent(service, input), String(input.runId), String(input.artifactId));
        break;
      case 'approvalPreview':
        value = service.approvalPreview(requireSessionId(input), String(input.callId ?? '')) ?? null;
        break;
      case 'subscribe':
        value = {
          id: service.subscribePanel(
            String(input.peerId ?? peer?.id ?? input.sessionId ?? 'anonymous'),
          ),
        };
        break;
      case 'unsubscribe':
        service.unsubscribePanel(String(input.id));
        value = { unsubscribed: true };
        break;
      case 'settings':
        value = await service.settings();
        break;
      case 'updateSettings':
        value = await service.updateSettings(input);
        break;
      case 'configureRun':
        value = await service.configureRun(requireParent(service, input), {
          runId: String(input.runId),
          ...(input.subagentModel !== undefined ? { subagentModel: input.subagentModel } : {}),
          ...(input.maxConcurrency !== undefined ? { maxConcurrency: input.maxConcurrency } : {}),
          ...(input.subagentPermission !== undefined ? { subagentPermission: input.subagentPermission } : {}),
        });
        break;
      case 'configureActor':
        value = await service.configureActor(requireParent(service, input), {
          runId: String(input.runId),
          actorId: String(input.actorId),
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.subagentPermission !== undefined ? { subagentPermission: input.subagentPermission } : {}),
        });
        break;
      default:
        throw new WorkflowRequestError('workflow/not-found', `Unknown workflow operation: ${endpoint}`);
    }
    return { ok: true, value };
  } catch (error) {
    const mapped = mapWorkflowError(error);
    return failure(mapped.code, mapped.message, mapped.details);
  }
}
