import type { RunRecord } from '@zcode/dynamic-workflow';
import type { SavedWorkflows, SavedWorkflowShadowing } from './saved.js';
import type {
  SubagentPermissionMode,
  WorkflowApprovalMode,
  WorkflowPluginSettings,
  WorkflowPluginSettingsPatch,
  WorkflowTriggerMode,
} from './settings.js';

export type {
  SubagentPermissionMode,
  WorkflowApprovalMode,
  WorkflowPluginSettings,
  WorkflowPluginSettingsPatch,
  WorkflowTriggerMode,
};

/**
 * Host 侧的 Workflow 服务契约。
 *
 * 这一份是 wave 0 的**唯一事实源**：工具层、RPC 层、actor 驱动与客户端都按这里的形状
 * 编译。服务实现（service.ts）与投影（snapshot.ts）都实现/满足这个接口；跨区方法签名
 * 不再靠文字约定。
 */

/** 一条编译/分析诊断。与官方 `CreateWorkflowDiagnostic` 逐字段同形。 */
export interface Diagnostic { code: number; line: number; column: number; message: string }

export type RunStatusName = 'pending' | 'running' | 'completed' | 'errored' | 'stopped';
export type RunStopReasonName = 'user' | 'model' | 'provider' | 'interrupted' | 'superseded';
export type SavedScopeName = 'project' | 'global';
export type ServiceOrigin = 'tool' | 'ui';

export interface ServiceCallOptions {
  toolCallId?: string;
  toolName?: string;
  origin?: ServiceOrigin;
}

// ——————————————————————————————— 输入 ———————————————————————————————

export interface CreateWorkflowSavedSource {
  name: string;
  args?: Record<string, unknown>;
  scope?: SavedScopeName;
}

export interface CreateWorkflowInput {
  name?: string;
  script?: string;
  saved?: CreateWorkflowSavedSource;
  path?: string;
  args?: Record<string, unknown>;
  /** 运行时 clamp 到至少 1（没有上限）；缺席即默认并发。 */
  max_concurrency?: number;
  subagent_model?: string;
  subagent_permission?: SubagentPermissionMode;
}

export interface AmendWorkflowInput {
  run_id: string;
  script?: string;
  path?: string;
  name?: string;
  /** 三态：省略=沿用、`null`=回到默认、数字=设定。 */
  max_concurrency?: number | null;
  /** 三态：省略=沿用、`null`=会话模型、字符串=设定。 */
  subagent_model?: string | null;
  subagent_permission?: SubagentPermissionMode | null;
}

export interface ConfigureRunInput {
  sessionId?: string;
  runId: string;
  subagentModel?: string | null;
  maxConcurrency?: number | null;
  subagentPermission?: SubagentPermissionMode | null;
}

export interface ConfigureActorInput {
  sessionId?: string;
  runId: string;
  actorId: string;
  model?: string | null;
  subagentPermission?: SubagentPermissionMode | null;
}

export interface FillWorkflowHoleInput {
  /** run 的 id（来自留白通知或 GetWorkflowRun）。 */
  runId: string;
  /** 站点的 id（`hole#21b40fca`），不是留白的字面名。 */
  holeId: string;
  /** 只写函数体的语句。与 `path` 恰好一个。 */
  script?: string;
  /** 一份装着函数体的文件；内联提交被拒后的回程。与 `script` 恰好一个。 */
  path?: string;
}

export interface EvalWorkflowSnippetInput {
  code?: string;
  /** 整个文件就是代码（不剥元数据块）。 */
  path?: string;
  /** 墙钟毫秒：1000..600000，默认 60000。 */
  timeoutMs?: number;
}

export interface SaveWorkflowInput {
  name: string;
  description: string;
  whenToUse?: string;
  args?: Record<string, unknown>;
  script?: string;
  script_path?: string;
  scope: SavedScopeName;
  run_id?: string;
}

export interface ListWorkflowRunsInput {
  /** 运行时 clamp 到 1..50；默认 20。 */
  limit?: number;
  statuses?: RunStatusName[];
  /** `tool` = 模型面投影（剥掉 UI-only 字段）；`ui` = 侧栏行（含 cursor/approvals）。默认 ui。 */
  projection?: 'tool' | 'ui';
}

