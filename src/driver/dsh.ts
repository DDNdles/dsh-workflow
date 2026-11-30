import { createHash } from 'node:crypto';
import {
  LAST_TOOL_NAME_MAX_CHARS,
  LAST_TOOL_TARGET_MAX_CHARS,
  WorkflowError,
  refToString,
  validate,
  type ActorRef,
  type ActorSessionSeed,
  type AskLastTool,
  type AskMessage,
  type AskWaitInfo,
  type ConcurrencyThrottleReason,
  type InstanceRef,
  type PersonaSpec,
  type ProviderStopDetails,
  type SessionRef,
  type SubmitVerdict,
  type Violation,
  type WorkflowDriver,
  type WorkflowReportSink,
} from '@zcode/dynamic-workflow';
import { resolveChildAgentOptions, resolveChildDepth } from '@deepseek-ai/dsh-subagent';
import type { SqliteJournal } from '../journal/sqlite.js';
import type { World } from './world.js';
import {
  concurrencyKeyOf,
  type ConcurrencyAdmissionTicket,
  type WorkflowConcurrencyPort,
  type WorkflowRunSeatGate,
} from './concurrency-governor.js';
import {
  resolveEffectiveSandboxMode,
  resolveSessionModelRoute,
  resolveSessionSandboxMode,
  type SandboxMode,
  type SubagentPermissionMode,
} from '../host/settings.js';

/** 修订在飞 run 时等待被取消的 turn 落盘转录的上界（对齐 ZCode AMEND_TRANSCRIPT_QUIESCE_MS）。 */
export const AMEND_TRANSCRIPT_QUIESCE_MS = 5_000;

export interface DshDriverOptions {
  subagentPermission?: SubagentPermissionMode;
  getDefaultPermission?: () => SubagentPermissionMode;
  hasExplicitDefaultModel?: boolean;
  onSandboxChange?: (mode: SandboxMode) => void;
  concurrencyPort?: WorkflowConcurrencyPort;
  seatGate?: WorkflowRunSeatGate;
  quiesceMs?: number;
}

type Dsh = any;

interface ActorState {
  id: string;
  ref: ActorRef;
  persona: PersonaSpec;
  seed?: ActorSessionSeed;
  /** 转录取自哪个会话（seed 源）；resume / transcript 下钻按它找回原转录。 */
  transcriptSourceSessionId?: string;
  route: Record<string, string>;
  resolvedModel?: string;
  sandboxMode?: SubagentPermissionMode;
  tail: Promise<void>;
  /** 当前在飞 ask；install 一次的工具与监听恒读这里，而不是闭包捕获某个 ask。 */
  current?: AskState;
  /** 已安装工具与监听的 agent；同一 agent 只安装一次。 */
  agent?: Dsh;
  installed?: boolean;
  /** 安装时该子 agent 是否登记在 ctx.agents 中（用于 drainChildren 后精确判断其是否已被宿主释放）。 */
  registeredInAgents?: boolean;
  submitKey?: string;
  submitDispose?: () => void;
  /** 首个 activation；dispose 时经官方释放面关闭。 */
  activation?: Dsh;
  released?: boolean;
}

interface AskState {
  actor: ActorState;
  instance: InstanceRef;
  message: AskMessage;
  controller: AbortController;
  accepted: boolean;
  cancelled: boolean;
  agent?: Dsh;
  turn?: number;
  terminal?: Dsh;
  lastText: string;
  /** 本 ask 累计 token 用量（nudge / 瞬态重驱都不归零，下一次 ask 归零）。 */
  totalTokens: number;
  /** WebSearch 预算计数（guard 读它）。 */
  searchCount: number;
  /** 本 ask 全部工具调用（含协议工具；由 tools/pre-execute 计数）。 */
  toolCalls: number;
  /** 其中碰过外部世界的调用（排除 submit_result / escalate / skill）。 */
  worldToolCalls: number;
  /** 本 ask 的模型 turn 数（turn/start 递增；nudge 不归零）。 */
  turns: number;
  /** 本 ask 的模型 step 数（step/start 递增；用于停滞观察与诊断）。 */
  requests: number;
  /** 本 ask 已停驻的升级次数（nudge 不归零，下一次 ask 归零）。 */
  escalationsUsed: number;
  /** 瞬态失败重驱次数；startAsk 归零。 */
  transientAttempts: number;
  /**
   * 上一条已上报的等待信息；`askExecuting` 一报即清（与官方 createActorModelActivity 同一条
   * 去重规则：同一段等待里内容相同的等待只报一次）。容量重试的 attempt 每次变化，所以照报。
   */
  reportedWait?: AskWaitInfo;
  staged?: { token: symbol; value: unknown };
  committed?: { value: unknown };
  /** 最近一次经 respondToSubmit 回传的引擎裁决（用于把 normalizeSubmit 的路径级违规还给模型）。 */
  lastSubmitVerdict?: SubmitVerdict;
  /** 引擎已据本次上报结算该 ask（typed accept 或 untyped turn-end）；dispose 不再取消它。 */
  settled?: boolean;
  finishedAnnounced?: boolean;
  ended: PromiseWithResolvers<Dsh>;
}

// DSH owns local child creation, residency, capacity, release, and cold resume.
export class NativeActorBackend {
  readonly name = 'dsh-workflow-actor';
  readonly capabilities = { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true };
  readonly inheritsParentContext = false;
  readonly seeds = new Map<string, ActorSessionSeed>();
  constructor(readonly ctx: Dsh) {}
  async prepareContinuable(request: Dsh) {
    const seed = this.seeds.get(request.sessionId);
    if (!seed) return {};
    const observation = await this.ctx.sessionQuery.observeSession(seed.sourceSessionId, { signal: request.signal, projectionMode: 'none' });
    try {
      if (seed.messageCount > observation.events.length) throw new Error('Actor seed boundary exceeds the source transcript');
      const prefix = observation.events.slice(0, seed.messageCount);
      if (prefix.length && prefix.at(-1)?.type !== 'turn/end') throw new Error('Actor seed is not a completed turn boundary');
      return prefix.length ? { seed: prefix } : {};
    } finally { observation[Symbol.dispose](); }
  }
}

/**
 * actor 工具面的减法表：子代理不得再编排、内省、问人或升级作答。
 * 只保留**当前组合里真实存在**的全局工具名（restrict 对未知名抛错），见 restrictTools。
 */
const ACTOR_FORBIDDEN_TOOLS: readonly string[] = [
  'CreateWorkflow', 'AmendWorkflow', 'FillWorkflowHole', 'EvalWorkflowSnippet',
  'ResumeWorkflowRun', 'ResolveWorkflowQuestion', 'GetWorkflowRun', 'ListWorkflowRuns',
  'WorkflowModels',
  'EnterPlanMode', 'ExitPlanMode', 'ReadTopicResource', 'AskUserQuestion', 'ask_user_question',
  'spawn_teammate', 'schedule_create', 'subagent', 'subagent_fork', 'workflow',
];

/** 协议工具：只把结果/问题交回引擎，不算碰过外部世界。 */
const PROTOCOL_TOOL_NAMES: ReadonlySet<string> = new Set(['submit_result', 'escalate', 'skill']);

/** 按名字兜底的「碰过外部世界」集合（exec 上没有 sideEffectScope 时使用）。 */
const WORLD_TOOL_NAMES: ReadonlySet<string> = new Set([
  'read', 'read_image', 'glob', 'grep', 'bash', 'pwsh', 'write', 'edit', 'patch',
  'str_replace', 'notebook_edit', 'web_search', 'web_fetch',
]);

/** 只读工具：用于判断「即将改写工作区」（tools/pre-execute 的 mutate 观察）。 */
const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  'read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'submit_result', 'escalate', 'skill', 'list_agents',
]);

const WORKSPACE_MUTATING_SCOPES: ReadonlySet<string> = new Set(['workspace', 'git', 'system']);

/** 每次 ask 最多停驻三次升级；第 4 次回一条普通结果让模型自行推进。 */
export const MAX_ESCALATIONS_PER_ASK = 3;

/** 与上游逐字同源的引导文案：第 4 次 escalate 返回它，而不是抛错。 */
export const ESCALATION_BUDGET_EXHAUSTED =
  `Escalation budget exhausted: at most ${MAX_ESCALATIONS_PER_ASK} escalations per task. ` +
  'Do not call escalate again. Proceed on your best judgement with the information you have, ' +
  'and state in your final result the assumptions you relied on and the doubts that remain.';

/** 瞬态重驱的续跑提示（同一持久会话上的一轮新 turn）。 */
export const TRANSIENT_CONTINUE_PROMPT =
  'The previous model request failed transiently and was abandoned; continue from where you left off.';

/** 连续多久没有一次成功的模型请求就发 runStalled（与上游 20 分钟一致）。 */
export const WORKFLOW_STALL_NOTIFY_AFTER_MS = 20 * 60_000;

/**
 * 读宿主的可调停滞窗口。dsh 的插件作用域对未 inject 的属性会抛
 * `cannot get property "…" without inject`（Desktop 没有提供这个键），所以不能只靠
 * `typeof ctx.x` 判断；抛错、缺失、非正数都回默认值。
 */
function readStallAfterMs(ctx: Dsh): number {
  try {
    const value = (ctx as unknown as { workflowStallAfterMs?: unknown }).workflowStallAfterMs;
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : WORKFLOW_STALL_NOTIFY_AFTER_MS;
  } catch {
    return WORKFLOW_STALL_NOTIFY_AFTER_MS;
  }
}

/** ACTIVATION_LIMIT_REACHED 的指数退避：250ms 起、8s 封顶。 */
export const ACTIVATION_BACKOFF_BASE_MS = 250;
export const ACTIVATION_BACKOFF_MAX_MS = 8_000;

const TRANSIENT_BACKOFF_BASE_MS = 2_000;
const TRANSIENT_BACKOFF_MAX_MS = 60_000;

/** 上游同一条曲线：2s 起翻倍到 60s 封顶，乘 [0.5, 1] 的抖动。 */
export function transientBackoffMs(attempt: number, random: () => number = Math.random): number {
  const raw = Math.min(TRANSIENT_BACKOFF_MAX_MS, TRANSIENT_BACKOFF_BASE_MS * 2 ** (Math.max(1, attempt) - 1));
  return Math.round(raw * (0.5 + 0.5 * random()));
}

/** 指数退避（容量拒绝）：250ms、500ms、1s……上限 8s（不抖动，便于测试与日志对账）。 */
export function activationBackoffMs(attempt: number): number {
  return Math.min(ACTIVATION_BACKOFF_MAX_MS, ACTIVATION_BACKOFF_BASE_MS * 2 ** (Math.max(1, attempt) - 1));
}

type ModelFailureInspection =
  | { decision: 'stop'; kind: NonNullable<ProviderStopDetails['kind']>; reason: string; providerCode?: string; providerId?: string; modelId?: string; resetAt?: number; rawMessage: string }
  | { decision: 'context_exceeded'; reason: string; rawMessage: string }
  | { decision: 'retry'; reason: string; rawMessage: string; retryAfterMs?: number };

const STOP_CODE_KINDS: Readonly<Record<string, NonNullable<ProviderStopDetails['kind']>>> = {
  AUTH: 'auth',
  INVALID_CREDENTIAL: 'auth',
  MISSING_CREDENTIAL: 'auth',
  QUOTA: 'quota',
  ACCOUNT_QUOTA: 'quota',
  INSUFFICIENT_QUOTA: 'quota',
  NO_ADAPTER: 'not_configured',
  PROVIDER_NOT_FOUND: 'not_configured',
  PROVIDER_NOT_CONFIGURED: 'not_configured',
  MODEL_CONFIG_MISSING: 'not_configured',
  INVALID_MODEL_SELECTION: 'not_configured',
  MODEL_REQUEST_AUTH_MISSING: 'not_configured',
  MODEL_NOT_FOUND: 'model_unavailable',
  UNSUPPORTED_REASONING_EFFORT: 'invalid_request',
  INVALID_REQUEST: 'invalid_request',
};

const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'NETWORK', 'NETWORK_ERROR',
  'OVERLOADED', 'PROVIDER_OVERLOADED', 'STREAM_IDLE_TIMEOUT', 'STALE_CONNECTION', 'UNKNOWN',
]);

const CONTEXT_CODES: ReadonlySet<string> = new Set([
  'CONTEXT_WINDOW_EXCEEDED', 'CONTEXT_LENGTH_EXCEEDED', 'CONTEXT_OVERFLOW', 'CONTEXT_EXCEEDED',
]);

/** 非模型层的错误码（工具 / 子代理装配），绝不能按瞬态模型失败无限重驱。 */
const NON_MODEL_CODE = /^(UNKNOWN_TOOL|TOOL_|ABORTED|ACTIVATION_|DRAINING|DUPLICATE_CHILD|NOT_CONTINUABLE|UNSUPPORTED_CAPABILITY)/;

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function timestampOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

/**
 * 从 turn/end 的错误形状（dsh 的 `LlmError.failure`：`{message, code, status?, providerRetryAfterMs?}`）
 * 或任意 cause 链里读出模型失败事实。不是模型失败时返回 undefined（driver 照旧归 DriverError）。
 */