// ——————————————————————————————— 输出 ———————————————————————————————

export interface WorkflowFillOutput {
  siteId: string;
  name: string;
  /** run 的草稿（不是 fill 文件）。 */
  draftPath?: string;
  /** 留白调用在草稿里的行号。 */
  line?: number;
}

export interface CreateWorkflowOutput {
  ok: boolean;
  diagnostics: Diagnostic[];
  /** 面向模型的文本；诊断行随后。 */
  response: string;
  causalityGraph?: unknown;
  /** 只在真启动了一个后台 run 时出现。 */
  status?: 'backgrounded';
  /** ≡ runId。 */
  backgroundTaskId?: string;
  /** Amend 只改并发、就地生效时在场；没有新 run。 */
  retuned?: { runId: string; maxConcurrency: number; previous: number; defaultConcurrency: number };
  /** FillWorkflowHole 补的是哪处留白。 */
  fill?: WorkflowFillOutput;
}

export interface SaveWorkflowOutput {
  ok: boolean;
  diagnostics: Diagnostic[];
  response: string;
  name: string;
  scope: SavedScopeName;
  /** 文件落点；未写成时是**本该**写到的位置。 */
  path: string;
  overwritten?: boolean;
}

export interface EvalWorkflowSnippetOutput {
  ok: boolean;
  diagnostics: Diagnostic[];
  /** `log()` 事件按到达序，至多 100 条、每条 2048 字符。 */
  logs: string[];
  response: string;
  durationMs: number;
}

export interface WorkflowRunSummaryRow {
  runId: string;
  label: string;
  labelSource: 'name' | 'script';
  status: RunStatusName;
  stopReason?: RunStopReasonName;
  resumedFrom?: string;
  supersededBy?: string;
  ownedByThisSession: boolean;
  possiblyInterrupted?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ListWorkflowRunsRun extends WorkflowRunSummaryRow {
  spentTokens: number;
}

export interface ListWorkflowRunsOutput {
  runs: ListWorkflowRunsRun[];
  truncated?: boolean;
}

export interface UiRunProgress {
  nodesObserved: number;
  nodesSettled: number;
  nodesRunning: number;
  nodesFailed: number;
}

/** 侧栏列表行：工具行之外再带 progress / 演员摘要 / 计数 / 最近事件。 */
export interface UiListWorkflowRunsRun extends ListWorkflowRunsRun {
  ownerSessionId?: string;
  scriptHash?: string;
  progress: UiRunProgress;
  actorsSummary: { name: string; state: string }[];
  pendingQuestionCount: number;
  holeCount: number;
  lastEvent?: { type: string; at: number };
}

/** 审批载荷里的一处留白。`open` = 启动前还没到达；`waiting` = 正停着；`filled` = 已补。 */
export interface ApprovalHoleView {
  siteId: string;
  name: string;
  type: string;
  state: 'waiting' | 'open' | 'filled';
  since?: number;
  prompt?: string;
}

/** UI RPC `list` 的每一条审批卡数据。 */
export interface ApprovalView {
  id: string;
  createdAt: number;
  operation: string;
  name: string;
  script: string;
  graph?: unknown;
  run?: { runId: string; status?: RunStatusName; stopReason?: RunStopReasonName };
  holes: ApprovalHoleView[];
  maxConcurrency: number;
  defaultConcurrency: number;
  subagentModel?: string;
  modelBindings?: Record<string, string>;
  /** Save 确认窗：这次要写的文件（未写成时是**本该**写到的位置）。 */
  path?: string;
  /** Save 确认窗：目标已存在，这次批准的是一次覆盖。 */
  overwrite?: boolean;
  /** Save 确认窗：另一档已有同名定义（遮蔽事实）；缺席 = 无同名。 */
  shadowing?: SavedWorkflowShadowing;
  /**
   * 确认窗可调的两项设置：create/amend 是 `{subagent_model:true, concurrency_ceiling:默认并发}`，
   * save/fill/eval 是 `{subagent_model:false}`（不是布尔 false——它是对象，带一个必填的布尔）。
   * `approve` 的 adjustment 只对 `operation==='create'|'amend'` 应用。
   */
  adjustable_settings: { subagent_model: boolean; concurrency_ceiling?: number };
  /** `session` = 本会话内始终允许；`false` = 每次都问（Save）。 */
  allowAlways: 'session' | false;
  /**
   * `true` = 这次审批由 dsh 自己的审批卡裁决（Desktop 的 ui-approval 在 waterfall 前面消费了
   * `approval/request`）。插件仍把富载荷投影到 WorkflowCenter 与聊天的
   * `conversation.approval.detail`，但只提供调整，不提供允许/拒绝按钮。
   */
  native?: boolean;
}

/**
 * dsh `ctx.approval.request` 接受的四个结果。插件向 dsh **只**回这四个；会话级授权由插件按
 * `${owner}:${operation}` 另记，绝不把 `allowed-session` 交回 dsh。
 */
export type HostApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable';

/**
 * Host 的审批端口（来自 dsh 的 `ctx.approval`）。
 *
 * dsh 的 request 只有四个结果；`allowed-session` 是宿主侧的可选扩展：当 approval/request
 * 监听器把 `decision='session'` 写进 sessionAllowed 时，它可以回报这一个值，服务据此记住
 * 会话级授权。只把它当允许，其余一律不算。
 */
export type ApprovalOutcome = HostApprovalOutcome | 'allowed-session';
export interface ApprovalPortRequest {
  agent: unknown;
  toolName: string;
  callId?: string;
  reason?: string;
  signal: AbortSignal;
}
export interface ApprovalPort {
  /** 服务可用且本会话有 answerer。false 时服务走 UI RPC 的 approvals Map。 */
  available(): boolean;
  request(request: ApprovalPortRequest): Promise<ApprovalOutcome>;
}

/**
 * dsh `ctx.approval.request` → WorkflowCenter 面板的桥。`WorkflowService` 实现这两个方法；
 * `dispatch.ts` 的 `WorkflowHostService` 继承本接口（工具层不再把它们当可选成员）。
 *
 * `index.ts` 的 `approval/request` 监听只在 `WORKFLOW_TOOL_NAMES` 且 `hasPanelSubscribers()` 为真时
 * 调用 `presentApprovalRequest`，并把返回的 `HostApprovalOutcome` 原样交回 dsh；`allowed-session`
 * 绝不从这里出去（session 授权由服务按 `${owner}:${operation}` 另记）。
 */
export interface WorkflowApprovalBridge {
  /** 至少一个 WorkflowCenter 面板订阅着；false 时监听器把请求交回 dsh 自己的 answerer（headless fail closed）。 */
  hasPanelSubscribers(): boolean;
  /**
   * 按 `request.toolName`/`request.callId`（键 `${toolName}:${callId}`；无 callId 时按
   * `${owner}:${toolName}` FIFO）取回 `authorize` 登记的 hostPending，登记为 `PendingApproval`
   * 并等待 `approve` RPC 的裁决；找不到登记时立即回 `'unavailable'`。
   */
  presentApprovalRequest(request: ApprovalPortRequest): Promise<HostApprovalOutcome>;
}

export interface GetWorkflowRunUsage {
  spentTokens: number;
  nodesObserved: number;
  nodesRunning: number;
  nodesCompleted: number;
  nodesFailed: number;
}

export interface GetWorkflowRunActor { siteId: string; ordinal: number; name?: string }
export interface GetWorkflowRunLogEntry { sequence: number; message: string; at?: number }
export interface GetWorkflowRunPendingQuestion {
  qid: string;
  actor: string;
  actorName?: string;
  question: string;
  context?: string;
  askedAt: number;
}
export interface GetWorkflowRunHole {
  siteId: string;
  ordinal: number;
  name: string;
  type: string;
  state: 'waiting' | 'filled';
  since?: number;
  filledAt?: number;
  filledBy?: string;
}
export interface GetWorkflowRunPhase {
  name: string;
  state: 'done' | 'current' | 'ahead' | 'unfinished';
  rounds: number;
  nodesSettled: number;
  nodesRunning: number;
  enteredAt?: number;
  exitedAt?: number;
}
export interface GetWorkflowRunSubagentLastTool { name: string; target?: string; at?: number }
export interface GetWorkflowRunSubagentAsk {
  siteId: string;
  ordinal: number;
  actorSeq?: number;
  instructionsHead?: string;
  startedAt?: number;
  turn?: number;
  toolCalls?: number;
  lastTool?: GetWorkflowRunSubagentLastTool;
}
export interface GetWorkflowRunSubagentWait {
  cause: 'slot' | 'backoff';
  reason?: string;
  retryAfterMs?: number;
  since?: number;
}
export interface GetWorkflowRunSubagent {
  siteId: string;
  ordinal: number;
  name?: string;
  state: 'idle' | 'executing' | 'waiting' | 'parked' | 'done' | 'failed' | 'unfinished';
  phaseName?: string;
  currentAsk?: GetWorkflowRunSubagentAsk;
  wait?: GetWorkflowRunSubagentWait;
  parkedOn?: string;
  stepsSettled: number;
  stepsFailed: number;
  tokens: number;
  lastProgressAt?: number;
}
export interface GetWorkflowRunConcurrencyHealth {
  effective: number;
  cap: number;
  reason?: string;
  since?: number;
}
export interface GetWorkflowRunHealth {
  lastProgressAt?: number;
  stalledSince?: number;
  concurrency?: GetWorkflowRunConcurrencyHealth;
  consecutiveFailures: number;
  cachedSteps: number;
  leftoverRunning?: number;
  pendingQuestionsKnown: boolean;
}
export interface ProviderStopView {
  kind: 'auth' | 'not_configured' | 'model_unavailable' | 'invalid_request' | 'quota' | 'other' | string;
  reason: string;
  providerId?: string;
  providerLabel?: string;
  modelId?: string;
  providerCode?: string;
  subagent?: string;
  subagentName?: string;
  phase?: string;
  rawMessage?: string;
  resetAt?: number;
}
export interface GetWorkflowRunError {
  code: string;
  message: string;
  providerStop?: ProviderStopView;
}
export interface GetWorkflowRunArtifact {
  id: string;
  kind: 'file' | 'markdown' | 'chart' | 'table' | 'metrics' | 'board';
  title?: string;
  version: number;
  contentType?: string;
  bytes?: number;
  sourcePath?: string;
  itemCount: number;
  primary?: true;
}

export interface GetWorkflowRunOutput extends WorkflowRunSummaryRow {
  summary: string;
  generatedAt: number;
  usage: GetWorkflowRunUsage;
  maxConcurrency?: number;
  subagentModel?: string;
  modelBindings?: Record<string, string>;
  scriptPath?: string;
  actors: GetWorkflowRunActor[];
  logTail: GetWorkflowRunLogEntry[];
  phases?: GetWorkflowRunPhase[];
  subagents: GetWorkflowRunSubagent[];
  subagentsTruncated?: true;
  health: GetWorkflowRunHealth;
  result?: string;
  error?: GetWorkflowRunError;
  /** 只含此刻真有 promise 停驻的问题；零条时整字段缺席。 */
  pendingQuestions?: GetWorkflowRunPendingQuestion[];
  holes?: GetWorkflowRunHole[];
  artifacts?: GetWorkflowRunArtifact[];
}

/** UI snapshot 的节点：journal 行 + 事件相位投影。 */
export interface UiRunNode {
  phase: 'queued' | 'dispatched' | 'executing' | 'waiting' | 'repairing' | 'nudged' | 'settled';
  outcome?: 'ok' | 'failed' | 'cancelled';
  siteId: string;
  ordinal: number;
  kind: string;
  name?: string;
  phaseName?: string;
  status: 'running' | 'completed' | 'failed';
  stats?: unknown;
  result?: unknown;
  failure?: unknown;
  messageBoundary?: number;
  actorSiteId?: string;
  actorOrdinal?: number;
  actorSeq?: number;
}

export interface UiActor extends GetWorkflowRunActor {
  sessionId?: string;
  resolvedModel?: string;
  sandboxMode?: SubagentPermissionMode;
  effectiveSandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
}

export interface UiQuestion {
  qid: string;
  actor: string;
  actorName?: string;
  question: string;
  context?: string;
  askedAt: number;
  actorSiteId: string;
  actorOrdinal: number;
  /** 此刻真有 promise 停驻；false 的只能读，不能答。 */
  live: boolean;
}

/**
 * UI-only 的留白视图：官方 `GetWorkflowRunHole` 的 strict 字段 + 侧栏/确认窗要显示的草稿事实。
 *
 * `prompt` 取 `hole-reached` 事件的 `event.prompt`；`line` 是草稿里的真实行号（编译站点表的
 * `site.loc.line` 加 metadata 的 `scriptLineOffset`）；`draftPath` 是 run metadata 的 `scriptPath`。
 * `toolSnapshot` 仍返回 `GetWorkflowRunHole`，不把这些字段泄漏进模型面。
 */
export interface UiHole extends GetWorkflowRunHole {
  prompt?: string;
  draftPath?: string;
  line?: number;
}

/**
 * UI RPC `get`。官方字段之外带 journal 的原始面：actor 身份、节点相位、事件、问题、
 * 图与脚本哈希——侧栏时间线/转录/看板都只从这里取数。
 *
 * `holes` 被 `Omit` 掉换成 UI-only 的 `UiHole`（带 prompt/draftPath/line）；其余字段与工具面
 * `GetWorkflowRunOutput` 逐字同形。
 */
export type UiSnapshot = Omit<GetWorkflowRunOutput, 'actors' | 'holes'> & {
  actors: UiActor[];
  nodes: UiRunNode[];
  events: { sequence: number; event: unknown; timeCreated?: number }[];
  questions: UiQuestion[];
  holes?: UiHole[];
  meta: {
    graph?: unknown;
    createdAt: number;
    source?: string;
    subagentPermission?: SubagentPermissionMode;
    effectiveSandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  };
  scriptHash?: string;
  /** 当前有效脚本（含已补全的函数体）；侧栏的 Source 视图读它。 */
  scriptText?: string;
};

export interface UiListWorkflowRunsOutput {
  /** wait 轮询的初始游标。 */
  cursor: number;
  runs: UiListWorkflowRunsRun[];
  approvals: ApprovalView[];
  truncated?: boolean;
  settings?: WorkflowPluginSettings;
}

export interface ResumeWorkflowRunOutput {
  ok: true;
  runId: string;
  response: string;
  status: 'backgrounded';
  backgroundTaskId: string;
}

export interface ResolveWorkflowQuestionOutput {
  ok: true;
  qid: string;
  response: string;
}

export interface ReportItemsOutput { items: unknown[]; truncated?: true }

/**
 * 每工具输出的字节预算（本插件自定，与官方 resultBudget 的 24k / 400k 同量级）。
 * 工具层按它截断并标 `truncated`；不声称与官方逐字一致。
 */
export const WORKFLOW_TOOL_OUTPUT_BUDGET = { default: 24_000, get: 400_000 } as const;

/**
 * 服务面。`saved` / `journal` 暴露给 RPC 的保存列表与测试；其余按动作分方法。
 * `parent` 是 dsh 的 Agent（会话身份 + 工作目录）。
 *
 * 审批桥（`hasPanelSubscribers` / `presentApprovalRequest`）单独由 `WorkflowApprovalBridge`
 * 冻结：`dispatch.ts` 的 `WorkflowHostService` 继承它，`WorkflowService` 实现它。
 */
export interface WorkflowServiceApi {
  readonly saved: SavedWorkflows;
  setApprovalPort(port?: ApprovalPort): void;
  create(parent: unknown, input: CreateWorkflowInput, signal: AbortSignal, opts?: ServiceCallOptions): Promise<CreateWorkflowOutput>;
  amend(parent: unknown, input: AmendWorkflowInput, signal: AbortSignal, opts?: ServiceCallOptions): Promise<CreateWorkflowOutput>;
  fill(parent: unknown, input: FillWorkflowHoleInput, signal: AbortSignal, opts?: ServiceCallOptions): Promise<CreateWorkflowOutput>;
  snippet(parent: unknown, input: EvalWorkflowSnippetInput, signal: AbortSignal, opts?: ServiceCallOptions): Promise<EvalWorkflowSnippetOutput>;
  save(parent: unknown, input: SaveWorkflowInput, signal: AbortSignal, opts?: ServiceCallOptions): Promise<SaveWorkflowOutput>;
  list(parent: unknown, input?: ListWorkflowRunsInput): Promise<ListWorkflowRunsOutput | UiListWorkflowRunsOutput>;
  toolSnapshot(parent: unknown, runId: string): Promise<GetWorkflowRunOutput>;
  uiSnapshot(parent: unknown, runId: string): Promise<UiSnapshot>;
  resume(parent: unknown, runId: string, signal: AbortSignal, opts?: ServiceCallOptions): Promise<ResumeWorkflowRunOutput>;
  answer(parent: unknown, qid: string, answer: string): Promise<ResolveWorkflowQuestionOutput>;
  reportItems(parent: unknown, runId: string, artifactId: string): Promise<ReportItemsOutput>;
  /**
   * 聊天审批卡的 `conversation.approval.detail` 子槽按 `callId` 取回插件的富载荷。
   * 无论 dsh 的 ui-approval 是否先消费了 waterfall，`authorize` 都会在请求端口前登记这份
   * 预览；取不到时返回 `undefined`（不是工作流工具，或审批已结束）。
   */
  approvalPreview(owner: string, callId: string): ApprovalView | undefined;
  subscribePanel(peerId: string): string;
  unsubscribePanel(id: string): void;
  runForProject(parent: unknown, runId: string): RunRecord;
  stop(owner: string, runId: string, reason?: RunStopReasonName | { superseded: string }): Promise<{ stopped: boolean }>;
  wait(cursor: number, signal: AbortSignal): Promise<number>;
  models(): Promise<{ id: string; name: string; models: unknown[] }[]>;
  artifact(owner: string, runId: string, id: string, version: number): Promise<unknown>;
  transcript(owner: string, runId: string, actorId: string): Promise<unknown>;
  settings(): Promise<WorkflowPluginSettings>;
  updateSettings(patch: WorkflowPluginSettingsPatch): Promise<WorkflowPluginSettings>;
  configureRun(parent: unknown, input: ConfigureRunInput): Promise<UiSnapshot>;
  configureActor(parent: unknown, input: ConfigureActorInput): Promise<UiSnapshot>;
}

// —— 编译期回归 ——
// 下面这些别名在 `npx tsc --noEmit` 时求值：谁把冻结的形状改宽/改窄，构建直接失败。
// （它们不是运行时值；`noUnusedLocals` 未开启，私有别名不会报未使用。）

type TypeEquals<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type AssertTrue<T extends true> = T;

/** dsh 只接受这四个结果；`allowed-session` 是插件侧扩展，不能出现在 host 返回值里。 */
type HostApprovalOutcomeStaysFour = AssertTrue<
  TypeEquals<HostApprovalOutcome, 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>
>;

/** dsh request 只有这五个键：payload 走插件内的 hostPending，不塞进 request。 */
type ApprovalPortRequestStaysNarrow = AssertTrue<
  TypeEquals<keyof ApprovalPortRequest, 'agent' | 'toolName' | 'callId' | 'reason' | 'signal'>
>;

/** 工具面的洞是官方 strict 字段；UI-only 的 prompt/draftPath/line 不在这里。 */
type GetWorkflowRunHoleStaysStrict = AssertTrue<
  TypeEquals<keyof GetWorkflowRunHole, 'siteId' | 'ordinal' | 'name' | 'type' | 'state' | 'since' | 'filledAt' | 'filledBy'>
>;

/** UI 洞以官方字段为底，只多三个可选字段。 */
type UiHoleStaysOfficialPlusThree = AssertTrue<
  TypeEquals<
    keyof UiHole,
    'siteId' | 'ordinal' | 'name' | 'type' | 'state' | 'since' | 'filledAt' | 'filledBy' | 'prompt' | 'draftPath' | 'line'
  >
>;

/** 审批桥的结果只能是 host 四值——`allowed-session` 不能从 `presentApprovalRequest` 漏出去。 */
type ApprovalBridgeReturnsHostOutcomes = AssertTrue<
  TypeEquals<Awaited<ReturnType<WorkflowApprovalBridge['presentApprovalRequest']>>, HostApprovalOutcome>
>;