export function inspectModelFailure(error: unknown, now: number = Date.now()): ModelFailureInspection | undefined {
  if (error === undefined || error === null || typeof error !== 'object') return undefined;
  const chain: Record<string, unknown>[] = [];
  let candidate: unknown = error;
  for (let depth = 0; depth < 4 && candidate !== undefined && candidate !== null && typeof candidate === 'object'; depth += 1) {
    const record = candidate as Record<string, unknown>;
    if (chain.includes(record)) break;
    chain.push(record);
    if (record.failure !== undefined && typeof record.failure === 'object' && record.failure !== null) chain.push(record.failure as Record<string, unknown>);
    candidate = record.cause ?? record.context;
  }
  let code: string | undefined;
  let reason: string | undefined;
  let status: number | undefined;
  let providerCode: string | undefined;
  let providerId: string | undefined;
  let modelId: string | undefined;
  let retryAfterMs: number | undefined;
  let explicitResetAt: number | undefined;
  let message: string | undefined;
  for (const record of chain) {
    code ??= stringOf(record.code);
    reason ??= stringOf(record.reason);
    providerCode ??= stringOf(record.providerCode);
    providerId ??= stringOf(record.providerId);
    modelId ??= stringOf(record.modelId);
    if (status === undefined && typeof record.status === 'number') status = record.status;
    retryAfterMs ??= numberOf(record.retryAfterMs) ?? numberOf(record.providerRetryAfterMs);
    explicitResetAt ??= timestampOf(record.resetAt) ?? timestampOf(record.quotaResetAt);
    message ??= stringOf(record.message);
  }
  const rawMessage = (message ?? '').slice(0, 2000);
  const normalizedReason = reason ?? code?.toLowerCase();
  const quotaResetAt = (kind: NonNullable<ProviderStopDetails['kind']>): number | undefined => {
    if (kind !== 'quota') return undefined;
    if (explicitResetAt !== undefined) return explicitResetAt;
    if (retryAfterMs !== undefined) return now + retryAfterMs;
    return undefined;
  };
  if (reason === 'context_exceeded' || (code !== undefined && CONTEXT_CODES.has(code))) {
    return { decision: 'context_exceeded', reason: normalizedReason ?? 'context_exceeded', rawMessage };
  }
  if (reason === 'cancelled') return undefined;
  if (code !== undefined && STOP_CODE_KINDS[code] !== undefined) {
    const kind = STOP_CODE_KINDS[code]!;
    const resetAt = quotaResetAt(kind);
    return { decision: 'stop', kind, reason: normalizedReason ?? code.toLowerCase(), ...(providerCode ? { providerCode } : {}), ...(providerId ? { providerId } : {}), ...(modelId ? { modelId } : {}), ...(resetAt === undefined ? {} : { resetAt }), rawMessage };
  }
  if (reason === 'auth_failed') return { decision: 'stop', kind: 'auth', reason, ...(providerCode ? { providerCode } : {}), rawMessage };
  if (reason === 'provider_not_configured') return { decision: 'stop', kind: 'not_configured', reason, ...(providerCode ? { providerCode } : {}), rawMessage };
  if (reason === 'model_not_found') return { decision: 'stop', kind: 'model_unavailable', reason, ...(providerCode ? { providerCode } : {}), rawMessage };
  if (reason === 'invalid_request' && code !== 'INVALID_MODEL_RESPONSE') {
    return { decision: 'stop', kind: 'invalid_request', reason, ...(providerCode ? { providerCode } : {}), rawMessage };
  }
  if (reason === 'quota_exceeded' || reason === 'insufficient_quota') {
    const resetAt = quotaResetAt('quota');
    return { decision: 'stop', kind: 'quota', reason, ...(providerCode ? { providerCode } : {}), ...(resetAt === undefined ? {} : { resetAt }), rawMessage };
  }
  if (status === 401 || status === 403) return { decision: 'stop', kind: 'auth', reason: normalizedReason ?? `http_${status}`, rawMessage };
  if (status === 404) return { decision: 'stop', kind: 'model_unavailable', reason: normalizedReason ?? 'http_404', rawMessage };
  if (status === 400 || status === 422) return { decision: 'stop', kind: 'invalid_request', reason: normalizedReason ?? `http_${status}`, rawMessage };
  if (code !== undefined && NON_MODEL_CODE.test(code)) return undefined;
  if (code !== undefined && TRANSIENT_CODES.has(code)) {
    return { decision: 'retry', reason: normalizedReason ?? 'transient', rawMessage, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
  }
  if (retryAfterMs !== undefined || status === 429 || (status !== undefined && status >= 500)) {
    return { decision: 'retry', reason: normalizedReason ?? 'transient', rawMessage, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
  }
  // 分类器不认识的业务码（带 code 但没有 status）按上游策略继续重试；UNKNOWN 之外的裸错误没有
  // 足够证据说明是模型层失败，交回 DriverError。
  if (code !== undefined && code !== 'UNKNOWN') {
    return { decision: 'retry', reason: normalizedReason ?? 'unknown_provider_code', rawMessage, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
  }
  if (reason !== undefined) return { decision: 'retry', reason, rawMessage, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
  return undefined;
}

/** 把 turn/end 的 `reason.error` 还原成带 `failure` 事实的 Error，供上面的检查器读取。 */
function turnFailure(terminal: Dsh): Error {
  const failure = terminal?.error;
  const message = stringOf(failure?.message) ?? `Actor turn ended: ${JSON.stringify(terminal)}`;
  const error = new Error(message);
  const record = error as Error & Record<string, unknown>;
  record.name = 'WorkflowModelTurnError';
  if (failure !== undefined && failure !== null && typeof failure === 'object') {
    record.failure = failure;
    record.code = stringOf((failure as Dsh).code);
    record.status = (failure as Dsh).status;
    record.providerRetryAfterMs = (failure as Dsh).providerRetryAfterMs;
  }
  return error;
}

function driverError(message: string, cause?: unknown): WorkflowError {
  return new WorkflowError('DriverError', message, cause === undefined ? undefined : { cause });
}

function submitParameters(message: AskMessage | undefined) {
  return {
    type: 'object',
    properties: { result: message?.typed ? (message.schema ?? {}) : {} },
    required: ['result'],
    additionalProperties: false,
  };
}

function submitKey(message: AskMessage | undefined): string {
  return message?.typed ? `typed:${JSON.stringify(message.schema ?? {})}` : 'untyped';
}

// DSH owns local child creation, residency, capacity, release, and cold resume.
export class DshDriver implements WorkflowDriver {
  readonly actors = new Map<string, ActorState>();
  readonly asks = new Map<string, AskState>();
  readonly work = new Set<Promise<unknown>>();
  readonly routes: Record<string, Record<string, string>>;
  private readonly removeCreatedListener: () => void;
  private readonly removeSessionEventListener?: () => void;
  private unsubscribeConcurrency?: () => void;
  private readonly concurrencyPort?: WorkflowConcurrencyPort;
  private readonly seatGate?: WorkflowRunSeatGate;
  private readonly quiesceMs: number;
  private lastCap?: number;
  private readonly stallAfterMs: number;
  private disposed = false;
  private stallTimer?: ReturnType<typeof setTimeout>;
  private stallNotified = false;
  private lastSuccessAt = Date.now();
  private readonly stallReasons = new Map<string, number>();
  defaultRoute: Record<string, string>;
  subagentPermission: SubagentPermissionMode;
  private hasExplicitDefaultModel: boolean;
  private readonly getDefaultPermission: () => SubagentPermissionMode;
  private readonly onSandboxChange?: (mode: SandboxMode) => void;
  constructor(
    readonly ctx: Dsh,
    readonly parent: Dsh,
    readonly runId: string,
    readonly journal: SqliteJournal,
    readonly sink: WorkflowReportSink,
    readonly world: World,
    readonly backend: NativeActorBackend,
    readonly onEvent: (event: any) => void,
    readonly onQuestion: (ask: AskState, question: string, signal: AbortSignal, context?: string) => Promise<string>,
    defaultRoute: Record<string, string> = {},
    routes: Record<string, Record<string, string>> = {},
    options: DshDriverOptions = {},
  ) {
    this.defaultRoute = { ...defaultRoute };
    this.routes = routes;
    this.subagentPermission = options.subagentPermission ?? 'inherit';
    this.hasExplicitDefaultModel = options.hasExplicitDefaultModel ?? false;
    this.getDefaultPermission = options.getDefaultPermission ?? (() => 'inherit');
    this.onSandboxChange = options.onSandboxChange;
    this.concurrencyPort = options.concurrencyPort;
    this.seatGate = options.seatGate;
    this.quiesceMs = options.quiesceMs ?? AMEND_TRANSCRIPT_QUIESCE_MS;
    if (this.concurrencyPort !== undefined) {
      this.unsubscribeConcurrency = this.concurrencyPort.subscribe(this.runId, change => {
        this.lastCap = change.next;
        try { this.sink.concurrencyChanged?.(change); }
        catch (error) { this.ctx.logger?.warn?.(`Workflow concurrency-changed report failed: ${describeCause(error)}`); }
      });
    }
    // 宿主可用 ctx.workflowStallAfterMs 调整停滞通知窗口（运维/测试）；默认与上游一致的 20 分钟。
    // 真实 dsh 的插件作用域对未 inject 的属性会**抛错**而不是返回 undefined（Desktop 就没有提供
    // 这个键），所以这里必须兜住——否则 CreateWorkflow 在审批通过后直接失败。
    this.stallAfterMs = readStallAfterMs(this.ctx);
    this.removeCreatedListener = this.ctx.on('agent/created', ({ agent }: Dsh) => this.installAsk(agent));
    this.removeSessionEventListener = typeof this.ctx?.on === 'function'
      ? this.ctx.on('session/event', (session: any, event: any) => {
          if (this.disposed) return;
          const sid = session?.id ?? session?.sessionId;
          if (sid !== this.parent?.id) return;
          const type = event?.type;
          if (type === 'sandbox/mode' || type === 'permission/preset') {
            const effective = this.effectiveRunSandboxMode();
            this.world.setSandboxMode(effective);
            this.onSandboxChange?.(effective);
            this.syncAllResidentActors();
          } else if (type === 'model/selection' && !this.hasExplicitDefaultModel) {
            const nextParentRoute = resolveSessionModelRoute(this.parent);
            if (nextParentRoute.provider && nextParentRoute.model) {
              this.applyDefaultRouteUpdate({
                provider: nextParentRoute.provider,
                model: nextParentRoute.model,
                ...(nextParentRoute.reasoningEffort ? { reasoningEffort: nextParentRoute.reasoningEffort } : {}),
              }, false);
            }
          }
        })
      : undefined;
  }

  effectiveRunSandboxMode(): SandboxMode {
    return resolveEffectiveSandboxMode(this.ctx, this.parent, this.subagentPermission, this.getDefaultPermission());
  }

  effectiveSandboxForActor(actor: ActorState): SandboxMode {
    return resolveEffectiveSandboxMode(
      this.ctx,
      this.parent,
      actor.sandboxMode,
      this.subagentPermission,
      this.getDefaultPermission(),
    );
  }

  setDefaultRoute(route: Record<string, string>, explicit = true): void {
    this.applyDefaultRouteUpdate(route, explicit);
  }

  private applyDefaultRouteUpdate(route: Record<string, string>, explicit: boolean): void {
    this.defaultRoute = { ...route };
    this.hasExplicitDefaultModel = explicit;
    const canonical = route.provider && route.model
      ? `${route.provider}/${route.model}${route.reasoningEffort ? `$${route.reasoningEffort}` : ''}`
      : undefined;
    for (const actor of this.actors.values()) {
      if (actor.persona.model || actor.seed?.resolvedModel) continue;
      actor.route = { ...this.defaultRoute };
      actor.resolvedModel = canonical;
      this.persistActorRecord(actor);
      if (actor.agent) void this.syncActorEnvironment(actor, actor.agent);
    }
  }

  setSubagentPermission(permission: SubagentPermissionMode): void {
    this.subagentPermission = permission;
    const effective = this.effectiveRunSandboxMode();
    this.world.setSandboxMode(effective);
    this.onSandboxChange?.(effective);
    this.syncAllResidentActors();
  }

  configureActor(
    actorId: string,
    patch: { route?: Record<string, string>; resolvedModel?: string; sandboxMode?: SubagentPermissionMode },
  ): void {
    const actor = [...this.actors.values()].find(
      candidate => candidate.id === actorId || refToString(candidate.ref) === actorId || candidate.persona.name === actorId,
    );
    if (!actor) throw new Error(`Unknown workflow actor: ${actorId}`);
    if (patch.route !== undefined) {
      actor.route = { ...patch.route };
      actor.resolvedModel = patch.resolvedModel;
    }
    if (patch.sandboxMode !== undefined) {
      actor.sandboxMode = patch.sandboxMode;
    }
    this.persistActorRecord(actor);
    if (actor.agent) void this.syncActorEnvironment(actor, actor.agent);
  }

  syncAllResidentActors(): void {
    for (const actor of this.actors.values()) {
      if (actor.agent && !actor.released) {
        void this.syncActorEnvironment(actor, actor.agent);
      }
    }
  }

  private persistActorRecord(actor: ActorState): void {
    const key = refToString(actor.ref);
    this.journal.setActorState(this.runId, key, {
      id: actor.id,
      ref: actor.ref,
      persona: actor.persona,
      seed: actor.seed,
      route: actor.route,
      resolvedModel: actor.resolvedModel,
      ...(actor.sandboxMode === undefined ? {} : { sandboxMode: actor.sandboxMode }),
      ...(actor.transcriptSourceSessionId === undefined ? {} : { transcriptSourceSessionId: actor.transcriptSourceSessionId }),
    });
    const existing = typeof this.journal.getActor === 'function'
      ? this.journal.getActor(this.runId, actor.ref.siteId, actor.ref.ordinal)
      : undefined;
    this.journal.putActor({
      runId: this.runId,
      siteId: actor.ref.siteId,
      ordinal: actor.ref.ordinal,
      name: existing?.name ?? actor.persona.name,
      persona: existing?.persona ?? actor.persona,
      sessionId: actor.id,
      ...(actor.resolvedModel === undefined ? {} : { resolvedModel: actor.resolvedModel }),
    });
  }

  async createActorSession(ref: ActorRef, persona: PersonaSpec, seed?: ActorSessionSeed): Promise<SessionRef> {
    const key = refToString(ref);
    const saved = this.journal.actorState<{ id: string; route?: Record<string, string>; resolvedModel?: string; sandboxMode?: SubagentPermissionMode }>(this.runId, key);
    const id = saved?.id ?? `dwfa-${createHash('sha256').update(`${this.runId}:${key}`).digest('hex').slice(0,32)}`;
    const route = saved?.route && saved.route.provider && saved.route.model
      ? saved.route
      : seed?.resolvedModel
        ? this.parseRoute(seed.resolvedModel)
        : persona.model
          ? this.routes[persona.model]
          : this.defaultRoute;
    if (persona.model && !route) throw new Error(`Unresolved model ${persona.model}`);
    const resolvedModel = saved?.resolvedModel ?? (route && typeof route.provider === 'string' && typeof route.model === 'string'
      ? `${route.provider}/${route.model}${route.reasoningEffort ? `$${route.reasoningEffort}` : ''}`
      : undefined);
    const transcriptSourceSessionId = seed?.sourceSessionId;
    const actor: ActorState = {
      id,
      ref,
      persona,
      seed,
      route: route ?? {},
      resolvedModel,
      ...(saved?.sandboxMode === undefined ? {} : { sandboxMode: saved.sandboxMode }),
      transcriptSourceSessionId,
      tail: Promise.resolve(),
    };
    this.actors.set(id, actor);
    if (seed) this.backend.seeds.set(id, seed);
    this.persistActorRecord(actor);
    return { id };
  }

  private parseRoute(value: string) {
    const [selection, reasoningEffort] = value.split('$');
    const slash = selection.indexOf('/');
    if (slash < 1) throw new Error('Invalid pinned model');
    return { provider: selection.slice(0, slash), model: selection.slice(slash + 1), ...(reasoningEffort ? { reasoningEffort } : {}) };
  }

  startAsk(session: SessionRef, instance: InstanceRef, message: AskMessage) {
    const actor = this.actors.get(session.id);
    if (!actor) {
      this.sink.askFailed(instance, driverError(`Unknown actor session ${session.id}`));
      return;
    }
    const state: AskState = {
      actor, instance, message, controller: new AbortController(), accepted: false, cancelled: false,
      lastText: '', totalTokens: 0, searchCount: 0, toolCalls: 0, worldToolCalls: 0, turns: 0, requests: 0,
      escalationsUsed: 0, transientAttempts: 0, ended: Promise.withResolvers<Dsh>(),
    };
    this.asks.set(refToString(instance), state);
    actor.current = state;
    this.seatGate?.askStarted(actor.id, instance);
    // 同一个常驻 agent 接到下一个 ask 时不会再有 agent/created：schema 变化必须在这里就重装。
    // 如果旧 agent 已被 drainChildren 释放，则先清理陈旧句柄，等 sendMessage 冷恢复触发 agent/created。
    if (actor.agent && !this.isActorAgentAlive(actor)) {
      this.clearActorAgent(actor);
    }
    if (actor.agent && actor.installed) {
      try { this.syncSubmitSchema(actor, actor.agent); }
      catch (error) {
        this.sink.askFailed(instance, driverError(`Failed to install the workflow submit tool: ${describeCause(error)}`, error));
        state.settled = true;
        return;
      }
    }
    this.queue(state);
  }

  private queue(state: AskState) {
    const task = state.actor.tail.then(() => this.perform(state)).catch(error => {
      if (!state.cancelled && !state.accepted) {
        state.settled = true;
        // Include the stack: the journal only persists code/message, and the real Desktop
        // surfaces a bare `Cannot read properties of undefined (reading 'id')` otherwise.
        // The host may throw an Error from another realm, so do not rely on `instanceof`.
        const record = error as { message?: unknown; stack?: unknown } | null;
        const text = typeof record?.message === 'string' ? record.message : String(error);
        const stack = typeof record?.stack === 'string' ? record.stack : '';
        this.sink.askFailed(state.instance, driverError(stack ? `${text}\n${stack}` : text, error));
      }
    });
    state.actor.tail = task;
    this.track(task);
  }

  private track(task: Promise<unknown>) {
    this.work.add(task);
    void task.then(() => this.work.delete(task), () => this.work.delete(task));
  }

  /**
   * 一个 ask 的完整执行：成功路径一次；瞬态模型失败按退避在同一会话上重驱，直到成功、取消或
   * 撞上确定性失败（stopRun / ContextLimit）。
   */
  private async perform(state: AskState) {
    state.actor.current = state;
    let input: string | undefined;
    try {
      while (true) {
        try {
          await this.performOnce(state, input);
          return;
        } catch (error) {
          if (state.cancelled || state.accepted) return;
          const inspection = inspectModelFailure(error);
          if (inspection === undefined) throw error;
          if (inspection.decision === 'stop') {
            this.sink.stopRun(this.providerStopError(state, inspection, error));
            this.announceFinished(state);
            return;
          }
          if (inspection.decision === 'context_exceeded') {
            state.settled = true;
            this.sink.askFailed(state.instance, new WorkflowError(
              'ContextLimit',
              `Subagent ${state.actor.persona.name ?? refToString(state.actor.ref)} exceeded the model's context window even after compaction. ` +
                'Give this ask a smaller input or split the work across subagents.',
              { cause: error },
            ));
            this.announceFinished(state);
            return;
          }
          await this.waitForTransientRedrive(state, inspection, error);
          if (state.cancelled) return;
          input = TRANSIENT_CONTINUE_PROMPT;
        }
      }
    } finally {
      if (state.actor.current === state) state.actor.current = undefined;
    }
  }

  private async performOnce(state: AskState, input?: string) {
    const signal = state.controller.signal;
    signal.throwIfAborted();
    const text = input ?? state.message.instructions;
    this.reportWaiting(state, { cause: 'slot' });
    if (this.seatGate?.needsWait(state.actor.id)) {
      await this.seatGate.acquireSeat(state.actor.id, signal);
    }
    let ticket: ConcurrencyAdmissionTicket | undefined;
    if (this.concurrencyPort !== undefined) {
      const bucketKey = concurrencyKeyOf(state.actor.route);
      ticket = this.concurrencyPort.tryAdmit(this.runId, bucketKey)
        ?? await this.concurrencyPort.admit(this.runId, bucketKey, signal);
    }
    try {
      // 全新 actor 的 id 是确定性的，但宿主里还没有对应会话；真实 dsh 的
      // sessionPersistence.stat 会对未知 id 抛 `Cannot read properties of undefined (reading 'id')`。
      // 只有 journal 里有旧记录的 actor（resume/amend）才需要问宿主；已经在本进程拿到
      // activation 的 actor 直接复用同一会话，不再查表。
      let stored: unknown;
      if (state.actor.activation !== undefined) {
        stored = { id: state.actor.id };
      } else {
        try {
          stored = await this.ctx.sessionPersistence.stat(state.actor.id, { signal });
        } catch (error) {
          // 真实 dsh 对未知 id 会抛 `Cannot read properties of undefined (reading 'id')`；
          // 新 actor 的确定性 id 还没有宿主会话，按「没有旧会话」处理并走 startActivation。
          if (signal.aborted) throw error;
          stored = undefined;
        }
      }
      if (stored) {
        await this.withCapacityRetry(() => this.ctx.subagents.sendMessage(
            this.parent,
            state.actor.id,
            [{ type: 'text', text }],
            { signal },
          ), state);
        await untilAborted(state.ended.promise, signal);
        const agent = state.agent ?? state.actor.agent;
        if (!agent) throw new Error('DSH did not publish the workflow actor before its turn started');
        state.agent = agent;
        signal.throwIfAborted();
        if (!state.actor.installed) await this.installAsk(agent);
        else await this.syncActorEnvironment(state.actor, agent, signal);
        await untilAborted(agent.whenIdle(), signal);
        await this.drainActorChild(state.actor.id);
        await this.finishAsk(state, state.terminal);
        ticket?.succeeded();
        return;
      }
      if (this.parent?.session?.header && !this.parent.session.header.cwd) {
        this.parent.session.header.cwd = this.world.cwd;
      }
      const depth = resolveChildDepth(this.parent);
      const maxDepth = this.ctx.subagents.resolveMaxDepth();
      const request = {
        parent: this.parent,
        cwd: this.world.cwd,
        prompt: [{ type: 'text', text }],
        agentOptions: resolveChildAgentOptions(this.parent, state.actor.route, depth),
        ...(maxDepth === undefined ? {} : { maxDepth }),
      };
      // dsh 0.2.2-rc.3 flattened the activation spec: `parent`/`cwd`/`prompt`/
      // `agentOptions`/`maxDepth` live at the top level (rc.1 nested them under
      // `request`). Send both shapes so the same driver works on rc.1 and rc.3;
      // each version ignores the other's keys.
      const activation: Dsh = await this.withCapacityRetry<Dsh>(() => this.ctx.subagents.startActivation({
        provider: this.backend.name,
        label: state.actor.persona.name ?? state.actor.id,
        childId: state.actor.id,
        delivery: 'caller',
        signal,
        ...request,
        request,
      }), state);
      state.actor.activation = activation;
      const terminal = await untilAborted(state.ended.promise, signal);
      // dsh 的 receipt 带 result promise；最小宿主/测试 fake 可能只给 activation 句柄，
      // 此时以 turn/end 的终态为准（成功与否已由下面 finishAsk 判定）。
      const result: Dsh = activation.result === undefined
        ? { stopReason: terminal?.kind === 'completed' ? 'completed' : 'error' }
        : await untilAborted(activation.result, signal);
      if (terminal?.kind !== 'completed' && terminal?.kind !== undefined) {
        await this.finishAsk(state, terminal);
        ticket?.succeeded();
        return;
      }
      if (result.stopReason !== 'completed') {
        throw new Error(`Actor activation ended: ${result.stopReason}${result.diagnostic ? ` (${result.diagnostic})` : ''}`);
      }
      await this.finishAsk(state, terminal);
      ticket?.succeeded();
    } catch (error) {
      if (ticket !== undefined) {
        if (!state.cancelled && !state.accepted) {
          const inspection = inspectModelFailure(error);
          if (inspection?.decision === 'retry') {
            const throttleReason = throttleReasonOf(inspection, error);
            if (throttleReason !== undefined) ticket.throttled(throttleReason, inspection.retryAfterMs);
            else ticket.failedTransient();
          } else {
            ticket.release();
          }
        } else {
          ticket.release();
        }
      }
      throw error;
    } finally {
      ticket?.release();
    }
  }

  /** ACTIVATION_LIMIT_REACHED：带 attempt 的指数退避（250ms→8s），等待期间尊重取消。 */
  private async withCapacityRetry<T>(operation: () => Promise<T>, state: AskState): Promise<T> {
    let attempt = 0;
    while (true) {
      state.controller.signal.throwIfAborted();
      try { return await operation(); }
      catch (error) {
        if ((error as Dsh)?.code !== 'ACTIVATION_LIMIT_REACHED') throw error;
        attempt += 1;
        this.reportWaiting(state, { cause: 'slot', attempt, delayMs: activationBackoffMs(attempt) });
        await this.delay(state.controller.signal, activationBackoffMs(attempt));
      }
    }
  }

  /**
   * 上报一次等待，但吞掉与上一段等待逐字段相同的重复（官方 reportWaiting 的同一条规则）。
   * 一个 ask 的首次 slot 等待、容量重试的每次 attempt、backoff 与随后的 slot 都是不同的
   * 等待信息，所以各报一条；只有同一段等待里的同文重复被吞掉。
   */
  private reportWaiting(state: AskState, info: AskWaitInfo) {
    if (state.reportedWait !== undefined && sameWait(state.reportedWait, info)) return;
    state.reportedWait = info;
    this.sink.askWaiting(state.instance, info);
  }

  private async waitForTransientRedrive(state: AskState, inspection: Extract<ModelFailureInspection, { decision: 'retry' }>, error: unknown) {
    const attempt = state.transientAttempts + 1;
    state.transientAttempts = attempt;
    const retryAfterMs = inspection.retryAfterMs;
    const delayMs = retryAfterMs ?? transientBackoffMs(attempt);
    this.reportWaiting(state, {
      cause: 'backoff',
      reason: inspection.reason,
      attempt,
      delayMs,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    });
    this.noteStallRetry(inspection.reason);
    this.ctx.logger?.warn?.('Dynamic workflow subagent turn failed transiently; redriving', {
      attempt, delayMs, instance: refToString(state.instance), reason: inspection.reason, runId: this.runId,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    await this.delay(state.controller.signal, delayMs);
    if (state.cancelled) return;
    // 重驱是同一个 ask 的又一轮：只清这一轮的工作态，用量与工具计数保留。
    state.turn = undefined;
    state.terminal = undefined;
    state.lastText = '';
    state.staged = undefined;
    state.committed = undefined;
    state.ended = Promise.withResolvers<Dsh>();
    state.actor.current = state;
  }

  private delay(signal: AbortSignal, delayMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason ?? new Error('Workflow actor cancelled')); return; }
      const abort = () => { clearTimeout(timer); reject(signal.reason ?? new Error('Workflow actor cancelled')); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, Math.max(0, delayMs));
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  private providerStopError(state: AskState, inspection: Extract<ModelFailureInspection, { decision: 'stop' }>, error: unknown): WorkflowError {
    const personaName = state.actor.persona.name;
    const details: ProviderStopDetails = {
      kind: inspection.kind,
      reason: inspection.reason,
      subagent: refToString(state.instance),
      ...(personaName === undefined || personaName === '' ? {} : { subagentName: personaName }),
      ...(inspection.providerId === undefined ? {} : { providerId: inspection.providerId }),
      ...(inspection.modelId === undefined ? {} : { modelId: state.actor.route.model ?? inspection.modelId }),
      ...(inspection.providerCode === undefined ? {} : { providerCode: inspection.providerCode }),
      ...(inspection.resetAt === undefined ? {} : { resetAt: inspection.resetAt }),
      ...(inspection.rawMessage === undefined || inspection.rawMessage.length === 0 ? {} : { rawMessage: inspection.rawMessage }),
    };
    return new WorkflowError('ProviderStop', `Subagent ${personaName ?? refToString(state.instance)} stopped the workflow run: ${inspection.reason}`, {
      providerStop: details,
      cause: error,
    });
  }

  private announceFinished(state: AskState) {
    if (state.finishedAnnounced) return;
    state.finishedAnnounced = true;
    try {
      // 停驻问题按 **actor** 记录（service.escalate 写 actorSiteId/actorOrdinal），所以撤回键是
      // actor ref；ask 实例另带一份供诊断。
      this.onEvent({ type: 'ask-finished', instance: state.actor.ref, ask: state.instance });
    }
    catch (error) { this.ctx.logger?.warn?.(`Workflow ask-finished event failed: ${describeCause(error)}`); }
  }

  // ——————————————————————— 停滞时钟（run 级） ———————————————————————

  private noteStallSuccess() {
    this.lastSuccessAt = Date.now();
    this.stallNotified = false;
    this.stallReasons.clear();
    this.cancelStallTimer();
  }

  private noteStallRetry(reason: string) {
    if (this.disposed || this.stallNotified) return;
    this.stallReasons.set(reason, (this.stallReasons.get(reason) ?? 0) + 1);
    if (this.stallTimer !== undefined) return;
    const remaining = Math.max(0, this.stallAfterMs - (Date.now() - this.lastSuccessAt));
    this.stallTimer = setTimeout(() => this.fireStall(), remaining);
    (this.stallTimer as { unref?: () => void }).unref?.();
  }

  private fireStall() {
    this.stallTimer = undefined;
    if (this.disposed || this.stallNotified) return;
    const sinceMs = Date.now() - this.lastSuccessAt;
    if (sinceMs < this.stallAfterMs) {
      this.stallTimer = setTimeout(() => this.fireStall(), this.stallAfterMs - sinceMs);
      (this.stallTimer as { unref?: () => void }).unref?.();
      return;
    }
    if (this.stallReasons.size === 0) return;
    this.stallNotified = true;
    let reason: string | undefined;
    let best = 0;
    for (const [candidate, count] of this.stallReasons) if (count > best) { reason = candidate; best = count; }
    try {
      this.sink.runStalled({
        sinceMs,
        ...(reason === undefined ? {} : { reason }),
        ...(this.lastCap === undefined ? {} : { cap: this.lastCap }),
      });
    }
    catch (error) { this.ctx.logger?.warn?.(`Workflow run-stalled report failed: ${describeCause(error)}`); }
  }

  private cancelStallTimer() {
    if (this.stallTimer !== undefined) { clearTimeout(this.stallTimer); this.stallTimer = undefined; }
  }

  // ——————————————————————— 工具面安装（每个 agent 一次） ———————————————————————

  private async syncActorEnvironment(actor: ActorState, agent: Dsh, signal?: AbortSignal): Promise<void> {
    if (!agent) return;
    const effectiveSignal = signal ?? actor.current?.controller.signal ?? new AbortController().signal;
    if (agent.session?.header && !agent.session.header.cwd) {
      agent.session.header.cwd = this.world.cwd;
    }
    let currentCwd: string | undefined;
    try { currentCwd = this.ctx?.workingDirectory?.get?.(agent?.session ?? agent); }
    catch { currentCwd = undefined; }
    if (currentCwd !== this.world.cwd && typeof this.ctx?.workingDirectory?.set === 'function') {
      await this.ctx.workingDirectory.set(agent, this.world.cwd, effectiveSignal);
    }

    const targetSandbox = this.effectiveSandboxForActor(actor);
    const currentOverride = (() => {
      try {
        const override = this.ctx?.sandboxPolicy?.overrideOf?.(agent?.session);
        if (override) return override;
      } catch { /* ignore */ }
      try {
        const current = this.ctx?.sandbox?.current?.(agent?.session);
        if (current) return current;
      } catch { /* ignore */ }
      const events = agent?.session?.events;
      if (Array.isArray(events)) {
        for (let i = events.length - 1; i >= 0; i--) {
          if (events[i]?.type === 'sandbox/mode') return events[i]?.data?.mode ?? events[i]?.mode;
        }
      }
      return undefined;
    })();
    if (currentOverride !== targetSandbox && typeof agent?.session?.append === 'function') {
      try {
        agent.session.append('sandbox/mode', { mode: targetSandbox });
      } catch (error) {
        this.ctx.logger?.warn?.(`Workflow actor sandbox sync failed: ${describeCause(error)}`);
      }
    }

    const route = actor.route;
    if (route?.provider && route?.model) {
      const selection = {
        provider: route.provider,
        model: route.model,
        ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
      };
      if (agent.options && typeof agent.options === 'object') {
        agent.options = { ...agent.options, ...selection };
      }
      const currentRoute = resolveSessionModelRoute(agent);
      const changed = currentRoute.provider !== selection.provider
        || currentRoute.model !== selection.model
        || (currentRoute.reasoningEffort ?? undefined) !== (selection.reasoningEffort ?? undefined);
      if (changed) {
        try {
          if (typeof agent?.model?.select === 'function') {
            agent.model.select(selection);
          } else if (typeof agent?.session?.append === 'function') {
            agent.session.append('model/selection', selection);
          }
        } catch (error) {
          this.ctx.logger?.warn?.(`Workflow actor model sync failed: ${describeCause(error)}`);
        }
      }
    }
  }

  private async installAsk(agent: Dsh) {
    const actor = this.actors.get(agent.id);
    if (!actor || actor.released) return;
    if (actor.agent === agent && actor.installed) {
      await this.syncActorEnvironment(actor, agent, actor.current?.controller.signal);
      try { this.syncSubmitSchema(actor, agent); }
      catch (error) { this.failAsk(actor, `Failed to refresh the workflow submit tool: ${describeCause(error)}`, error); }
      return;
    }
    actor.agent = agent;
    actor.registeredInAgents = (() => {
      try { return typeof this.ctx?.agents?.get === 'function' && this.ctx.agents.get(actor.id) === agent; }
      catch { return false; }
    })();
    const scope = agent.ctx;
    try {
      // 先做工具面减法；restrict 失败只 warn，绝不连带丢掉 submit_result/escalate。
      try { this.restrictTools(scope); }
      catch (error) { this.ctx.logger?.warn?.(`Workflow actor tool restriction failed: ${describeCause(error)}`); }
      if (actor.persona.system) scope.systemPrompt.section({ name: 'deployment:persona-prefix', order: scope.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'), text: actor.persona.system });
      await this.syncActorEnvironment(actor, agent, actor.current?.controller.signal);
      this.registerEscalate(actor, scope);
      this.registerGuard(actor, scope);
      this.registerObservers(actor, scope);
      // 工具与监听已在位：之后即使 submit schema 重注册失败也不再走整段安装（避免同名工具重复注册）。
      actor.installed = true;
      this.syncSubmitSchema(actor, agent);
      scope.systemPrompt.section({
        name: 'workflow:task',
        order: 99,
        text: `You are ${actor.persona.name ?? 'a workflow subagent'}. Work on one task at a time in this persistent conversation. If the current task declares a result schema, finish by calling submit_result with the typed result; otherwise finish with your final text answer. Use escalate to ask the main agent. Write for the user.`,
      });
    } catch (error) {
      this.failAsk(actor, `Failed to install the workflow actor tools: ${describeCause(error)}`, error);
    }
  }

  private failAsk(actor: ActorState, message: string, cause: unknown) {
    const state = actor.current;
    if (state === undefined) { this.ctx.logger?.warn?.(message); return; }
    state.settled = true;
    this.sink.askFailed(state.instance, driverError(message, cause));
    this.announceFinished(state);
  }

  /** deny 名单只保留当前组合已注册的全局工具名（dsh 的 restrict 对未知名抛错）。 */
  private restrictTools(scope: Dsh) {
    let known: Set<string> | undefined;
    try {
      const view = scope.tools.view?.(scope);
      const names = view?.restrictableNames;
      if (names instanceof Set) known = names as Set<string>;
      else if (Array.isArray(names)) known = new Set(names as string[]);
    } catch { known = undefined; }
    const exists = (name: string): boolean => {
      if (known !== undefined) return known.has(name);
      try { return scope.tools.get?.(name, scope) !== undefined; }
      catch { return false; }
    };
    const deny = ACTOR_FORBIDDEN_TOOLS.filter(exists);
    if (deny.length > 0) scope.tools.restrict({ deny });
  }

  private syncSubmitSchema(actor: ActorState, agent: Dsh) {
    const state = actor.current;
    const key = submitKey(state?.message);
    if (actor.submitKey === key && actor.submitDispose !== undefined) return;
    const previous = actor.submitDispose;
    actor.submitDispose = undefined;
    actor.submitKey = undefined;
    try { previous?.(); }
    catch (error) { this.ctx.logger?.warn?.(`Workflow submit tool dispose failed: ${describeCause(error)}`); }
    try {
      this.registerSubmit(actor, agent, state?.message, key);
    } catch (error) {
      // 重注册失败（例如旧 registration 尚未退场）时退回 generic：execute 始终按 actor.current
      // 的 schema 校验，声明落后不改变语义，但至少工具仍叫 submit_result。
      this.ctx.logger?.warn?.(`Workflow submit tool re-register failed; falling back to the generic schema: ${describeCause(error)}`);
      this.registerSubmit(actor, agent, undefined, 'untyped');
    }
  }

  private registerSubmit(actor: ActorState, agent: Dsh, message: AskMessage | undefined, key: string) {
    const scope = agent.ctx;
    const disposer = scope.tools.register({
      name: 'submit_result',
      description: 'Submit the result of the current workflow task. The task identity is bound by the host.',
      parameters: submitParameters(message),
      output: { schema: { type: 'object', properties: { accepted: { type: 'boolean' } }, required: ['accepted'] }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: async (args: { result: unknown }, exec: Dsh) => {
        const state = actor.current;
        if (state === undefined || state.cancelled) throw new Error('No workflow task is in flight.');
        if (!state.message.typed) throw new Error('This task expects a final text answer.');
        // 与引擎 scheduler-submit.ts 的 normalizeSubmit 保持同一归一化契约：
        // 原值合法则直接暂存；原值不合法且是 JSON 字符串时做单次 JSON.parse 再校验。
        const normalized = normalizeSubmitValue(state.message.schema, args.result);
        if (normalized.violations.length === 0) {
          state.staged = { token: exec.token, value: normalized.value };
          exec.concludeTurn();
          return { accepted: true };
        }
        state.lastSubmitVerdict = undefined;
        this.sink.askSubmitAttempted(state.instance, args.result);
        if (state.accepted) {
          state.staged = { token: exec.token, value: normalized.value };
          exec.concludeTurn();
          return { accepted: true };
        }
        if (state.cancelled) {
          exec.concludeTurn();
          throw new Error('submit_result repair budget exhausted.');
        }
        const verdict = state.lastSubmitVerdict as SubmitVerdict | undefined;
        const effectiveViolations = verdict?.kind === 'reject'
          ? verdict.violations
          : normalized.violations;
        throw new Error(JSON.stringify(effectiveViolations));
      },
    });
    actor.submitDispose = typeof disposer === 'function' ? disposer : () => undefined;
    actor.submitKey = key;
  }

  private registerEscalate(actor: ActorState, scope: Dsh) {
    scope.tools.register({
      name: 'escalate',
      description: [
        'Escalate a blocking question to the main agent and wait for its answer.',
        'Ask ONE focused question answerable in a sentence, and pass what you tried and where you are stuck in `context`.',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            minLength: 1,
            maxLength: 4000,
            description: 'The single focused question that unblocks you.',
          },
          context: {
            type: 'string',
            description: 'What you already tried and where exactly you are stuck — the evidence the answerer needs.',
          },
        },
        required: ['question'],
        additionalProperties: false,
      },
      output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
      execute: async (args: { question: string; context?: string }) => {
        const state = actor.current;
        if (state === undefined || state.cancelled) return 'No ask is in flight, so there is nowhere to park this question.';
        if (state.escalationsUsed >= MAX_ESCALATIONS_PER_ASK) return ESCALATION_BUDGET_EXHAUSTED;
        state.escalationsUsed += 1;
        try {
          return await this.onQuestion(state, args.question, state.controller.signal, args.context);
        } catch (error) {
          // ask 已结束 / 被取消后宿主撤回了问题：没有听众了，回一条普通结果而不是把迟到拒绝
          // 抛成未处理异常（真实执行器会捕获它，直接调 handler 的宿主不会）。
          if (state.finishedAnnounced || state.cancelled || state.settled) {
            return 'The ask that parked this question is no longer waiting; proceed on your best judgement.';
          }
          throw error;
        }
      },
    });
  }

  private registerGuard(actor: ActorState, scope: Dsh) {
    scope.tools.guard((exec: Dsh) => {
      const state = actor.current;
      if (state === undefined) return 'No workflow task is in flight.';
      if (state.accepted || state.staged || state.committed) return 'The current workflow task has submitted its result.';
      if (/web_?search/i.test(exec.name) && state.searchCount >= (actor.persona.budget?.webSearch ?? 128)) return 'This workflow task has exhausted its WebSearch budget.';
    });
  }

  private registerObservers(actor: ActorState, scope: Dsh) {
    scope.on('tools/result', (exec: Dsh, result: Dsh) => {
      const state = actor.current;
      if (state === undefined) return;
      if (state.staged && state.staged.token === exec.token) {
        const value = state.staged.value; state.staged = undefined;
        if (!result.isError) state.committed = { value };
      }
      if (/web_?search/i.test(exec.name)) state.searchCount += 1;
    });
    scope.on('tools/pre-execute', (exec: Dsh, next: () => unknown) => {
      const state = actor.current;
      if (state !== undefined) {
        state.toolCalls += 1;
        if (isWorldTouchingCall(exec)) state.worldToolCalls += 1;
        if (isWorkspaceMutatingCall(exec)) this.sink.askMutating(state.instance);
        const lastTool = summarizeToolCall(exec);
        this.sink.askProgress(state.instance, {
          turn: state.turns || 1,
          toolCalls: state.toolCalls,
          ...(lastTool === undefined ? {} : { lastTool }),
        });
      }
      return next();
    });
    scope.on('session/event', (_session: Dsh, event: Dsh) => {
      const state = actor.current;
      if (state === undefined) return;
      // 取消中的 ask 仍需接收 turn/end 以解开 state.ended，供 quiesceCancelledAsk 落盘 messageBoundary。
      if (event.type === 'turn/end' && event.data.turn === state.turn) {
        state.terminal = event.data.reason;
        state.ended.resolve(state.terminal);
        return;
      }
      if (state.cancelled) return;
      if (event.type === 'turn/start') {
        state.turn = event.data.turn;
        state.turns += 1;
        // 真正开始执行：上一段等待到此为止，下一次等待重新上报。
        state.reportedWait = undefined;
        this.sink.askExecuting(state.instance);
        return;
      }
      if (event.type === 'step/start' && event.data.turn === state.turn) {
        state.requests += 1;
        return;
      }
      if (event.type === 'assistant/message' && event.data.turn === state.turn) {
        const content = event.data.message?.content ?? [];
        const text = content.filter((part: Dsh) => part.type === 'text').map((part: Dsh) => part.text).join('\n');
        if (text) state.lastText = text;
        const usage = event.data.usage;
        if (usage) state.totalTokens += usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
        return;
      }
    });
  }

  private async finishAsk(state: AskState, terminal: Dsh) {
    if (terminal?.kind !== 'completed') throw turnFailure(terminal);
    this.noteStallSuccess();
    this.sink.askStats(state.instance, {
      tokens: state.totalTokens,
      toolCalls: state.toolCalls,
      turns: state.turns || 1,
      worldToolCalls: state.worldToolCalls,
    });
    if (state.committed) this.sink.askSubmitAttempted(state.instance, state.committed.value);
    if (!state.cancelled && !state.accepted) {
      // untyped ask 由引擎据 finalText 直接结算；先置 settled，避免结算同步触发 dispose 时被当成在飞 ask。
      if (!state.message.typed) state.settled = true;
      this.sink.askTurnEnded(state.instance, state.lastText);
    }
    // The engine settles the node in the sink calls above and `putNode` replaces the whole
    // record, so the transcript boundary must be written **after** settlement or it is
    // wiped (AmendWorkflow then rejects completed asks with `missing_boundaries`).
    await this.ctx.sessionPersistence.flush();
    const observation = await this.ctx.sessionQuery.observeSession(state.actor.id, { signal: state.controller.signal, projectionMode: 'none' });
    try {
      const node = this.journal.getNode(this.runId, state.instance.siteId, state.instance.ordinal);
      if (node) this.journal.putNode({ ...node, messageBoundary: observation.events.length });
    } finally { observation[Symbol.dispose](); }
    if (state.accepted) state.settled = true;
    this.announceFinished(state);
  }

  respondToSubmit(instance: InstanceRef, verdict: SubmitVerdict) {
    const state = this.asks.get(refToString(instance));
    if (!state) return;
    state.actor.current = state;
    state.lastSubmitVerdict = verdict;
    if (verdict.kind === 'accept') state.accepted = true;
    else if (verdict.kind === 'nudge') {
      state.message = { ...state.message, instructions: 'Submit the typed result of the previous task with submit_result. Do not repeat the work.' };
      // nudge 仍在同一个 ask 里：只清这一轮的工作态；token / 工具计数 / 搜索预算都不归零。
      state.turn = undefined;
      state.terminal = undefined;
      state.lastText = '';
      state.staged = undefined;
      state.committed = undefined;
      state.ended = Promise.withResolvers<Dsh>();
      this.queue(state);
    }
  }
  private isActorAgentAlive(actor: ActorState): boolean {
    const agent = actor.agent;
    if (!agent) return false;
    if (agent.disposed === true) return false;
    const fiber = agent.ctx?.fiber;
    if (fiber !== undefined && fiber !== null && typeof fiber.state === 'number' && fiber.state === 0) return false;
    if (actor.registeredInAgents && typeof this.ctx?.agents?.get === 'function') {
      try {
        if (this.ctx.agents.get(actor.id) !== agent) return false;
      } catch { /* ignore */ }
    }
    return true;
  }
  private clearActorAgent(actor: ActorState): void {
    actor.agent = undefined;
    actor.installed = false;
    actor.registeredInAgents = false;
    actor.submitDispose = undefined;
    actor.submitKey = undefined;
    actor.activation = undefined;
  }
  private async drainActorChild(childId: string): Promise<void> {
    if (typeof this.ctx.subagents?.drainChildren !== 'function') return;
    await this.ctx.subagents.drainChildren(this.parent, [childId]);
    const actor = this.actors.get(childId);
    if (actor && !this.isActorAgentAlive(actor)) {
      this.clearActorAgent(actor);
    }
  }
  private async quiesceCancelledAsk(state: AskState): Promise<void> {
    if (state.settled || state.accepted || state.turns === 0) return;
    const agent = state.agent ?? state.actor.agent;
    const deadline = Date.now() + this.quiesceMs;
    if (state.turn !== undefined && state.terminal === undefined) {
      const settled = await settleWithin(state.ended.promise, Math.max(0, deadline - Date.now()));
      if (!settled) return;
    }
    if (typeof agent?.whenIdle === 'function') {
      const idle = await settleWithin(agent.whenIdle(), Math.max(0, deadline - Date.now()));
      if (!idle) return;
    }
    if (typeof this.ctx.sessionPersistence?.flush === 'function') {
      const flushed = await settleWithin(this.ctx.sessionPersistence.flush(), Math.max(0, deadline - Date.now()));
      if (!flushed) return;
    }
    if (typeof this.ctx.sessionQuery?.observeSession !== 'function') return;
    const observation = await this.ctx.sessionQuery.observeSession(state.actor.id, { projectionMode: 'none' });
    try {
      const events = observation?.events;
      if (!Array.isArray(events) || events.length === 0 || events.at(-1)?.type !== 'turn/end') return;
      const node = this.journal.getNode(this.runId, state.instance.siteId, state.instance.ordinal);
      if (node && node.status === 'running' && node.messageBoundary === undefined) {
        this.journal.putNode({ ...node, messageBoundary: events.length });
      }
    } finally {
      observation?.[Symbol.dispose]?.();
    }
  }
  cancelAsk(instance: InstanceRef) {
    const state = this.asks.get(refToString(instance));
    if (!state || state.cancelled) return;
    state.cancelled = true; state.controller.abort();
    try { (state.agent ?? state.actor.agent)?.cancel({ kind: 'parent' }); }
    catch (error) { this.ctx.logger?.warn?.(`Workflow actor cancellation failed: ${describeCause(error)}`); }
    this.announceFinished(state);
    const cleanup = this.quiesceCancelledAsk(state)
      .catch(() => undefined)
      .finally(() => this.drainActorChild(state.actor.id).catch(() => undefined));
    this.track(cleanup);
  }
  executeWorldRead(op: any, args: unknown[]) { return this.world.read(op, args); }
  executeArtifactPublish(request: any) { return this.world.publish(request); }
  emit(event: any) {
    if (event?.type === 'node-settled' && event.instance !== undefined) {
      this.seatGate?.askSettled(event.instance);
    }
    this.onEvent(event);
  }

  /** 同步、幂等；释放任务全部入 work，由 drained() 等待。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelStallTimer();
    this.removeCreatedListener();
    try { this.removeSessionEventListener?.(); } catch { /* ignore */ }
    try { this.unsubscribeConcurrency?.(); } catch { /* ignore */ }
    this.unsubscribeConcurrency = undefined;
    for (const state of [...this.asks.values()]) {
      if (!state.cancelled && !state.accepted && !state.settled) this.cancelAsk(state.instance);
    }
    for (const actor of this.actors.values()) {
      this.backend.seeds.delete(actor.id);
      this.releaseActor(actor);
    }
    this.asks.clear();
    this.actors.clear();
  }

  private releaseActor(actor: ActorState) {
    if (actor.released) return;
    actor.released = true;
    try { actor.submitDispose?.(); }
    catch { /* child context teardown handles cleanup */ }
    actor.submitDispose = undefined;
    const activation = actor.activation;
    if (activation === undefined) {
      // 冷恢复的常驻子会话没有 activation 句柄：用同一释放面撤下它，避免占用容量席位。
      const cleanup = this.drainActorChild(actor.id).catch((error: unknown) => {
        this.ctx.logger?.warn?.(`Workflow actor release failed: ${describeCause(error)}`);
      });
      this.track(cleanup);
      return;
    }
    let released: unknown;
    try {
      if (typeof activation.dispose === 'function') released = activation.dispose();
      else if (typeof this.ctx.subagents?.dispose === 'function') released = this.ctx.subagents.dispose(activation);
    } catch (error) {
      this.ctx.logger?.warn?.(`Workflow actor release failed: ${describeCause(error)}`);
      return;
    }
    if (released !== undefined && released !== null && typeof (released as Promise<unknown>).then === 'function') {
      this.track((released as Promise<unknown>).catch(error => {
        this.ctx.logger?.warn?.(`Workflow actor release failed: ${describeCause(error)}`);
      }));
    }
  }

  async drained() {
    while (this.work.size > 0) await Promise.allSettled([...this.work]);
  }
}

function describeCause(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 两条等待信息是否逐字段相同（官方 sameWait 的等价物）。 */
function sameWait(left: AskWaitInfo, right: AskWaitInfo): boolean {
  return left.cause === right.cause
    && left.reason === right.reason
    && left.attempt === right.attempt
    && left.delayMs === right.delayMs
    && left.retryAfterMs === right.retryAfterMs;
}

/** 等一个宿主 promise 落地，但取消时立刻醒来（DSH 的 turn 收尾不保证与 cancel 同步）。 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Workflow actor cancelled'));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error('Workflow actor cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    work.then(
      value => { signal.removeEventListener('abort', abort); resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); },
    );
  });
}

/** 一次工具调用是否碰过外部世界：协议工具按名字先排除，其余优先读执行器给的能力标记。 */
function isWorldTouchingCall(exec: Dsh): boolean {
  const name = String(exec?.name ?? '');
  if (PROTOCOL_TOOL_NAMES.has(name)) return false;
  const scope = exec?.sideEffectScope;
  if (scope === 'session' || scope === 'userInteraction') return false;
  if (scope !== undefined) return true;
  return WORLD_TOOL_NAMES.has(name);
}

/** 一次工具调用是否即将改写工作区（引擎据此关闭导入缓存）。 */
function isWorkspaceMutatingCall(exec: Dsh): boolean {
  if (exec?.readOnly === true) return false;
  const scope = exec?.sideEffectScope;
  if (scope !== undefined) return WORKSPACE_MUTATING_SCOPES.has(scope);
  return !READ_ONLY_TOOL_NAMES.has(String(exec?.name ?? ''));
}

/**
 * 与引擎 scheduler-submit.ts 对齐的提交载荷归一化：原值合法直接通过；
 * 仅当原值不合法且为字符串时做单次 JSON.parse 再校验（不递归、不二次解析）。
 */
export function normalizeSubmitValue(
  schema: unknown,
  payload: unknown,
): { value: unknown; violations: Violation[] } {
  const direct = validate(schema as any, payload);
  if (direct.length === 0) return { value: payload, violations: [] };
  if (typeof payload === 'string') {
    try {
      const parsed = JSON.parse(payload);
      const after = validate(schema as any, parsed);
      if (after.length === 0) return { value: parsed, violations: [] };
      return { value: parsed, violations: after };
    } catch {
      // 非 JSON 字符串，回落到原值违规。
    }
  }
  return { value: payload, violations: direct };
}

const TOOL_TARGET_KEYS: readonly { key: string; keep: 'head' | 'tail' }[] = [
  { key: 'file_path', keep: 'tail' },
  { key: 'notebook_path', keep: 'tail' },
  { key: 'path', keep: 'tail' },
  { key: 'command', keep: 'head' },
  { key: 'pattern', keep: 'head' },
  { key: 'url', keep: 'head' },
  { key: 'query', keep: 'head' },
];

/** 从工具调用入参提取给人看的有界目标线索（对齐 ZCode workflow-driver-tool-target.ts）。 */
export function deriveToolTarget(input: unknown): string | undefined {
  let candidate = input;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (!trimmed.startsWith('{')) return undefined;
    try { candidate = JSON.parse(trimmed); } catch { return undefined; }
  }
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return undefined;
  const record = candidate as Record<string, unknown>;
  for (const { key, keep } of TOOL_TARGET_KEYS) {
    const value = record[key];
    if (typeof value !== 'string') continue;
    const flattened = value.split('\n', 1)[0]!.replace(/\s+/g, ' ').trim();
    if (flattened.length === 0) continue;
    if (flattened.length <= LAST_TOOL_TARGET_MAX_CHARS) return flattened;
    if (keep === 'head') return flattened.slice(0, LAST_TOOL_TARGET_MAX_CHARS);
    return `…${flattened.slice(flattened.length - (LAST_TOOL_TARGET_MAX_CHARS - 1))}`;
  }
  return undefined;
}

function summarizeToolCall(exec: Dsh): AskLastTool | undefined {
  const name = typeof exec?.name === 'string' ? exec.name.trim() : '';
  if (name.length === 0) return undefined;
  const target = deriveToolTarget(exec?.arguments ?? exec?.input ?? exec?.args);
  return {
    name: name.slice(0, LAST_TOOL_NAME_MAX_CHARS),
    ...(target === undefined ? {} : { target }),
  };
}

function throttleReasonOf(
  inspection: Extract<ModelFailureInspection, { decision: 'retry' }>,
  error: unknown,
): ConcurrencyThrottleReason | undefined {
  const reason = inspection.reason.toLowerCase();
  if (reason === 'offpeak_queued') return 'offpeak_queued';
  if (reason === 'overloaded' || reason === 'provider_overloaded') return 'provider_overloaded';
  if (reason === 'rate_limit' || reason === 'rate_limited') return 'rate_limited';
  const record = error as { status?: unknown; failure?: { status?: unknown } } | null | undefined;
  const status = typeof record?.status === 'number' ? record.status : record?.failure?.status;
  if (status === 429) return 'rate_limited';
  return undefined;
}

async function settleWithin(work: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  if (timeoutMs <= 0) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>(resolve => {
    timer = setTimeout(() => resolve(false), timeoutMs);
    (timer as { unref?: () => void }).unref?.();
  });
  const done = work.then(() => true as const, () => true as const);
  try {
    return await Promise.race([done, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
