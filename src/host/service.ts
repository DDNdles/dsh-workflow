import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  analyzeWorkflowScript, checkSiteStability, collectDiagnostics, collectPhaseNames, collectSites,
  collectWorldRunCommands, createWorkflowProgram, MODEL_UNRESOLVED_CODE, spliceHoleBody, SNIPPET_FACADE_DTS,
  type ImportedRunCache, type RunRecord, type StoredEvent, type WorkflowEngine,
} from '@zcode/dynamic-workflow';
import { analyze, compile, CompileError, type Compilation, type Diagnostic } from '../core/compile.js';
import { normalizeRunConcurrency, resolveWorkflowDefaultConcurrency } from '../core/concurrency.js';
import { SqliteJournal } from '../journal/sqlite.js';
import { DshDriver, NativeActorBackend } from '../driver/dsh.js';
import { DshProgramExecutor, World } from '../driver/world.js';
import { startManagedRun } from '../runtime/managed.js';
import { SAVED_WORKFLOW_SENTINEL, SavedWorkflows, analyzeSavedScript, resolveArguments } from './saved.js';
import { describeScriptPath, readWorkflowScriptFile, rewriteDraftScript, writeFillDraft, writeWorkflowDraft } from './drafts.js';
import {
  applyAdjustment, buildApprovalPayload, canonicalRoute, introducesProviders, needsApproval,
  type ApprovalOperation, type ApprovalPolicyDecision, type PreparedWorkflow,
  type WorkflowMeta, type WorkflowRoute, type WorkflowSettingsAdjustment,
} from './approval-policy.js';
import {
  deriveLabel, holesForApproval, projectSubagents, rebuildHoles, toolSnapshot as projectToolSnapshot,
  uiSnapshot as projectUiSnapshot, indexEvents, type SnapshotService,
} from './snapshot.js';
import type {
  ApprovalHoleView, ApprovalPort, ApprovalPortRequest, ApprovalView, CreateWorkflowInput, CreateWorkflowOutput,
  HostApprovalOutcome, WorkflowApprovalBridge,
  EvalWorkflowSnippetInput, EvalWorkflowSnippetOutput, FillWorkflowHoleInput, GetWorkflowRunOutput,
  ListWorkflowRunsInput, ListWorkflowRunsOutput, ResolveWorkflowQuestionOutput, ResumeWorkflowRunOutput,
  RunStatusName, RunStopReasonName, SaveWorkflowInput, SaveWorkflowOutput, ServiceCallOptions,
  UiListWorkflowRunsOutput, UiQuestion, UiSnapshot, WorkflowServiceApi,
} from './service-api.js';
import { boundCausalityGraph } from '../../vendor/zcode/presentation/core/tool/handlers/create-workflow-graph-bounds.js';

/**
 * 会话不在内存里（未打开、已关闭，或 Desktop 重启后标签页先于会话恢复）。读面能容忍，
 * 写面必须等会话打开，所以单独一个错误类型让 dispatch 映射成 `workflow/session-closed`。
 */
export class SessionClosedError extends Error {
  readonly code = 'workflow/session-closed';
  constructor(readonly sessionId: string) {
    super('The owning DSH session must be open');
    this.name = 'SessionClosedError';
  }
}

type Host = any;
const SNIPPET_DEFAULT_TIMEOUT_MS = 60_000;
const SNIPPET_MIN_TIMEOUT_MS = 1_000;
const SNIPPET_MAX_TIMEOUT_MS = 600_000;
const SNIPPET_MAX_LOGS = 100;
const SNIPPET_MAX_LOG_CHARS = 2_048;
const SNIPPET_MAX_ARTIFACT_BYTES = 256 * 1024;
const REPORT_ITEMS_LIMIT = 256;

interface Running {
  engine: WorkflowEngine;
  compilation: Compilation;
  controller: AbortController;
  driver: DshDriver;
  done: Promise<unknown>;
  parent: Host;
}

/**
 * 一次正在 `approvalPort.request` 里等结果的工具审批。键是 `${toolName}:${callId}`（有 callId
 * 时）或 `${owner}:${toolName}`（没有时按 FIFO）。`approve` 把裁决写回这里，`authorize` 在
 * port 返回后读回 `adjusted`/`feedback`——确认窗的改动因此对**这次调用**生效。
 */
export interface HostPending {
  key: string;
  owner: string;
  operation: ApprovalOperation;
  payload: ApprovalView;
  prepared: unknown;
  parent: Host;
  signal: AbortSignal;
  adjusted?: WorkflowSettingsAdjustment;
  feedback?: string;
  /** `presentApprovalRequest` 登记的 UI 审批 id；取消/关闭时据此结算。 */
  approvalId?: string;
  /** 预览表的键（`owner\0callId`）；端口返回或取消时据此清理。 */
  previewKey?: string;
}

interface PendingApproval {
  id: string;
  owner: string;
  parent: Host;
  prepared: any;
  payload: ApprovalView;
  resolve: (value: any) => void;
  reject: (error: unknown) => void;
  createdAt: number;
  abort: () => void;
  /** true = 这次审批由 `presentApprovalRequest` 投影到面板，裁决以 HostApprovalOutcome 回给 dsh。 */
  host?: boolean;
  hostEntry?: HostPending;
}

interface QuestionRecord {
  id: string;
  qid: string;
  runId: string;
  actor: string;
  actorName?: string;
  question: string;
  context?: string;
  askedAt: number;
  createdAt: number;
  status: string;
  actorSiteId: string;
  actorOrdinal: number;
  answer?: string;
}

interface PendingQuestion {
  runId: string;
  record: QuestionRecord;
  resolve: (answer: string) => void;
  reject: (error: unknown) => void;
}

interface ResolvedSource {
  kind: 'script' | 'saved' | 'path';
  script: string;
  args: Record<string, unknown>;
  cwd: string;
  sourcePath?: string;
  bodyLineOffset?: number;
  savedName?: string;
}

interface CompileOptions {
  maxConcurrency?: number | null;
  subagentModel?: string | null;
  /** Amend 省略 subagent_model 时沿用的前驱路由。 */
  inheritRoute?: WorkflowRoute;
  /** Amend 省略 subagent_model 时沿用的前驱模型绑定（脚本同名模型不再重新解析）。 */
  inheritBindings?: Record<string, Record<string, string>>;
}

type CompileResolved =
  | { ok: true; prepared: PreparedWorkflow }
  | { ok: false; diagnostics: Diagnostic[]; causalityGraph?: unknown };

interface AuthorizeOptions {
  policy?: ApprovalPolicyDecision;
  opts?: ServiceCallOptions;
  run?: RunRecord;
  holes?: ApprovalHoleView[];
  script?: string;
  /** 确认窗载荷的额外事实（Save 的落点/覆盖/遮蔽）。 */
  extras?: {
    path?: string;
    overwrite?: boolean;
    shadowing?: ApprovalView['shadowing'];
  };
  subject?: {
    name?: string;
    script?: string;
    graph?: unknown;
    maxConcurrency?: number;
    defaultConcurrency?: number;
    subagentModel?: string;
    modelBindings?: Record<string, string>;
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function truncateText(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function formatDiagnosticLines(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map(diagnostic => `L${diagnostic.line}:C${diagnostic.column} ${diagnostic.message}`);
}

/** 从模型面 `subagent_model` 的选择解出规范串（`provider/model[$level]`）。 */
function routeString(route: WorkflowRoute | undefined): string | undefined {
  return canonicalRoute(route);
}

/** 审批/启动共用的「脚本点名的模型」：规范串表。 */
function canonicalBindings(meta: WorkflowMeta | undefined): Record<string, string> {
  if (!meta) return {};
  const result: Record<string, string> = {};
  for (const [name, route] of Object.entries(meta.modelBindings ?? {})) {
    const value = routeString(route as unknown as WorkflowRoute);
    if (value !== undefined) result[name] = value;
  }
  const fallback = routeString(meta.defaultRoute);
  if (fallback !== undefined) result['@default'] = fallback;
  return result;
}

/** snippet 的墙钟：默认 60s，夹在 1s..600s。 */
export function normalizeSnippetTimeout(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return SNIPPET_DEFAULT_TIMEOUT_MS;
  return Math.max(SNIPPET_MIN_TIMEOUT_MS, Math.min(SNIPPET_MAX_TIMEOUT_MS, Math.trunc(value)));
}

/** `log()` 捕获：至多 100 条、每条 2048 字符；截断时由调用方在响应里说明。 */
export function captureSnippetLog(
  logs: string[],
  event: { type?: string; message?: string },
  markTruncated: () => void,
): void {
  if (event.type !== 'log' || typeof event.message !== 'string') return;
  if (logs.length >= SNIPPET_MAX_LOGS) { markTruncated(); return; }
  if (event.message.length > SNIPPET_MAX_LOG_CHARS) {
    logs.push(event.message.slice(0, SNIPPET_MAX_LOG_CHARS));
    markTruncated();
    return;
  }
  logs.push(event.message);
}

/**
 * 从 transient journal 读 `log()` 事件（引擎在 `record()` 里同步落库），按到达序截到
 * 100 × 2048。snippet 的日志因此与 run 走同一条事件面，而不是另一条旁路。
 */
export function collectSnippetLogs(journal: SqliteJournal, runId: string): { logs: string[]; truncated: boolean } {
  const stored = journal.listEvents(runId, { types: ['log'], reportItems: { limit: 0 }, limit: SNIPPET_MAX_LOGS + 1 });
  const logs: string[] = [];
  let truncated = stored.length > SNIPPET_MAX_LOGS;
  for (const entry of stored.slice(0, SNIPPET_MAX_LOGS)) {
    captureSnippetLog(logs, entry.event as { type?: string; message?: string }, () => { truncated = true; });
  }
  return { logs, truncated };
}

/** 顶层返回值的序列化字节数；超过 256KiB 时返回字节数。 */
export function snippetArtifactOversize(artifact: unknown): number | undefined {
  if (artifact === undefined) return undefined;
  const bytes = Buffer.byteLength(JSON.stringify(artifact), 'utf8');
  return bytes > SNIPPET_MAX_ARTIFACT_BYTES ? bytes : undefined;
}

/** 绑定运行中引擎的 fill 诊断映射（官方 `mapFillDiagnostics` 的等价规则）。 */
export function mapFillDiagnostics(input: {
  diagnostics: readonly Diagnostic[];
  effectiveText: string;
  body: string;
  insertedAtLine: number;
  insertedLines: number;
}): (Diagnostic & { inFill: boolean })[] {
  const firstBodyLine = input.insertedAtLine;
  const lastBodyLine = input.insertedAtLine + input.insertedLines - 2;
  const closingLine = input.insertedAtLine + input.insertedLines - 1;
  const effectiveLines = input.effectiveText.split('\n');
  const bodyLines = input.body.replace(/\r?\n$/u, '').split(/\r?\n/u);
  return input.diagnostics.map(diagnostic => {
    const base = { code: diagnostic.code, message: diagnostic.message };
    if (diagnostic.line >= firstBodyLine && diagnostic.line <= lastBodyLine) {
      const bodyLine = diagnostic.line - firstBodyLine + 1;
      const indent = leadingWhitespace(effectiveLines[diagnostic.line - 1] ?? '') - leadingWhitespace(bodyLines[bodyLine - 1] ?? '');
      return { ...base, inFill: true, line: bodyLine, column: Math.max(1, diagnostic.column - Math.max(0, indent)) };
    }
    if (diagnostic.line === closingLine) return { ...base, inFill: false, line: Math.max(1, input.insertedAtLine - 1), column: diagnostic.column };
    if (diagnostic.line > closingLine) return { ...base, inFill: false, line: diagnostic.line - input.insertedLines, column: diagnostic.column };
    return { ...base, inFill: false, line: diagnostic.line, column: diagnostic.column };
  });
}

function leadingWhitespace(line: string): number {
  return /^[ \t]*/u.exec(line)?.[0].length ?? 0;
}

/** 只在脚本可分析时取图；编不过也尽量给确认窗/结果一份可看的图。 */
function tryBoundGraph(script: string): unknown {
  try {
    const analysis = analyzeWorkflowScript(script);
    if (analysis.causality === undefined || analysis.flow === undefined) return undefined;
    return boundCausalityGraph(analysis.causality, analysis.flow, analysis.handoff);
  } catch {
    return undefined;
  }
}

function backgroundedResponse(runId: string, prepared: PreparedWorkflow): string {
  const draft = prepared.scriptPath === undefined
    ? ''
    : ` The run's script file is ${prepared.scriptPath}.`;
  return `The workflow script compiled cleanly and the run started in the background with ID: ${runId}. It is still running — you will be notified with the final output when it completes. Do not wait for it or poll it with TaskOutput; continue with other work unless the user asked you to wait.${draft}`;
}

/**
 * 洞通知的正文（官方 transcript-and-notifications 的 `<workflow-hole>` 载荷）：站点 id、
 * 名字、类型、草稿路径与行号、前后阶段、主持人提示，最后给出 FillWorkflowHole 的下一步。
 * `notify` 仍会在 2KB 处截断——prompt 放最后，先保住操作指引。
 */
export function holeNotification(input: {
  runId: string;
  siteId: string;
  name: string;
  type?: string;
  line?: number;
  draftPath?: string;
  before?: string;
  after?: string;
  prompt?: string;
}): string {
  const facts = [
    input.type === undefined ? '' : `type ${input.type}`,
    input.line === undefined ? '' : `line ${input.line}${input.draftPath === undefined ? '' : ` of ${input.draftPath}`}`,
    input.before === undefined ? '' : `phase before ${input.before}`,
    input.after === undefined ? '' : `phase after ${input.after}`,
  ].filter(fact => fact !== '').join(', ');
  const prompt = input.prompt === undefined ? '' : ` Prompt: ${input.prompt}`;
  return `Workflow ${input.runId} is waiting at hole "${input.name}" (${input.siteId})${facts === '' ? '' : ` — ${facts}`}. Review the results, then call FillWorkflowHole with hole_id ${input.siteId}.${prompt}`;
}

export class WorkflowService implements WorkflowServiceApi, WorkflowApprovalBridge {
  readonly journal: SqliteJournal;
  readonly saved: SavedWorkflows;
  readonly backend: NativeActorBackend;
  readonly active = new Map<string, Running>();
  readonly approvals = new Map<string, PendingApproval>();
  readonly questions = new Map<string, PendingQuestion>();
  readonly listeners = new Set<() => void>();
  readonly sessionAllowed = new Set<string>();
  readonly panels = new Map<string, string>();
  /** 正在 dsh `approval.request` 里等待的工具审批；键见 `hostPendingKey`。 */
  readonly hostPending = new Map<string, HostPending[]>();
  /**
   * 按 `callId` 登记的审批预览。Desktop 的 dsh ui-approval 会在 waterfall 前面消费
   * `approval/request`，插件的监听器因此拿不到请求；但聊天审批卡的
   * `conversation.approval.detail` 子槽仍需要富载荷。`authorize` 在请求端口前登记，端口返回后
   * 在 `finally` 里删除。
   */
  readonly approvalPreviews = new Map<string, { owner: string; payload: ApprovalView; entry: HostPending }>();
  readonly defaultConcurrency: number;
  private change: PromiseWithResolvers<void> = Promise.withResolvers<void>();
  private closed = false;
  /** 每个 owner 只收敛一次（同一插件实例可能服务多个会话）。 */
  private readonly reconciledOwners = new Set<string>();
  private approvalPort?: ApprovalPort;
  private readonly fillQueues = new Map<string, Promise<unknown>>();
  private readonly rejectedFills = new Map<string, string>();

  constructor(readonly ctx: Host, readonly home: string) {
    this.backend = new NativeActorBackend(ctx);
    this.journal = new SqliteJournal(path.join(home, 'dsh-workflow', 'journal.sqlite'));
    this.saved = new SavedWorkflows(home);
    this.defaultConcurrency = resolveWorkflowDefaultConcurrency();
  }

  setApprovalPort(port?: ApprovalPort): void {
    this.approvalPort = port;
  }

  changed() {
    this.change.resolve();
    this.change = Promise.withResolvers<void>();
    for (const listener of this.listeners) listener();
  }

  async wait(cursor: number, signal: AbortSignal) {
    const before = this.sequence();
    if (before !== cursor) return before;
    await Promise.race([this.change.promise, new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 25000);
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
      this.change.promise.finally(() => { clearTimeout(timer); signal.removeEventListener('abort', abort); });
    })]);
    return this.sequence();
  }

  private version = 0;
  sequence() { return this.version; }
  private publish() { this.version++; this.changed(); }

  parent(id: string) {
    const agent = this.ctx.agents.get(id);
    if (!agent) throw new SessionClosedError(id);
    return agent;
  }

  /**
   * 只读端点（`list` / `get` / `reports` / `artifact` / `saved`）的父会话解析：会话未打开时
   * 用 owner id 字符串代替 agent，journal 读面与 cwd 判定都能在冷态工作。Desktop 重启后
   * dsh 会恢复上次的 run 标签页，而所属会话往往还没打开——此时列表与快照仍应可读，
   * 而不是把整条 RPC 打成 "The owning DSH session must be open"。
   */
  readParent(id: string): Host | string {
    const agent = this.ctx.agents.get(id);
    return agent ?? id;
  }

  /** 会话身份（`parent.id`；测试可传字符串）。 */
  sessionIdOf(parent: unknown): string {
    return typeof parent === 'string' ? parent : ((parent as Host)?.id ?? '');
  }

  /**
   * 会话是否已不在内存里。`readParent` 的字符串回退只可能来自这个分支，所以这里同时是
   * 「读面是否在冷态工作」的判据：冷态下没有会话 cwd 可查，项目校验必须让位。
   */
  isSessionClosed(parent: unknown): boolean {
    if (typeof parent !== 'string') return false;
    return this.ctx?.agents?.get?.(parent) === undefined;
  }

  /** 工作目录的同步读（已提交的值，无文件系统 I/O）。 */
  cwdOf(parent: unknown): string {
    const agent = typeof parent === 'string' ? this.ctx?.agents?.get?.(parent) : parent as Host;
    try {
      const value = this.ctx?.workingDirectory?.get?.(agent?.session ?? agent);
      if (typeof value === 'string' && value !== '') return value;
    } catch { /* fall through */ }
    const fallback = agent?.session?.header?.cwd ?? agent?.options?.cwd ?? this.ctx?.workingDirectory?.defaultDirectory;
    return typeof fallback === 'string' && fallback !== '' ? fallback : process.cwd();
  }

  async cwd(parent: Host): Promise<string> {
    // 冷态会话没有可 ensure 的 agent；`ensure` 会拒绝对字符串父会话工作。
    if (typeof parent !== 'string') {
      const ensure = this.ctx?.workingDirectory?.ensure;
      if (typeof ensure === 'function') return ensure.call(this.ctx.workingDirectory, parent);
    }
    return this.cwdOf(parent);
  }

  /**
   * 按 run id + 项目 cwd 取前驱（跨会话可见，但跨项目不可见）。
   * Amend/Fill/Answer/Resume 都走这一条，不再要求 run 属于当前会话。
   *
   * 会话已关闭时没有会话 cwd 可比（`cwdOf` 只能回退到进程目录），此时以 run 自己记录的
   * cwd 为准：Desktop 重启后恢复的 run 标签页正是这种冷态，误判成「另一个项目」会让
   * 快照永远读不出来。写入端点仍走 `parent()`，冷态下直接拒绝。
   */
  runForProject(parent: unknown, runId: string): RunRecord {
    const run = this.journal.getRun(runId);
    if (!run) throw new Error(`Workflow run ${runId} was not found`);
    if (this.isSessionClosed(parent)) return run;
    if (run.cwd !== undefined && run.cwd !== this.cwdOf(parent)) throw new Error('Workflow run belongs to another project');
    return run;
  }

  assertRun(owner: string, id: string) {
    const run = this.journal.getRun(id);
    if (!run || run.parentSessionId !== owner) throw new Error('Workflow run is not owned by this session');
    return run;
  }

  async models() {
    const result = [];
    for (const provider of this.ctx.llm.listProviders()) {
      const id = provider.id ?? provider.provider ?? provider.name;
      const models = await this.ctx.llm.listModels(id);
      result.push({ id, name: provider.name, models });
    }
    return result;
  }

  async resolveRoute(value: string | undefined, parent: Host): Promise<WorkflowRoute> {
    if (!value) {
      return {
        provider: parent.options?.provider ?? '',
        model: parent.options?.model ?? '',
        ...(parent.options?.reasoningEffort ? { reasoningEffort: parent.options.reasoningEffort } : {}),
      };
    }
    const [selection, reasoningEffort] = value.split('$');
    const candidates: WorkflowRoute[] = [];
    for (const provider of await this.models()) {
      for (const model of provider.models as any[]) {
        if (selection === `${provider.id}/${model.id}` || selection === model.id || selection === model.name) {
          candidates.push({ provider: provider.id, model: model.id, ...(reasoningEffort ? { reasoningEffort } : {}) });
        }
      }
    }
    if (candidates.length !== 1) throw new Error(`Model ${value} is ${candidates.length ? 'ambiguous' : 'unavailable'}`);
    return candidates[0]!;
  }

  /**
   * 每个 owner 的**首次** snapshot/list/prepare 收敛一次：只处理本会话的非终态 run，跳过本
   * 进程里还活着的；残留的 waiting 问题标 interrupted。另一个会话（同一 journal 的另一条
   * 会话，或另一个 dsh 实例）在跑的 run 一律不碰。构造期不做全表扫描。
   *
   * 冷启动补发也按 owner 走：notice=pending 的完成通知补发一次并标 delivered。
   */
  private reconcile(parent: Host | string) {
    const owner = typeof parent === 'string' ? parent : parent?.id;
    if (typeof owner !== 'string' || owner === '') return;
    if (this.reconciledOwners.has(owner)) return;
    this.reconciledOwners.add(owner);
    for (const run of this.journal.listNonTerminalRuns(owner)) {
      if (this.active.has(run.runId)) continue;
      this.journal.updateRunStatus(run.runId, 'stopped', {
        stopReason: 'interrupted',
        failure: { code: 'Interrupted', message: 'The workflow host stopped before the run settled.' },
      });
      for (const question of this.journal.questions<QuestionRecord>(run.runId)) {
        if (question.status !== 'waiting') continue;
        const qid = question.id ?? question.qid;
        if (qid === undefined) continue;
        this.journal.putQuestion(qid, run.runId, { ...question, status: 'interrupted' });
      }
    }
    // 冷启动补发一次 pending 完成通知（父会话仍在时）。
    const agent = this.ctx?.agents?.get?.(owner);
    if (agent === undefined) return;
    for (const run of this.journal.listRuns(owner)) {
      if (this.journal.notice(run.runId) !== 'pending') continue;
      this.notifyCompletion(agent, run.runId);
      this.journal.markNotice(run.runId, 'delivered');
    }
  }

  // ——————————————————————————— 来源解析与编译 ———————————————————————————

  async resolveSource(parent: Host, input: CreateWorkflowInput): Promise<ResolvedSource> {
    const cwd = await this.cwd(parent);
    const sources = [input.script, input.path, input.saved].filter(value => value !== undefined);
    if (sources.length === 0) throw new Error('No workflow source arrived. Pass `script` for a one-off script, `saved` for a saved workflow, or `path` for a script file.');
    if (sources.length > 1) throw new Error('Provide exactly one workflow source: `script`, `saved`, or `path`.');
    if (input.script !== undefined) {
      if (input.args !== undefined && Object.keys(input.args).length > 0) throw new Error('`args` belongs to the `path` source; an inline `script` declares no arguments');
      return { kind: 'script', script: input.script, args: {}, cwd };
    }
    if (input.saved !== undefined && input.args !== undefined && Object.keys(input.args).length > 0) {
      throw new Error('`args` belongs to the `path` source; pass values for a saved workflow as `saved.args`');
    }
    if (input.path !== undefined) {
      const read = await readWorkflowScriptFile(cwd, input.path);
      const args = read.meta === undefined ? (() => {
        if (input.args !== undefined && Object.keys(input.args).length > 0) throw new Error('Script arguments need workflow metadata');
        return {};
      })() : resolveArguments(read.meta, input.args);
      return { kind: 'path', script: read.script, args, cwd, sourcePath: read.absolutePath, ...(read.bodyLineOffset === undefined ? {} : { bodyLineOffset: read.bodyLineOffset }) };
    }
    const saved = await this.saved.get(cwd, input.saved!.name, input.saved!.scope);
    return { kind: 'saved', script: saved.script, args: resolveArguments(saved.meta, input.saved!.args), cwd, sourcePath: saved.path, savedName: saved.name };
  }

  async compileResolved(parent: Host, source: ResolvedSource, options: CompileOptions = {}): Promise<CompileResolved> {
    const checked = analyze(source.script);
    const causalityGraph = tryBoundGraph(source.script);
    if (!checked.ok) return { ok: false, diagnostics: checked.diagnostics, ...(causalityGraph === undefined ? {} : { causalityGraph }) };
    let compilation: Compilation;
    try { compilation = compile(source.script); }
    catch (error) {
      if (error instanceof CompileError) return { ok: false, diagnostics: error.diagnostics, ...(causalityGraph === undefined ? {} : { causalityGraph }) };
      throw error;
    }
    let defaultRoute: WorkflowRoute;
    try {
      if (options.subagentModel === null) defaultRoute = await this.resolveRoute(undefined, parent);
      else if (options.subagentModel !== undefined) defaultRoute = await this.resolveRoute(options.subagentModel, parent);
      else defaultRoute = options.inheritRoute ?? await this.resolveRoute(undefined, parent);
    } catch (error) {
      return { ok: false, diagnostics: [{ code: MODEL_UNRESOLVED_CODE, line: 1, column: 1, message: messageOf(error) }], ...(causalityGraph === undefined ? {} : { causalityGraph }) };
    }
    const modelBindings: Record<string, string> = {};
    const routes: Record<string, Record<string, string>> = {};
    const diagnostics: Diagnostic[] = [];
    for (const reference of compilation.analysis.modelReferences as any[]) {
      const name = reference.name ?? reference.model;
      if (typeof name !== 'string') continue;
      try {
        const inherited = options.inheritBindings?.[name];
        const route: WorkflowRoute = inherited === undefined
          ? await this.resolveRoute(name, parent)
          : {
              provider: inherited.provider ?? '',
              model: inherited.model ?? '',
              ...(inherited.reasoningEffort === undefined ? {} : { reasoningEffort: inherited.reasoningEffort }),
            };
        routes[name] = { ...route };
        const canonical = routeString(route);
        if (canonical !== undefined) modelBindings[name] = canonical;
      } catch (error) {
        diagnostics.push({ code: MODEL_UNRESOLVED_CODE, line: reference.line ?? 1, column: reference.column ?? 1, message: messageOf(error) });
      }
    }
    if (diagnostics.length > 0) return { ok: false, diagnostics, ...(causalityGraph === undefined ? {} : { causalityGraph }) };
    const max = normalizeRunConcurrency(options.maxConcurrency ?? undefined, this.defaultConcurrency) ?? this.defaultConcurrency;
    const graph = compilation.analysis.causality !== undefined && compilation.analysis.flow !== undefined
      ? boundCausalityGraph(compilation.analysis.causality, compilation.analysis.flow, compilation.analysis.handoff)
      : causalityGraph ?? {};
    const holes: ApprovalHoleView[] = collectSites(createWorkflowProgram(source.script)).holes
      .filter(hole => hole.body === undefined)
      .map(hole => ({ siteId: hole.id, name: hole.name ?? hole.id, type: hole.typeText ?? 'unknown', state: 'open' as const }));
    const prepared: PreparedWorkflow = {
      compilation,
      args: source.args,
      meta: {
        graph,
        modelBindings: routes,
        defaultRoute,
        ...(source.sourcePath === undefined ? {} : { source: source.sourcePath }),
        createdAt: Date.now(),
      },
      name: source.savedName ?? 'Workflow',
      max,
      defaultConcurrency: this.defaultConcurrency,
      holes,
      modelBindings,
    };
    return { ok: true, prepared };
  }

  /** 兼容旧调用：解析 + 编译，编不过抛 `CompileError`。新代码用 resolveSource/compileResolved。 */
  async prepare(parent: Host, input: CreateWorkflowInput): Promise<PreparedWorkflow> {
    this.reconcile(parent);
    const source = await this.resolveSource(parent, input);
    const resolved = await this.compileResolved(parent, source, {
      maxConcurrency: input.max_concurrency,
      subagentModel: input.subagent_model,
    });
    if (!resolved.ok) throw new CompileError(resolved.diagnostics);
    return resolved.prepared;
  }

  // ——————————————————————————————— 审批 ———————————————————————————————

  /** 当前停驻、可答的问题（内存表是唯一权威；journal 只是历史）。 */
  liveQuestions(runId: string): UiQuestion[] {
    return [...this.questions.values()]
      .filter(question => question.runId === runId)
      .map(question => ({ ...question.record, live: true }));
  }

  pendingApprovals(owner: string): ApprovalView[] {
    const views: ApprovalView[] = [];
    const seen = new Set<string>();
    for (const approval of this.approvals.values()) {
      if (approval.owner !== owner) continue;
      views.push(approval.payload);
      seen.add(approval.id);
    }
    // 预览和真正的 PendingApproval 共用同一个载荷 id；同一个 id 只出一张卡。预览只在
    // dsh 自己的审批卡裁决时出现（`native:true`），此时面板只提供调整。
    for (const preview of this.approvalPreviews.values()) {
      if (preview.owner !== owner || seen.has(preview.payload.id)) continue;
      views.push({ ...preview.payload, native: true });
    }
    return views;
  }

  approvalPreview(owner: string, callId: string): ApprovalView | undefined {
    if (callId === '') return undefined;
    const preview = this.approvalPreviews.get(approvalPreviewKey(owner, callId));
    return preview === undefined ? undefined : { ...preview.payload, native: true };
  }

  /**
   * 审批通道（官方 contract 17）：tool-origin 且端口可用时走 `approvalPort.request`，只把
   * allowed-once / allowed-session 当允许；UI RPC 或没有 approval 服务时走内存 approvals Map。
   *
   * 走端口时先把这次审批登记进 `hostPending`，`presentApprovalRequest` 据此把它投影到面板；
   * port 返回后 `finally` 删除登记，再读回面板写下的 `adjusted`/`feedback`。会话级授权键统一
   * 是 `${owner}:${operation}`——检查、port 的 allowed-session、approve 的 session 三处一致。
   */
  async authorize<Prepared>(parent: Host | string, input: any, prepared: Prepared, signal: AbortSignal, options: AuthorizeOptions = {}): Promise<Prepared> {
    const agent = typeof parent === 'string' ? this.parent(parent) : parent;
    const owner = typeof parent === 'string' ? parent : agent.id;
    const operation = (input?.operation ?? 'create') as ApprovalOperation;
    const policy = options.policy ?? needsApproval(operation, input, options.run, owner);
    if (!policy.ask) return prepared;
    if (policy.allowAlways === 'session' && this.sessionAllowed.has(sessionKey(owner, operation))) return prepared;
    const preparedAny = prepared as any;
    const subject = options.subject ?? {};
    const script = options.script ?? subject.script ?? input?.script ?? preparedAny?.compilation?.script ?? '';
    const name = subject.name ?? preparedAny?.name ?? input?.name ?? 'Workflow';
    const maxConcurrency = subject.maxConcurrency ?? preparedAny?.max ?? this.defaultConcurrency;
    const defaultConcurrency = subject.defaultConcurrency ?? this.defaultConcurrency;
    const graph = subject.graph ?? preparedAny?.meta?.graph;
    const holes = options.holes ?? preparedAny?.holes ?? (options.run === undefined ? [] : holesForApproval(this, options.run));
    const subagentModel = subject.subagentModel ?? preparedAny?.meta?.subagentModel;
    const modelBindings = subject.modelBindings ?? (Object.keys(preparedAny?.modelBindings ?? {}).length > 0 ? preparedAny.modelBindings : undefined);
    const payload: ApprovalView = buildApprovalPayload({
      id: `dwfapproval-${randomUUID()}`,
      createdAt: Date.now(),
      operation,
      name,
      script,
      ...(graph === undefined ? {} : { graph }),
      ...(options.run === undefined ? {} : {
        run: {
          runId: options.run.runId,
          ...(options.run.status === undefined ? {} : { status: options.run.status as RunStatusName }),
          ...(options.run.stopReason === undefined ? {} : { stopReason: options.run.stopReason as RunStopReasonName }),
        },
      }),
      holes,
      maxConcurrency,
      defaultConcurrency,
      ...(subagentModel === undefined ? {} : { subagentModel }),
      ...(modelBindings === undefined ? {} : { modelBindings }),
      allowAlways: policy.allowAlways,
      ...(options.extras?.path === undefined ? {} : { path: options.extras.path }),
      ...(options.extras?.overwrite === undefined ? {} : { overwrite: options.extras.overwrite }),
      ...(options.extras?.shadowing === undefined ? {} : { shadowing: options.extras.shadowing }),
    });
    const origin = options.opts?.origin ?? 'tool';
    if (origin === 'tool' && this.approvalPort?.available() === true) {
      const toolName = options.opts?.toolName ?? operation;
      const key = hostPendingKey(owner, toolName, options.opts?.toolCallId);
      const entry: HostPending = { key, owner, operation, payload, prepared, parent: agent, signal };
      const callId = options.opts?.toolCallId;
      // 预览必须在请求端口之前登记：Desktop 的 ui-approval 可能同步消费 approval/request，
      // 插件的监听器拿不到这次请求，但聊天卡的 detail 子槽仍要能按 callId 找到富载荷。
      if (callId !== undefined && callId !== '') {
        entry.previewKey = approvalPreviewKey(owner, callId);
        this.approvalPreviews.set(entry.previewKey, { owner, payload, entry });
        this.publish();
      }
      const queue = this.hostPending.get(key) ?? [];
      queue.push(entry);
      this.hostPending.set(key, queue);
      let onAbort: (() => void) | undefined;
      const aborted = new Promise<HostApprovalOutcome>(resolve => {
        onAbort = () => { this.cancelHostApproval(entry); resolve('cancelled'); };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
      let outcome: string;
      try {
        outcome = await Promise.race([
          this.approvalPort.request({
            agent,
            toolName,
            ...(options.opts?.toolCallId === undefined ? {} : { callId: options.opts.toolCallId }),
            reason: `workflow ${operation}`,
            signal,
          }),
          aborted,
        ]);
      } finally {
        if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
        // 端口提前返回/抛错而面板还挂着一条审批时，把它一并结算，别留下没人等的卡片。
        this.cancelHostApproval(entry);
        this.removeHostPending(entry);
        if (entry.previewKey !== undefined) {
          this.approvalPreviews.delete(entry.previewKey);
          entry.previewKey = undefined;
          this.publish();
        }
      }
      if (outcome === 'allowed-once' || outcome === 'allowed-session') {
        if (outcome === 'allowed-session') this.sessionAllowed.add(sessionKey(owner, operation));
        return await this.applyHostAdjustment(entry, prepared);
      }
      if (outcome === 'rejected') throw new Error(entry.feedback ? `Workflow declined: ${entry.feedback}` : 'Workflow declined by the user');
      if (outcome === 'cancelled') throw signal.reason ?? new Error('Workflow approval cancelled');
      throw new Error('Workflow approval is unavailable');
    }
    return new Promise<Prepared>((resolve, reject) => {
      const id = payload.id;
      const abort = () => {
        this.approvals.delete(id);
        this.publish();
        reject(signal.reason ?? new Error('Workflow approval cancelled'));
      };
      const pending: PendingApproval = {
        id, owner, parent: agent, prepared, payload, createdAt: payload.createdAt,
        resolve: value => { signal.removeEventListener('abort', abort); resolve(value); },
        reject: error => { signal.removeEventListener('abort', abort); reject(error); },
        abort,
      };
      this.approvals.set(id, pending);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      else this.publish();
    });
  }

  /** 面板在 `approve` 里写下的调整：只对 create/amend 生效（save/fill/eval 传了也忽略）。 */
  private async applyHostAdjustment<Prepared>(entry: HostPending, prepared: Prepared): Promise<Prepared> {
    if (entry.adjusted === undefined) return prepared;
    if (entry.operation !== 'create' && entry.operation !== 'amend') return prepared;
    const target = prepared as any;
    if (target?.meta === undefined) return prepared;
    return await applyAdjustment(target, entry.adjusted, {
      resolveRoute: value => this.resolveRoute(value, entry.parent),
      defaultConcurrency: this.defaultConcurrency,
    }) as Prepared;
  }

  private removeHostPending(entry: HostPending): void {
    const queue = this.hostPending.get(entry.key);
    if (queue === undefined) return;
    const next = queue.filter(candidate => candidate !== entry);
    if (next.length === 0) this.hostPending.delete(entry.key);
    else this.hostPending.set(entry.key, next);
  }

  /** 取消一个已投影到面板的 host 审批：把它从 approvals 摘掉并让等待方收到 cancelled。 */
  private cancelHostApproval(entry: HostPending): void {
    const id = entry.approvalId;
    if (id === undefined) return;
    entry.approvalId = undefined;
    const approval = this.approvals.get(id);
    if (approval === undefined) return;
    this.approvals.delete(id);
    approval.resolve('cancelled');
    this.publish();
  }

  /**
   * dsh 的 `approval/request` 监听把请求交到这里：按 `${toolName}:${callId}`（没有 callId 时
   * 按 `${owner}:${toolName}` FIFO）找回 `authorize` 登记的这次调用，登记一条 PendingApproval，
   * 返回一个只回 `HostApprovalOutcome` 的 promise。找不到对应登记时回 `unavailable`（让 dsh
   * 走它自己的 answerer 链）。
   */
  presentApprovalRequest(request: ApprovalPortRequest): Promise<HostApprovalOutcome> {
    const toolName = typeof request?.toolName === 'string' ? request.toolName : '';
    const callId = request?.callId === undefined || request?.callId === null ? undefined : String(request.callId);
    const agentRef = request?.agent as { id?: unknown } | undefined;
    const owner = typeof agentRef?.id === 'string' ? agentRef.id : '';
    const key = hostPendingKey(owner, toolName, callId);
    // 取走队首而不是只读：没有 callId 时并发两次同工具会落到同一个键，只读会让第二个请求
    // 覆盖第一个的 pending（同一个 payload id），第一个 authorize 永远等不到结算。
    const queue = this.hostPending.get(key);
    const entry = queue?.shift();
    if (queue !== undefined && queue.length === 0) this.hostPending.delete(key);
    if (entry === undefined) return Promise.resolve('unavailable');
    return new Promise<HostApprovalOutcome>(resolve => {
      // 审批 id 就用 authorize 已建好的载荷 id：面板从 pendingApprovals 拿到的是它，approve
      // 也按它回查——两处必须是同一个键。
      const id = entry.payload.id;
      let settled = false;
      const settle = (outcome: HostApprovalOutcome) => {
        if (settled) return;
        settled = true;
        request?.signal?.removeEventListener?.('abort', onAbort);
        entry.signal.removeEventListener('abort', onAbort);
        this.approvals.delete(id);
        if (entry.approvalId === id) entry.approvalId = undefined;
        resolve(outcome);
      };
      const onAbort = () => settle('cancelled');
      const pending: PendingApproval = {
        id, owner, parent: entry.parent, prepared: entry.prepared, payload: entry.payload,
        createdAt: entry.payload.createdAt, host: true, hostEntry: entry,
        resolve: value => settle(value === 'rejected' ? 'rejected' : value === 'cancelled' ? 'cancelled' : 'allowed-once'),
        reject: () => settle('cancelled'),
        abort: onAbort,
      };
      entry.approvalId = id;
      this.approvals.set(id, pending);
      request?.signal?.addEventListener?.('abort', onAbort, { once: true });
      entry.signal.addEventListener('abort', onAbort, { once: true });
      if (request?.signal?.aborted === true || entry.signal.aborted) onAbort();
      else this.publish();
    });
  }

  /** WorkflowCenter 是否有人在看：有订阅者时面板就是审批应答者。 */
  hasPanelSubscribers(): boolean {
    return this.panels.size > 0;
  }

  private previewEntry(owner: string, id: string): HostPending | undefined {
    for (const preview of this.approvalPreviews.values()) {
      if (preview.owner === owner && preview.payload.id === id) return preview.entry;
    }
    return undefined;
  }

  /**
   * 暂存一次原生审批的调整。真正的裁决仍在 dsh 的审批卡：`authorize` 拿到 allowed-once 后
   * 用 `entry.adjusted` 改写 prepared。先 dry-run 一遍，模型解析失败时预览与审批都保留。
   */
  private async stageAdjustment(
    entry: HostPending | undefined,
    adjustment: WorkflowSettingsAdjustment | undefined,
  ): Promise<{ decided: false; adjusted: true }> {
    if (entry === undefined) throw new Error('Approval is unavailable');
    if (adjustment === undefined) throw new Error('Approval adjustment is required');
    if (entry.operation !== 'create' && entry.operation !== 'amend') throw new Error('This approval has no adjustable settings');
    const prepared = entry.prepared as any;
    if (prepared?.meta === undefined) throw new Error('Approval adjustment is unavailable');
    await applyAdjustment(prepared, adjustment, {
      resolveRoute: value => this.resolveRoute(value, entry.parent),
      defaultConcurrency: this.defaultConcurrency,
    });
    entry.adjusted = adjustment;
    this.publish();
    return { decided: false, adjusted: true };
  }

  async approve(owner: string, id: string, decision: string, feedback?: string, adjustment?: WorkflowSettingsAdjustment) {
    const approval = this.approvals.get(id);
    if (approval !== undefined && approval.owner !== owner) throw new Error('Approval is unavailable');
    if (decision === 'adjust') {
      // 原生审批卡的 detail 子槽只能“暂存调整”：真正的允许/拒绝由 dsh 的卡裁决，插件在
      // `authorize` 收到 allowed-once 后把这里写下的调整应用到 prepared。
      const entry = approval?.hostEntry ?? this.previewEntry(owner, id);
      return await this.stageAdjustment(entry, adjustment);
    }
    if (approval === undefined) throw new Error('Approval is unavailable');
    const allowed = decision === 'allow' || decision === 'session' || decision === 'allowed-once' || decision === 'allowed-session';
    const session = decision === 'session' || decision === 'allowed-session';
    // UI 侧（非 host）的 create/amend 调整要在裁决生效前算出新的 prepared。算不出来时审批
    // 记录必须留在 Map 里：否则 approve RPC 报错，authorize 的 promise 却永远没人结算，
    // 面板也无法用同一个 id 换一组参数重试。
    if (allowed && approval.host !== true) {
      let prepared = approval.prepared;
      const adjustable = approval.payload.operation === 'create' || approval.payload.operation === 'amend';
      if (adjustment !== undefined && adjustable && prepared?.meta !== undefined) {
        try {
          prepared = await applyAdjustment(prepared, adjustment, {
            resolveRoute: value => this.resolveRoute(value, approval.parent),
            defaultConcurrency: this.defaultConcurrency,
          });
        } catch (error) {
          this.publish();
          throw error;
        }
      }
      // 调整期间被取消/替换：裁决不再生效，也不要把已经删掉的卡片当成已批准。
      if (this.approvals.get(id) !== approval) return { decided: false };
      this.approvals.delete(id);
      if (session) this.sessionAllowed.add(sessionKey(owner, approval.payload.operation));
      approval.resolve(prepared);
      this.publish();
      return { decided: true };
    }
    this.approvals.delete(id);
    if (allowed) {
      const entry = approval.hostEntry;
      // 面板裁决只回 dsh allowed-once；会话级授权由插件按 `${owner}:${operation}` 另记。
      if (session) this.sessionAllowed.add(sessionKey(owner, entry?.operation ?? approval.payload.operation));
      if (adjustment !== undefined && entry !== undefined && (entry.operation === 'create' || entry.operation === 'amend')) {
        entry.adjusted = adjustment;
      }
      approval.resolve('allowed-once');
    } else if (decision === 'cancel' || decision === 'cancelled') {
      if (approval.host === true) approval.resolve('cancelled');
      else approval.reject(new Error('Workflow approval cancelled'));
    } else if (approval.host === true) {
      if (approval.hostEntry !== undefined && feedback !== undefined) approval.hostEntry.feedback = feedback;
      approval.resolve('rejected');
    } else {
      approval.reject(new Error(feedback ? `Workflow declined: ${feedback}` : 'Workflow declined by the user'));
    }
    this.publish();
    return { decided: true };
  }

  // ——————————————————————————————— Create ———————————————————————————————

  create(parent: Host, input: CreateWorkflowInput, signal: AbortSignal, opts?: ServiceCallOptions): Promise<CreateWorkflowOutput>;
  create(parent: Host, input: any, signal: AbortSignal, toolCallId: string, confirmed?: boolean): Promise<CreateWorkflowOutput>;
  async create(parent: Host, input: CreateWorkflowInput, signal: AbortSignal, opts?: ServiceCallOptions | string, confirmed = false): Promise<CreateWorkflowOutput> {
    const options = normalizeOptions(opts);
    signal?.throwIfAborted?.();
    this.reconcile(parent);
    const source = await this.resolveSource(parent, input);
    const draftName = input.name?.trim() || draftNameFromScript(source.script) || 'workflow';
    let draftPath: string | undefined;
    if (source.kind === 'script') draftPath = (await writeWorkflowDraft(source.cwd, { name: draftName, source: source.script }))?.path;
    else if (source.kind === 'saved') draftPath = (await writeWorkflowDraft(source.cwd, { name: `saved-${source.savedName ?? 'workflow'}`, source: source.script }))?.path;
    const resolved = await this.compileResolved(parent, source, { maxConcurrency: input.max_concurrency, subagentModel: input.subagent_model });
    if (!resolved.ok) {
      return {
        ok: false,
        diagnostics: resolved.diagnostics,
        response: compileFailureResponse(input.name ?? source.savedName ?? 'workflow', draftPath, source.cwd, resolved.diagnostics, source.bodyLineOffset ?? 0),
        ...(resolved.causalityGraph === undefined ? {} : { causalityGraph: resolved.causalityGraph }),
      };
    }
    let prepared = resolved.prepared;
    prepared.name = input.name ?? source.savedName ?? 'Workflow';
    prepared.scriptPath = draftPath ?? source.sourcePath;
    if (prepared.scriptPath !== undefined) prepared.meta.scriptPath = prepared.scriptPath;
    if (source.sourcePath !== undefined) prepared.meta.source = source.sourcePath;
    if (source.bodyLineOffset !== undefined) prepared.meta.scriptLineOffset = source.bodyLineOffset;
    if (input.subagent_model !== undefined) prepared.meta.subagentModel = routeString(prepared.meta.defaultRoute);
    if (!confirmed) {
      prepared = await this.authorize(parent, { operation: 'create', input }, prepared, signal, {
        policy: needsApproval('create', input, undefined, parent.id),
        opts: options,
        script: source.script,
        holes: prepared.holes,
      });
    }
    signal.throwIfAborted();
    const runId = `dwfrun-${randomUUID()}`;
    await this.launch(parent, prepared, runId, options.toolCallId);
    return {
      ok: true,
      diagnostics: [],
      status: 'backgrounded',
      backgroundTaskId: runId,
      causalityGraph: prepared.meta.graph,
      response: backgroundedResponse(runId, prepared),
    };
  }

  // ——————————————————————————————— Fill ———————————————————————————————

  fill(parent: Host, input: FillWorkflowHoleInput, signal: AbortSignal, opts?: ServiceCallOptions): Promise<CreateWorkflowOutput>;
  fill(parent: Host, runId: string, holeId: string, body: string, signal: AbortSignal, confirmed?: boolean): Promise<CreateWorkflowOutput>;
  async fill(parent: Host, input: FillWorkflowHoleInput | string, signalOrHoleId: AbortSignal | string, bodyOrSignal?: string | AbortSignal | ServiceCallOptions, legacySignal?: AbortSignal, _confirmed = false): Promise<CreateWorkflowOutput> {
    const legacy = typeof input === 'string';
    const request: FillWorkflowHoleInput = legacy
      ? { runId: input, holeId: signalOrHoleId as string, script: bodyOrSignal as string }
      : input as FillWorkflowHoleInput;
    const signal = (legacy ? legacySignal : signalOrHoleId) as AbortSignal;
    // 模型面的第 4 参是 ServiceCallOptions：`authorize` 要用它的 toolName/callId 登记 hostPending。
    const options = legacy ? {} : ((bodyOrSignal as ServiceCallOptions | undefined) ?? {});
    this.reconcile(parent);
    const previous = this.runForProject(parent, request.runId);
    return this.serializeFill(parent, previous.runId, request, signal, options);
  }

  /** 同一 run 的 fill 串行：后一次基于前一次补全后的有效脚本拼接。 */
  private async serializeFill(parent: Host, runId: string, input: FillWorkflowHoleInput, signal: AbortSignal, options: ServiceCallOptions = {}): Promise<CreateWorkflowOutput> {
    const prior = this.fillQueues.get(runId) ?? Promise.resolve();
    const task = prior.then(() => this.performFill(parent, runId, input, signal, options), () => this.performFill(parent, runId, input, signal, options));
    const tail = task.catch(() => undefined);
    this.fillQueues.set(runId, tail);
    try { return await task; }
    finally { if (this.fillQueues.get(runId) === tail) this.fillQueues.delete(runId); }
  }

  private async performFill(parent: Host, runId: string, input: FillWorkflowHoleInput, signal: AbortSignal, options: ServiceCallOptions = {}): Promise<CreateWorkflowOutput> {
    const run = this.runForProject(parent, runId);
    const active = this.active.get(runId);
    const draftPath = runMetaPath(this, runId);
    const lineOffset = runMetaLineOffset(this, runId) ?? 0;
    const block = (siteId: string, name: string, response: string, line?: number): CreateWorkflowOutput => ({
      ok: false, diagnostics: [], response,
      fill: {
        siteId, name,
        ...(draftPath === undefined ? {} : { draftPath: describeScriptPath(this.cwdOf(parent), draftPath) }),
        ...(line === undefined ? {} : { line }),
      },
    });
    if (!active) {
      return block(input.holeId, input.holeId, `hole_not_waiting: run ${runId} is not running in this session's process, so this session cannot reach its engine. Only the session that started it can fill ${input.holeId}; if that session exited, ResumeWorkflowRun brings the hole back. Nothing was filled.`);
    }
    const script = active.compilation.script;
    const previousCompilation = active.compilation;
    const before = collectSites(createWorkflowProgram(script));
    // `hole_id` 是站点 id（`hole#...`），不是留白的字面名。
    const hole = before.holes.find(candidate => candidate.id === input.holeId);
    if (!hole) {
      return block(input.holeId, input.holeId, `hole_not_waiting: run ${runId} has no hole with id ${input.holeId} (unknown id, or the script has not got there yet). Nothing was filled.`);
    }
    const holeName = hole.name ?? hole.id;
    const holeLine = hole.loc.line + lineOffset;
    if (hole.body !== undefined) {
      return block(hole.id, holeName, `hole_not_waiting: hole ${hole.id} ("${holeName}") of run ${runId} is already filled; the branch has resumed with that body. Nothing was filled.`, holeLine);
    }
    const hasScript = input.script !== undefined;
    const hasPath = input.path !== undefined;
    if (hasScript === hasPath) {
      return {
        ok: false,
        diagnostics: [{ code: 400, line: 1, column: 1, message: 'Provide exactly one body source: `script` or `path`.' }],
        response: 'Provide exactly one body source: `script` for the hole statements inline, or `path` for a file holding them. Nothing was filled.',
        fill: {
          siteId: hole.id, name: holeName,
          ...(draftPath === undefined ? {} : { draftPath: describeScriptPath(this.cwdOf(parent), draftPath) }),
          line: holeLine,
        },
      };
    }
    const cwd = await this.cwd(parent);
    let body: string;
    let fillFile: string | undefined;
    if (hasPath) {
      const read = await readWorkflowScriptFile(cwd, input.path!);
      body = read.script;
      fillFile = read.absolutePath;
      const rejected = this.rejectedFills.get(rejectionKey(parent.id, runId, hole.id));
      if (rejected !== undefined && rejected === body) {
        return {
          ok: false,
          diagnostics: [],
          response: `fill_unchanged: ${describeScriptPath(cwd, fillFile)} holds the same body this hole already rejected. Edit that file in place and resubmit with \`path\`; nothing was filled.`,
          fill: {
            siteId: hole.id, name: holeName,
            ...(draftPath === undefined ? {} : { draftPath: describeScriptPath(cwd, draftPath) }),
            line: holeLine,
          },
        };
      }
    } else {
      body = input.script!;
      try { fillFile = (await writeFillDraft(cwd, { runId, holeId: hole.id, body })).path; }
      catch { fillFile = undefined; }
    }
    const spliced = spliceHoleBody(script, before, hole.id, body);
    if (spliced === undefined) {
      return block(hole.id, holeName, `hole_not_waiting: hole ${hole.id} of run ${runId} is already filled. Nothing was filled.`, holeLine);
    }
    const checked = analyze(spliced.text);
    if (!checked.ok) {
      this.rejectedFills.set(rejectionKey(parent.id, runId, hole.id), body);
      const mapped = mapFillDiagnostics({ diagnostics: checked.diagnostics, effectiveText: spliced.text, body, insertedAtLine: spliced.insertedAtLine, insertedLines: spliced.insertedLines });
      return {
        ok: false,
        diagnostics: mapped.map(({ code, line, column, message }) => ({ code, line, column, message })),
        response: fillCompileFailureResponse(hole.id, runId, holeName, mapped, fillFile, runMetaPath(this, runId), cwd, lineOffset),
        fill: { siteId: hole.id, name: holeName, ...(draftPath === undefined ? {} : { draftPath: describeScriptPath(cwd, draftPath) }), line: holeLine },
      };
    }
    let compilation: Compilation;
    try { compilation = compile(spliced.text); }
    catch (error) {
      if (!(error instanceof CompileError)) throw error;
      this.rejectedFills.set(rejectionKey(parent.id, runId, hole.id), body);
      const mapped = mapFillDiagnostics({ diagnostics: error.diagnostics, effectiveText: spliced.text, body, insertedAtLine: spliced.insertedAtLine, insertedLines: spliced.insertedLines });
      return {
        ok: false,
        diagnostics: mapped.map(({ code, line, column, message }) => ({ code, line, column, message })),
        response: fillCompileFailureResponse(hole.id, runId, holeName, mapped, fillFile, runMetaPath(this, runId), cwd, lineOffset),
        fill: { siteId: hole.id, name: holeName, ...(draftPath === undefined ? {} : { draftPath: describeScriptPath(cwd, draftPath) }), line: holeLine },
      };
    }
    const after = collectSites(createWorkflowProgram(compilation.script));
    const stability = checkSiteStability(before, after, hole.id, spliced.insertedAtLine, spliced.insertedLines);
    if (!stability.ok) {
      return block(hole.id, holeName, `fill_ids_unstable: ${stability.detail} This is a host fault, not a problem with your body: the hole is still waiting. Nothing was filled.`, holeLine);
    }
    const meta = this.metaForRunSync(run);
    const bound = canonicalBindings(meta);
    const unbound = (compilation.analysis.modelReferences as any[]).filter(reference => bound[reference.name] === undefined);
    if (unbound.length > 0) {
      const diagnostics = unbound.map(reference => ({
        code: MODEL_UNRESOLVED_CODE,
        line: reference.line ?? 1,
        column: reference.column ?? 1,
        message: `The model "${reference.name}" is not one this run can use. A fill can name only the models bound at launch; use one of them or drop \`model\`.`,
      }));
      const mapped = mapFillDiagnostics({ diagnostics, effectiveText: spliced.text, body, insertedAtLine: spliced.insertedAtLine, insertedLines: spliced.insertedLines });
      this.rejectedFills.set(rejectionKey(parent.id, runId, hole.id), body);
      return {
        ok: false,
        diagnostics: mapped.map(({ code, line, column, message }) => ({ code, line, column, message })),
        response: `The fill names a model the run cannot use:\n${mapped.map(diagnostic => `L${diagnostic.line}:C${diagnostic.column} ${diagnostic.message}`).join('\n')}\nNothing was filled.`,
        fill: { siteId: hole.id, name: holeName, ...(draftPath === undefined ? {} : { draftPath: describeScriptPath(cwd, draftPath) }), line: holeLine },
      };
    }
    const scriptPath = meta?.scriptPath;
    const effectiveGraph = tryBoundGraph(compilation.script);
    const prepared: PreparedWorkflow = {
      compilation,
      args: run.args ?? {},
      meta: meta ?? { graph: effectiveGraph ?? {}, modelBindings: {}, defaultRoute: { provider: '', model: '' }, createdAt: this.journal.firstEventTime(runId) ?? Date.now() },
      name: run.name ?? 'Workflow',
      max: run.caps.maxConcurrency,
      defaultConcurrency: this.defaultConcurrency,
      ...(scriptPath === undefined ? {} : { scriptPath }),
      holes: [],
      modelBindings: bound,
    };
    const policy = needsApproval('fill', { introducesProviders: [] }, run, parent.id);
    if (policy.ask) {
      // 确认窗看到的是**补全后的有效脚本**与它的图，而不是补全前的脚本/旧图。
      await this.authorize(parent, { operation: 'fill', input }, prepared, signal, {
        policy, opts: options, run, script: spliced.text, holes: holesForApproval(this, run),
        subject: {
          name: run.name ?? 'Workflow',
          script: spliced.text,
          graph: effectiveGraph,
          maxConcurrency: run.caps.maxConcurrency,
          defaultConcurrency: this.defaultConcurrency,
          modelBindings: bound,
        },
      });
    }
    signal.throwIfAborted();
    if (this.active.get(runId) !== active || active.compilation !== previousCompilation) {
      return block(hole.id, holeName, `hole_not_waiting: run ${runId} changed while the hole was awaiting approval; review it and try again. Nothing was filled.`, holeLine);
    }
    const phaseTable = collectPhaseNames(compilation.analysis.flow);
    const result = active.engine.fillHole({
      siteId: hole.id,
      code: compilation.lowered.holeBodies[hole.id]!,
      script: { text: compilation.script, hash: compilation.hash },
      askSpecs: compilation.askSpecs,
      sitePhases: compilation.sitePhases,
      phaseNames: phaseTable.phaseNames,
      ...(phaseTable.holes.length === 0 ? {} : { holes: phaseTable.holes }),
      filledBy: parent.id,
      ...(scriptPath === undefined ? {} : { scriptPath }),
    });
    if (!result.ok) {
      return block(hole.id, holeName, `hole_not_waiting: the engine no longer has a branch waiting at ${hole.id} (${result.reason}). Nothing was filled.`, holeLine);
    }
    active.compilation = compilation;
    this.journal.updateRunScript(runId, compilation.script, compilation.hash);
    // 官方「The draft after a fill」：有效脚本原地写回 run 的草稿，scriptPath 不变；UI 的
    // draftPath/line 与模型的「编辑草稿再 Amend」回路都继续指向同一份文件。
    const draftRewritten = scriptPath === undefined ? undefined : await rewriteDraftScript(scriptPath, compilation.script, cwd);
    if (draftRewritten === false) {
      this.ctx.logger?.warn?.(`Workflow ${runId}: could not rewrite the draft at ${scriptPath} after the fill`);
    }
    const metadata = this.metaForRunSync(run);
    if (metadata !== undefined) {
      metadata.graph = effectiveGraph ?? metadata.graph;
      this.journal.setMetadata(runId, metadata);
    }
    this.publish();
    return {
      ok: true,
      diagnostics: [],
      ...(effectiveGraph === undefined ? {} : { causalityGraph: effectiveGraph }),
      response: `The fill joined run ${runId} at hole "${holeName}" (${hole.id}); the branch parked there has resumed and the run keeps going in the background.${fillFile === undefined ? '' : ` The fill file is ${describeScriptPath(cwd, fillFile)}.`}${scriptPath === undefined ? '' : draftRewritten === true ? ` The run's draft at ${describeScriptPath(cwd, scriptPath)} now holds the effective script.` : ` The run's draft at ${describeScriptPath(cwd, scriptPath)} could not be rewritten; GetWorkflowRun.scriptPath still names it, but it is stale until you amend with the new script.`} Do not wait for the run or poll it with TaskOutput; you will be notified when it completes.`,
      fill: {
        siteId: hole.id,
        name: holeName,
        ...(scriptPath === undefined ? {} : { draftPath: describeScriptPath(cwd, scriptPath) }),
        line: holeLine,
      },
    };
  }

  // ——————————————————————————————— Amend ———————————————————————————————

  amend(parent: Host, input: any, signal: AbortSignal, opts?: ServiceCallOptions | boolean): Promise<CreateWorkflowOutput> {
    const options = normalizeOptions(opts);
    return this.performAmend(parent, input, signal, options);
  }

  private async performAmend(parent: Host, input: any, signal: AbortSignal, options: ServiceCallOptions): Promise<CreateWorkflowOutput> {
    this.reconcile(parent);
    const previous = this.runForProject(parent, input.run_id);
    const live = this.active.get(input.run_id);
    const retuneOnly = input.script === undefined && input.path === undefined && input.subagent_model === undefined && input.name === undefined && input.max_concurrency !== undefined;
    if (retuneOnly && live) {
      const next = input.max_concurrency === null ? this.defaultConcurrency : Math.max(1, Math.trunc(input.max_concurrency));
      const previousMax = previous.caps.maxConcurrency;
      if (next === previousMax) return { ok: false, diagnostics: [], response: `Run ${input.run_id} already runs with max_concurrency ${next}; nothing changed.` };
      const changed = live.engine.setMaxConcurrency(next);
      if (!changed) return { ok: false, diagnostics: [], response: `Run ${input.run_id} settled before the new parallelism limit could take hold; nothing changed.` };
      this.journal.updateRunCaps(input.run_id, { maxConcurrency: next });
      this.publish();
      return {
        ok: true,
        diagnostics: [],
        response: `Run ${input.run_id} now runs with max_concurrency ${next} (was ${previousMax}; default ${this.defaultConcurrency}). Nothing was stopped, created or replayed.`,
        retuned: { runId: input.run_id, maxConcurrency: next, previous: previousMax, defaultConcurrency: this.defaultConcurrency },
      };
    }
    if (input.script !== undefined && input.path !== undefined) throw new Error('Provide at most one revised script: `path` or `script`, never both.');
    this.preflightAmend(previous);
    const cwd = await this.cwd(parent);
    const oldMeta = this.metaForRunSync(previous);
    let script: string;
    let sourcePath: string | undefined;
    let draftPath: string | undefined;
    let bodyLineOffset: number | undefined;
    if (input.path !== undefined) {
      const read = await readWorkflowScriptFile(cwd, input.path);
      script = read.script;
      sourcePath = read.absolutePath;
      bodyLineOffset = read.bodyLineOffset;
      if (createHash('sha256').update(script).digest('hex') === previous.scriptHash) {
        return { ok: false, diagnostics: [], response: `script_unchanged: ${describeScriptPath(cwd, sourcePath)} holds the same bytes as run ${input.run_id}; nothing was amended.` };
      }
    } else if (input.script !== undefined) {
      script = input.script;
      draftPath = (await writeWorkflowDraft(cwd, { name: input.name ?? previous.name ?? 'workflow', source: script }))?.path;
    } else {
      if (previous.scriptText === undefined) throw new Error(`run ${input.run_id} has no stored script to amend`);
      script = previous.scriptText;
      sourcePath = oldMeta?.scriptPath;
    }
    const nextModel = input.subagent_model === undefined ? undefined : input.subagent_model;
    const maxInput = input.max_concurrency === undefined ? previous.caps.maxConcurrency : input.max_concurrency;
    const resolved = await this.compileResolved(parent, { kind: 'script', script, args: previous.args ?? {}, cwd }, {
      maxConcurrency: maxInput,
      subagentModel: nextModel === null ? null : nextModel,
      ...(nextModel === undefined && oldMeta?.defaultRoute !== undefined ? { inheritRoute: oldMeta.defaultRoute } : {}),
      ...(nextModel === undefined && oldMeta?.modelBindings !== undefined ? { inheritBindings: oldMeta.modelBindings } : {}),
    });
    if (!resolved.ok) {
      return {
        ok: false,
        diagnostics: resolved.diagnostics,
        response: compileFailureResponse(input.name ?? previous.name ?? 'workflow', draftPath ?? sourcePath, cwd, resolved.diagnostics, bodyLineOffset ?? oldMeta?.scriptLineOffset ?? 0),
        ...(resolved.causalityGraph === undefined ? {} : { causalityGraph: resolved.causalityGraph }),
      };
    }
    let prepared = resolved.prepared;
    prepared.name = input.name ?? previous.name ?? 'Workflow';
    prepared.args = previous.args ?? {};
    prepared.scriptPath = draftPath ?? sourcePath;
    if (prepared.scriptPath !== undefined) prepared.meta.scriptPath = prepared.scriptPath;
    if (oldMeta?.source !== undefined) prepared.meta.source = oldMeta.source;
    const lineOffset = bodyLineOffset ?? oldMeta?.scriptLineOffset;
    if (lineOffset !== undefined) prepared.meta.scriptLineOffset = lineOffset;
    if (nextModel === undefined) prepared.meta.subagentModel = oldMeta?.subagentModel;
    else if (nextModel === null) delete prepared.meta.subagentModel;
    else prepared.meta.subagentModel = routeString(prepared.meta.defaultRoute);
    const previousBindings = canonicalBindings(oldMeta);
    const nextBindings = { ...prepared.modelBindings };
    const defaultBinding = routeString(prepared.meta.defaultRoute);
    if (defaultBinding !== undefined) nextBindings['@default'] = defaultBinding;
    const introduced = introducesProviders(previousBindings, nextBindings);
    const policy = needsApproval('amend', { introducesProviders: introduced }, previous, parent.id);
    if (policy.ask) {
      prepared = await this.authorize(parent, { operation: 'amend', input }, prepared, signal, { policy, opts: options, run: previous, script, holes: holesForApproval(this, previous) });
    }
    signal.throwIfAborted();
    const current = this.runForProject(parent, input.run_id);
    if (current.scriptHash !== previous.scriptHash || current.supersededBy !== previous.supersededBy || (this.active.has(input.run_id) && this.active.get(input.run_id) !== live)) {
      throw new Error('Workflow changed while amendment was awaiting approval; review the current run before trying again');
    }
    const nextId = `dwfrun-${randomUUID()}`;
    if (live) await this.abortRun(input.run_id, { superseded: nextId });
    const cache = this.importCache(input.run_id);
    await this.launch(parent, prepared, nextId, undefined, input.run_id, cache);
    return {
      ok: true,
      diagnostics: [],
      status: 'backgrounded',
      backgroundTaskId: nextId,
      causalityGraph: prepared.meta.graph,
      response: backgroundedResponse(nextId, prepared),
    };
  }

  /** amend 前的前驱完整性：completed 的 ask 必须带转录边界，否则导入缓存无法安全续跑。 */
  private preflightAmend(run: RunRecord) {
    const nodes = this.journal.listNodes(run.runId, { kinds: ['ask'], withResult: false });
    const missing = nodes.filter(node => node.status === 'completed' && node.messageBoundary === undefined);
    if (missing.length === 0) return;
    const list = missing.slice(0, 5).map(node => `${node.siteId}@${node.ordinal}`).join(', ');
    throw new Error(`missing_boundaries: run ${run.runId} has completed ask${missing.length === 1 ? '' : 's'} without a transcript boundary (${list}). This run cannot be amended safely; start a fresh run with CreateWorkflow instead.`);
  }

  // ——————————————————————————————— 启动与释放 ———————————————————————————————

  private async launch(parent: Host, prepared: PreparedWorkflow, id: string, toolCallId?: string, predecessor?: string, cache?: ImportedRunCache) {
    if (this.closed) throw new Error('Workflow service is closed');
    const cwd = await this.cwd(parent);
    const controller = new AbortController();
    const world = new World(this.ctx, parent, cwd, path.join(this.home, 'dsh-workflow', 'artifacts'), controller.signal);
    // 留白通知的事实表：官方载荷带 type/prompt/draftPath/line 与前后阶段（transcript-and-notifications）。
    const holeSites = (() => {
      try { return collectSites(createWorkflowProgram(prepared.compilation.script)).holes; }
      catch { return []; }
    })();
    const holePhases = collectPhaseNames(prepared.compilation.analysis.flow);
    const holeLineOffset = prepared.meta.scriptLineOffset ?? 0;
    const draftPath = prepared.scriptPath === undefined ? undefined : describeScriptPath(cwd, prepared.scriptPath);
    const createDriver = (sink: any) => new DshDriver(this.ctx, parent, id, this.journal, sink, world, this.backend, (event: any) => {
      this.publish();
      if (event.type === 'hole-reached') {
        const siteId = event.instance?.siteId ?? event.siteId;
        const site = holeSites.find(candidate => candidate.id === siteId);
        const name = typeof event.name === 'string' ? event.name : site?.name ?? siteId;
        const phaseIndex = holePhases.phaseNames.indexOf(name);
        this.notify(parent, holeNotification({
          runId: id,
          siteId,
          name,
          ...(site?.typeText === undefined ? {} : { type: site.typeText }),
          ...(site === undefined ? {} : { line: site.loc.line + holeLineOffset }),
          ...(draftPath === undefined ? {} : { draftPath }),
          ...(phaseIndex > 0 ? { before: holePhases.phaseNames[phaseIndex - 1] } : {}),
          ...(phaseIndex >= 0 && holePhases.phaseNames[phaseIndex + 1] !== undefined ? { after: holePhases.phaseNames[phaseIndex + 1] } : {}),
          ...(typeof event.prompt === 'string' && event.prompt !== '' ? { prompt: event.prompt } : {}),
        }));
      } else if (event.type === 'ask-finished') {
        this.withdrawQuestions(id, event.instance);
      }
    }, (ask: any, question: string, signal: AbortSignal) => this.escalate(parent, id, ask, question, signal), prepared.meta.defaultRoute as unknown as Record<string, string>, prepared.meta.modelBindings);
    const phases = collectPhaseNames(prepared.compilation.analysis.flow);
    const launch = {
      inputId: toolCallId ?? id,
      ...(phases.phaseNames.length === 0 ? {} : { phaseNames: phases.phaseNames }),
      ...(phases.holes.length === 0 ? {} : { holes: phases.holes }),
      ...(prepared.meta.subagentModel === undefined ? {} : { subagentModel: prepared.meta.subagentModel }),
      ...(Object.keys(prepared.modelBindings).length === 0 ? {} : { modelBindings: prepared.modelBindings }),
      ...(prepared.scriptPath === undefined ? {} : { scriptPath: prepared.scriptPath }),
    };
    const managed = startManagedRun({
      compilation: prepared.compilation, runId: id, scriptText: prepared.compilation.script, scriptHash: prepared.compilation.hash,
      caps: { maxConcurrency: prepared.max }, name: prepared.name, args: prepared.args, parentSessionId: parent.id, cwd,
      ...(toolCallId === undefined ? {} : { toolCallId }),
      ...(predecessor === undefined ? {} : { resumedFrom: predecessor, inheritedTokens: this.journal.getRun(predecessor)?.spentTokens ?? 0 }),
      ...(cache === undefined ? {} : { importedCache: cache }),
      launch, signal: controller.signal, executor: new DshProgramExecutor(this.ctx, parent, cwd), makeDriver: createDriver,
    });
    this.journal.setMetadata(id, prepared.meta);
    const driver = managed.driver as DshDriver;
    const done = managed.settled.then(async result => {
      try { driver.dispose(); await driver.drained(); }
      catch (error) { this.ctx.logger?.warn?.(`Workflow ${id} release: ${String(error)}`); }
      this.active.delete(id); this.publish();
      this.journal.markNotice(id, 'pending');
      this.notifyCompletion(parent, id);
      this.journal.markNotice(id, 'delivered');
      return result;
    }).catch(error => {
      try { driver.dispose(); } catch { /* already released */ }
      this.active.delete(id); this.publish();
      this.ctx.logger?.warn?.(`Workflow ${id}: ${String(error)}`);
    });
    this.active.set(id, { engine: managed.engine, compilation: prepared.compilation, controller, driver, done, parent });
    this.publish();
    return { runId: id };
  }

  private async abortRun(id: string, reason: RunStopReasonName | { superseded: string }) {
    const active = this.active.get(id);
    if (!active) return false;
    active.controller.abort(reason);
    await active.done;
    return true;
  }

  private metaForRunSync(run: RunRecord): WorkflowMeta | undefined {
    return this.journal.metadata<WorkflowMeta>(run.runId);
  }

  // ——————————————————————————————— Resume ———————————————————————————————

  async resume(parent: Host, runId: string, signal: AbortSignal, opts?: ServiceCallOptions | boolean): Promise<ResumeWorkflowRunOutput> {
    const options = normalizeOptions(opts);
    this.reconcile(parent);
    const run = this.runForProject(parent, runId);
    if (run.supersededBy !== undefined || run.stopReason === 'superseded') {
      throw new Error(`workflow_run_superseded: run ${runId} was stopped by an AmendWorkflow and superseded${run.supersededBy === undefined ? '' : ` by ${run.supersededBy}`}. Read or amend the successor instead of resuming this run.`);
    }
    if (run.status !== 'stopped') throw new Error(`workflow_run_not_resumable: only a stopped run can be resumed; run ${runId} is ${run.status}.`);
    if (this.active.has(runId)) throw new Error(`workflow_run_already_running: run ${runId} is already in flight in this session's workflow runtime.`);
    if (run.scriptText === undefined) throw new Error(`workflow_run_script_missing: run ${runId} has no stored script text, so there is nothing to re-run. Start a fresh run with CreateWorkflow instead.`);
    let compilation: Compilation;
    try { compilation = compile(run.scriptText); }
    catch (error) {
      if (!(error instanceof CompileError)) throw error;
      const detail = formatDiagnosticLines(error.diagnostics).slice(0, 10).join('\n');
      throw new Error(`workflow_run_compile_failed: the stored script of run ${runId} no longer compiles against the current workflow facade. Rewrite it with AmendWorkflow instead.\n${detail}`);
    }
    if (run.scriptHash !== undefined && compilation.hash !== run.scriptHash) {
      throw new Error(`workflow_run_script_mismatch: the stored script hash for run ${runId} does not match the stored script text. Start a fresh run with CreateWorkflow instead.`);
    }
    const meta = this.metaForRunSync(run) ?? await this.rebuildMeta(parent, run);
    const prepared: PreparedWorkflow = {
      compilation,
      args: run.args ?? {},
      meta,
      name: run.name ?? 'Workflow',
      max: run.caps.maxConcurrency,
      defaultConcurrency: this.defaultConcurrency,
      ...(meta.scriptPath === undefined ? {} : { scriptPath: meta.scriptPath }),
      holes: holesForApproval(this, run),
      modelBindings: canonicalBindings(meta),
    };
    signal.throwIfAborted();
    await this.launch(parent, prepared, runId, run.toolCallId, run.resumedFrom, run.resumedFrom === undefined ? undefined : this.importCache(run.resumedFrom));
    return {
      ok: true,
      runId,
      response: `The workflow run ${runId} has been resumed and is running in the background. It is still running — you will be notified with the final output when it completes. Do not wait for it or poll it with TaskOutput; continue with other work unless the user asked you to wait.`,
      status: 'backgrounded',
      backgroundTaskId: runId,
    };
  }

  /**
   * 修订续跑的导入缓存：前驱每个具名 actor 的最长全 completed ask 前缀，外加**在飞**的那一条
   * （仅当它已 quiesce、即 driver 写下了 messageBoundary 时才导入——没有边界就无从截断转录）。
   * world 节点按 inputHash 建队列。
   */
  importCache(id: string): ImportedRunCache {
    const actors = new Map();
    const world = new Map();
    const nodes = this.journal.listNodes(id, { kinds: ['ask', 'world-read', 'world-run'], withResult: true });
    for (const actor of this.journal.listActors(id, { withPersona: true })) {
      if (actor.name === undefined || actor.sessionId === undefined) continue;
      const asks = nodes
        .filter(node => node.kind === 'ask' && node.actorSiteId === actor.siteId && node.actorOrdinal === actor.ordinal)
        .sort((left, right) => (left.actorSeq ?? 0) - (right.actorSeq ?? 0));
      const entries = [];
      let inFlight: { inputHash: string; messageBoundary: number } | undefined;
      for (const node of asks) {
        if (node.status === 'completed' && node.messageBoundary !== undefined) {
          entries.push({ inputHash: node.inputHash, result: node.result, messageBoundary: node.messageBoundary, ...(node.stats === undefined ? {} : { stats: node.stats }) });
          continue;
        }
        if (node.status === 'running' && node.actorSeq === entries.length && node.messageBoundary !== undefined) {
          inFlight = { inputHash: node.inputHash, messageBoundary: node.messageBoundary };
        }
        break;
      }
      if (entries.length === 0 && inFlight === undefined) continue;
      actors.set(actor.name, {
        persona: actor.persona ?? {},
        entries,
        ...(inFlight === undefined ? {} : { inFlight }),
        transcriptSourceSessionId: actor.sessionId,
        ...(actor.resolvedModel === undefined ? {} : { resolvedModel: actor.resolvedModel }),
      });
    }
    for (const node of nodes) {
      if (node.kind !== 'world-read' && node.kind !== 'world-run') continue;
      if (node.status !== 'completed') continue;
      const values = world.get(node.inputHash) ?? [];
      values.push({ inputHash: node.inputHash, kind: node.kind, result: node.result });
      world.set(node.inputHash, values);
    }
    return { actors, world };
  }

  /** 冷 run 的元数据：journal metadata 缺席时从 `run-launched` / 脚本重建。 */
  private async rebuildMeta(parent: Host, run: RunRecord): Promise<WorkflowMeta> {
    const events = this.journal.listEvents(run.runId, { types: ['run-launched', 'hole-filled'], reportItems: { limit: 0 } });
    let launch: Extract<StoredEvent['event'], { type: 'run-launched' }> | undefined;
    let scriptPath: string | undefined;
    let subagentModel: string | undefined;
    let modelBindings: Record<string, string> | undefined;
    for (const stored of events) {
      if (stored.event.type === 'run-launched') {
        launch ??= stored.event;
        scriptPath = stored.event.scriptPath ?? scriptPath;
        subagentModel = stored.event.subagentModel ?? subagentModel;
        modelBindings = stored.event.modelBindings ?? modelBindings;
      } else if (stored.event.type === 'hole-filled') scriptPath = stored.event.scriptPath ?? scriptPath;
    }
    const defaultRoute = await this.resolveRoute(undefined, parent);
    return {
      graph: tryBoundGraph(run.scriptText ?? '') ?? {},
      modelBindings: Object.fromEntries(Object.entries(modelBindings ?? {}).map(([name, canonical]) => {
        const [selection, reasoningEffort] = canonical.split('$');
        const slash = selection.indexOf('/');
        return [name, slash < 1 ? { provider: '', model: selection } : { provider: selection.slice(0, slash), model: selection.slice(slash + 1), ...(reasoningEffort ? { reasoningEffort } : {}) }];
      })),
      defaultRoute,
      createdAt: this.journal.firstEventTime(run.runId) ?? Date.now(),
      ...(scriptPath === undefined ? {} : { scriptPath }),
      ...(subagentModel === undefined ? {} : { subagentModel }),
    };
  }

  // ——————————————————————————————— 问题 ———————————————————————————————

  private escalate(parent: Host, runId: string, ask: any, question: string, signal: AbortSignal): Promise<string> {
    const id = `dwfq-${randomUUID()}`;
    const actorSiteId = ask.actor?.ref?.siteId ?? ask.actor?.siteId ?? '';
    const actorOrdinal = ask.actor?.ref?.ordinal ?? ask.actor?.ordinal ?? 0;
    const actorName = ask.actor?.persona?.name;
    const actor = `${actorSiteId}@${actorOrdinal}`;
    const askedAt = Date.now();
    const record: QuestionRecord = {
      id, qid: id, runId, actor,
      ...(actorName === undefined ? {} : { actorName }),
      question,
      askedAt, createdAt: askedAt, status: 'waiting', actorSiteId, actorOrdinal,
    };
    this.journal.putQuestion(id, runId, record);
    this.notify(parent, `Workflow ${runId}: subagent ${actorName ?? actor} asks: ${question}\nAnswer with ResolveWorkflowQuestion using question_id ${id}.`);
    this.publish();
    return new Promise<string>((resolve, reject) => {
      const abort = () => {
        this.questions.delete(id);
        this.journal.putQuestion(id, runId, { ...record, status: 'interrupted' });
        reject(signal.reason ?? new Error('Workflow question cancelled'));
      };
      signal.addEventListener('abort', abort, { once: true });
      this.questions.set(id, {
        runId, record,
        resolve: answer => { signal.removeEventListener('abort', abort); resolve(answer); },
        reject,
      });
      if (signal.aborted) abort();
    });
  }

  /** actor 的下一次 ask 开始 / 本次结束：撤回它名下的 waiting 问题。 */
  private withdrawQuestions(runId: string, instance: { siteId?: string; ordinal?: number } | undefined) {
    if (instance?.siteId === undefined) return;
    for (const [qid, pending] of this.questions) {
      if (pending.runId !== runId) continue;
      if (pending.record.actorSiteId !== instance.siteId || pending.record.actorOrdinal !== instance.ordinal) continue;
      this.questions.delete(qid);
      this.journal.putQuestion(qid, runId, { ...pending.record, status: 'interrupted' });
      pending.reject(new Error('The subagent that asked this question is no longer waiting'));
      this.publish();
    }
  }

  async answer(parent: Host, qid: string, answer: string): Promise<ResolveWorkflowQuestionOutput> {
    this.reconcile(parent);
    const pending = this.questions.get(qid);
    if (!pending) throw new Error(`Question ${qid} is no longer waiting`);
    this.runForProject(parent, pending.runId);
    this.journal.putQuestion(qid, pending.runId, { ...pending.record, status: 'answered', answer });
    this.questions.delete(qid);
    pending.resolve(answer);
    this.publish();
    return { ok: true, qid, response: `Answer delivered to ${pending.record.actorName ?? pending.record.actor}.` };
  }

  // ——————————————————————————————— 读面 ———————————————————————————————

  async toolSnapshot(parent: Host, runId: string): Promise<GetWorkflowRunOutput> {
    this.reconcile(parent);
    const run = this.runForProject(parent, runId);
    return projectToolSnapshot(this.snapshotSource(), parent, run);
  }

  async uiSnapshot(parent: Host, runId: string): Promise<UiSnapshot> {
    this.reconcile(parent);
    const run = this.runForProject(parent, runId);
    return projectUiSnapshot(this.snapshotSource(), parent, run);
  }

  /** 旧调用（host 工具层在 wave 1 之前仍用 `snapshot(owner,id)`）。 */
  async snapshot(owner: Host | string, id: string): Promise<GetWorkflowRunOutput> {
    return this.toolSnapshot(owner, id);
  }

  private snapshotSource(): SnapshotService {
    return {
      journal: this.journal,
      active: this.active as unknown as SnapshotService['active'],
      defaultConcurrency: this.defaultConcurrency,
      cwdOf: parent => this.cwdOf(parent),
      sessionIdOf: parent => (typeof parent === 'string' ? parent : (parent as Host)?.id ?? ''),
      liveQuestions: runId => this.liveQuestions(runId),
    };
  }

  async list(parent: Host | string, query: ListWorkflowRunsInput = {}): Promise<ListWorkflowRunsOutput | UiListWorkflowRunsOutput> {
    const agent = typeof parent === 'string' ? undefined : parent;
    this.reconcile(parent);
    const owner = typeof parent === 'string' ? parent : parent.id;
    // 冷态会话没有会话 cwd（只能回退到进程目录），按 cwd 过滤会把列表清空；此时不按项目过滤。
    const cwd = this.isSessionClosed(parent) ? undefined : this.cwdOf(parent);
    const projection = query.projection ?? 'ui';
    const requested = query.limit;
    const limit = typeof requested === 'number' && Number.isFinite(requested)
      ? Math.max(1, Math.min(50, Math.trunc(requested)))
      : 20;
    const statuses = query.statuses === undefined ? undefined : new Set(query.statuses);
    const rows = this.journal.listRuns(undefined, cwd)
      .filter(run => statuses === undefined || statuses.has(run.status))
      .slice(0, limit + 1);
    const truncated = rows.length > limit;
    const page = truncated ? rows.slice(0, limit) : rows;
    const runs = page.map(run => {
      const label = deriveLabel(run);
      const createdAt = this.journal.firstEventTime(run.runId) ?? 0;
      const updatedAt = this.journal.lastEventTime(run.runId) ?? createdAt;
      const owned = run.parentSessionId === owner;
      return {
        runId: run.runId,
        label: label.label,
        labelSource: label.labelSource,
        status: run.status,
        ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }),
        ...(run.resumedFrom === undefined ? {} : { resumedFrom: run.resumedFrom }),
        ...(run.supersededBy === undefined ? {} : { supersededBy: run.supersededBy }),
        ownedByThisSession: owned,
        ...(run.status === 'running' && owned && !this.active.has(run.runId) ? { possiblyInterrupted: true } : {}),
        createdAt,
        updatedAt,
        spentTokens: run.spentTokens,
      };
    });
    if (projection === 'tool') return { runs, ...(truncated ? { truncated: true } : {}) };
    const uiRows = runs.map(run => {
      const record = page.find(candidate => candidate.runId === run.runId)!;
      const events = this.journal.listEvents(run.runId, { types: 'all', reportItems: { limit: 0 }, limit: 4000 });
      const nodes = this.journal.listNodes(run.runId, { kinds: 'all', withResult: false, limit: 1000 });
      const actors = this.journal.listActors(run.runId, { withPersona: true });
      const index = indexEvents(events, this.defaultConcurrency);
      const subagents = projectSubagents(record, index, actors, nodes, this.liveQuestions(run.runId).map(question => ({ qid: question.qid, actor: question.actor })));
      const holes = rebuildHoles(this.snapshotSource(), record, index);
      const last = events.at(-1);
      return {
        ...run,
        ...(record.scriptHash === undefined ? {} : { scriptHash: record.scriptHash }),
        progress: {
          nodesObserved: nodes.length,
          nodesSettled: nodes.filter(node => node.status !== 'running').length,
          nodesRunning: nodes.filter(node => node.status === 'running').length,
          nodesFailed: nodes.filter(node => node.status === 'failed').length,
        },
        actorsSummary: subagents.slice(0, 6).map(subagent => ({ name: subagent.name ?? `${subagent.siteId}@${subagent.ordinal}`, state: subagent.state })),
        pendingQuestionCount: this.liveQuestions(run.runId).length,
        holeCount: holes.length,
        ...(last === undefined ? {} : { lastEvent: { type: last.event.type, at: last.timeCreated ?? 0 } }),
      };
    });
    return { cursor: this.sequence(), runs: uiRows, approvals: this.pendingApprovals(owner), ...(truncated ? { truncated: true } : {}) };
  }

  async reportItems(parent: Host, runId: string, artifactId: string) {
    this.runForProject(parent, runId);
    const items = this.journal.listArtifactReports(runId, artifactId, { limit: REPORT_ITEMS_LIMIT + 1 });
    const truncated = items.length > REPORT_ITEMS_LIMIT;
    return { items: truncated ? items.slice(0, REPORT_ITEMS_LIMIT) : items, ...(truncated ? { truncated: true as const } : {}) };
  }

  subscribePanel(peerId: string): string {
    const id = `dwfsub-${randomUUID()}`;
    this.panels.set(id, peerId);
    return id;
  }

  unsubscribePanel(id: string): void {
    this.panels.delete(id);
  }

  async stop(owner: string, id: string, reason: RunStopReasonName | { superseded: string } = 'user') {
    this.assertRun(owner, id);
    const stopped = await this.abortRun(id, reason);
    return { stopped };
  }

  async transcript(owner: string, id: string, actorId: string) {
    this.assertRun(owner, id);
    const actor = this.journal.listActors(id, { withPersona: true }).find(candidate => candidate.sessionId === actorId);
    if (actor === undefined) throw new Error('Actor does not belong to this workflow');
    const observation = await this.ctx.sessionQuery.observeSession(actorId, { projectionMode: 'none' });
    try {
      return { sessionId: actorId, events: observation.events.filter((event: any) => ['user/message', 'assistant/message', 'tool/call', 'tool/result', 'turn/end'].includes(event.type)) };
    } finally { observation[Symbol.dispose](); }
  }

  async artifact(owner: string, runId: string, id: string, version: number) {
    this.assertRun(owner, runId);
    const nodes = this.journal.listNodes(runId, { kinds: ['artifact'], withResult: true });
    const record = nodes.map(node => node.result as any).find(candidate => candidate?.id === id && candidate?.version === version);
    if (record?.uri?.startsWith('dsh-workflow-artifact:') !== true) throw new Error('Artifact content is unavailable');
    const file = record.uri.slice('dsh-workflow-artifact:'.length);
    if (!/^[a-f0-9]{64}(\.[A-Za-z0-9]+)?$/.test(file)) throw new Error('Invalid artifact identity');
    const bytes = await fs.readFile(path.join(this.home, 'dsh-workflow', 'artifacts', file));
    return { ...record, base64: bytes.toString('base64') };
  }

  // ——————————————————————————————— Eval snippet ———————————————————————————————

  snippet(parent: Host, input: EvalWorkflowSnippetInput, signal: AbortSignal, opts?: ServiceCallOptions): Promise<EvalWorkflowSnippetOutput>;
  snippet(parent: Host, script: string, signal: AbortSignal): Promise<EvalWorkflowSnippetOutput>;
  async snippet(parent: Host, input: EvalWorkflowSnippetInput | string, signal: AbortSignal, opts?: ServiceCallOptions): Promise<EvalWorkflowSnippetOutput> {
    const started = Date.now();
    this.reconcile(parent);
    const request: EvalWorkflowSnippetInput = typeof input === 'string' ? { code: input } : input;
    const hasCode = request.code !== undefined;
    const hasPath = request.path !== undefined;
    if (!hasCode && !hasPath) {
      return {
        ok: false,
        diagnostics: [{ code: 400, line: 1, column: 1, message: 'source-missing: No snippet source arrived. Pass `code` inline or `path` for a file holding it.' }],
        logs: [],
        response: 'No snippet source arrived. Pass `code` for the snippet inline, or `path` for a file holding it.',
        durationMs: Date.now() - started,
      };
    }
    if (hasCode && hasPath) {
      return {
        ok: false,
        diagnostics: [{ code: 400, line: 1, column: 1, message: 'source-conflict: Provide exactly one snippet source: `code` or `path`.' }],
        logs: [],
        response: 'Provide exactly one snippet source: `code` inline, or `path` for a file holding it. Passing both is ambiguous.',
        durationMs: Date.now() - started,
      };
    }
    let script: string;
    if (hasPath) {
      try { script = (await readWorkflowScriptFile(await this.cwd(parent), request.path!, { keepMetadata: true })).script; }
      catch (error) {
        return {
          ok: false,
          diagnostics: [{ code: 400, line: 1, column: 1, message: `source-unreadable: ${messageOf(error)}` }],
          logs: [], response: `The snippet file could not be read: ${messageOf(error)}`, durationMs: Date.now() - started,
        };
      }
    } else script = request.code!;
    const workflow = createWorkflowProgram(script, { facadeDts: SNIPPET_FACADE_DTS });
    const diagnostics = collectDiagnostics(workflow.program);
    if (diagnostics.length > 0) {
      return {
        ok: false,
        diagnostics,
        logs: [],
        response: ['The snippet has errors:', ...formatDiagnosticLines(diagnostics)].join('\n'),
        durationMs: Date.now() - started,
      };
    }
    const sites = collectSites(workflow);
    const worldRun = collectWorldRunCommands(workflow, sites);
    if (worldRun.diagnostics.length > 0) {
      return { ok: false, diagnostics: worldRun.diagnostics, logs: [], response: ['The snippet has errors:', ...formatDiagnosticLines(worldRun.diagnostics)].join('\n'), durationMs: Date.now() - started };
    }
    const policy = needsApproval('eval', { compileOk: true, hasWorldRun: worldRun.commands.length > 0 }, undefined, parent.id);
    if (policy.ask) {
      await this.authorize(parent, { operation: 'eval', input: request }, { script }, signal, {
        policy, opts, script, subject: { name: 'Snippet', script, graph: tryBoundGraph(script), maxConcurrency: 1, defaultConcurrency: 1 },
      });
    }
    signal.throwIfAborted();
    const timeoutMs = normalizeSnippetTimeout(request.timeoutMs);
    let timedOut = false;
    const controller = new AbortController();
    const timer = setTimeout(() => { timedOut = true; controller.abort(new Error('snippet timed out')); }, timeoutMs);
    const combined = AbortSignal.any([signal, controller.signal]);
    let logs: string[] = [];
    let logsTruncated = false;
    const transient = new SqliteJournal(':memory:');
    const evalRunId = `dwfeval-${randomUUID()}`;
    try {
      const compiled = compile(script);
      const cwd = await this.cwd(parent);
      const world = new World(this.ctx, parent, cwd, path.join(this.home, 'dsh-workflow', 'artifacts'), combined);
      const managed = startManagedRun({
        compilation: compiled, runId: evalRunId, scriptText: script, scriptHash: compiled.hash,
        caps: { maxConcurrency: 1 }, cwd, parentSessionId: parent.id, signal: combined,
        executor: new DshProgramExecutor(this.ctx, parent, cwd),
        makeDriver: () => ({
          journal: transient,
          emit: () => {},
          createActorSession: async () => { throw new Error('Agents are unavailable in snippets'); },
          startAsk: () => { throw new Error('Agents are unavailable in snippets'); },
          respondToSubmit: () => {},
          cancelAsk: () => {},
          executeWorldRead: (op: any, args: unknown[]) => world.read(op, args),
        }),
      });
      const settlement = await managed.settled;
      ({ logs, truncated: logsTruncated } = collectSnippetLogs(transient, evalRunId));
      if (settlement.status === 'completed') {
        const oversize = snippetArtifactOversize(settlement.artifact);
        if (oversize !== undefined) {
          return {
            ok: false, diagnostics: [], logs,
            response: `The snippet's return value serializes to ${oversize} bytes, over the cap of ${SNIPPET_MAX_ARTIFACT_BYTES} bytes. Return a summary and leave the full data to log().`,
            durationMs: Date.now() - started,
          };
        }
        const rendered = settlement.artifact === undefined
          ? 'The snippet completed without a return value.'
          : typeof settlement.artifact === 'string' ? settlement.artifact : JSON.stringify(settlement.artifact, null, 2);
        return { ok: true, diagnostics: [], logs, response: logsTruncated ? `${rendered}\n\n(logs truncated at ${SNIPPET_MAX_LOGS} entries)` : rendered, durationMs: Date.now() - started };
      }
      if (settlement.status === 'errored') {
        return { ok: false, diagnostics: [], logs, response: `The snippet failed: ${settlement.error.code}: ${settlement.error.message}`, durationMs: Date.now() - started };
      }
      return {
        ok: false, diagnostics: [], logs,
        response: timedOut
          ? `The snippet exceeded its ${timeoutMs}ms wall clock and was stopped.`
          : `The snippet was stopped (${settlement.reason})${settlement.error === undefined ? '' : `: ${settlement.error.message}`}.`,
        durationMs: Date.now() - started,
      };
    } catch (error) {
      try { ({ logs, truncated: logsTruncated } = collectSnippetLogs(transient, evalRunId)); } catch { /* journal already closed */ }
      return { ok: false, diagnostics: [], logs, response: `The snippet failed: ${messageOf(error)}`, durationMs: Date.now() - started };
    } finally {
      clearTimeout(timer);
      transient.close();
    }
  }

  // ——————————————————————————————— Save ———————————————————————————————

  async save(parent: Host, input: SaveWorkflowInput, signal: AbortSignal, opts?: ServiceCallOptions): Promise<SaveWorkflowOutput> {
    this.reconcile(parent);
    if (input.scope !== 'project' && input.scope !== 'global') throw new Error('`scope` is required: "project" or "global"');
    const hasScript = input.script !== undefined;
    const hasPath = input.script_path !== undefined;
    if (hasScript === hasPath) throw new Error('Provide exactly one script source: `script` inline, or `script_path` for the file holding it.');
    const cwd = await this.cwd(parent);
    const planned = await this.saved.plan(cwd, input.name, input.scope);
    let script: string;
    if (hasScript) {
      if (input.script!.trimStart().startsWith(SAVED_WORKFLOW_SENTINEL)) {
        return {
          ok: false,
          diagnostics: [{ code: 400, line: 1, column: 1, message: 'The `script` must be the workflow body only; it already starts with a `/* zcode-workflow` metadata block.' }],
          response: 'The `script` must be the workflow body only — it already starts with a `/* zcode-workflow` metadata block. Pass the metadata through `description` / `whenToUse` / `args`; the block is written for you.',
          name: input.name, scope: input.scope, path: planned.path,
        };
      }
      script = input.script!;
    } else {
      script = (await readWorkflowScriptFile(cwd, input.script_path!)).script;
    }
    const checked = analyzeSavedScript(script);
    if (!checked.ok) {
      return {
        ok: false,
        diagnostics: checked.diagnostics,
        response: ['The workflow script has errors:', ...formatDiagnosticLines(checked.diagnostics), '', 'NOTE: Nothing was saved — fix the errors above and call the tool again.'].join('\n'),
        name: input.name, scope: input.scope, path: planned.path,
      };
    }
    const policy = needsApproval('save', input, undefined, parent.id);
    if (policy.ask) {
      await this.authorize(parent, { operation: 'save', input }, { script }, signal, {
        policy, opts, script,
        subject: { name: input.name, script, maxConcurrency: this.defaultConcurrency, defaultConcurrency: this.defaultConcurrency },
        // 确认窗看到的就是将要写入的落点/覆盖/遮蔽事实，避免「批准的是 A、写的是 B」。
        extras: {
          path: describeScriptPath(cwd, planned.path),
          overwrite: planned.overwrite,
          ...(planned.shadowing === undefined ? {} : { shadowing: planned.shadowing }),
        },
      });
    }
    signal.throwIfAborted();
    const written = await this.saved.save(cwd, input.name, input.scope, {
      description: input.description,
      ...(input.whenToUse === undefined ? {} : { whenToUse: input.whenToUse }),
      ...(input.args === undefined ? {} : { args: input.args as any }),
    }, script, planned.overwrite);
    return {
      ok: true,
      diagnostics: [],
      response: `${written.overwritten ? 'Replaced' : 'Saved'} the ${input.scope === 'global' ? 'global ' : ''}workflow '${input.name}' at ${written.path}. Run it with CreateWorkflow using \`saved: { name: "${input.name}" }\`.`,
      name: input.name,
      scope: input.scope,
      path: written.path,
      ...(written.overwritten ? { overwritten: true } : {}),
    };
  }

  // ——————————————————————————————— 通知与关闭 ———————————————————————————————

  private notifyCompletion(parent: Host, runId: string) {
    void (async () => {
      try {
        const run = this.journal.getRun(runId);
        if (!run) return;
        const projection = await projectToolSnapshot(this.snapshotSource(), parent, run).catch(() => undefined);
        const summary = projection?.summary ?? `${run.status}${run.stopReason === undefined ? '' : ` (${run.stopReason})`}`;
        this.notify(parent, `Workflow ${runId} ${run.status}${run.stopReason === undefined ? '' : ` (${run.stopReason})`}. ${truncateText(summary, 1900)} Read GetWorkflowRun for reports, artifacts and usage.`);
      } catch (error) { this.ctx.logger?.warn?.(`Workflow ${runId} notice: ${String(error)}`); }
    })();
  }

  /**
   * 用户可见的通知：优先用 dsh 的 `createUserMessage`（身份/来源一致）；宿主没装那个包时
   * 退回同形对象（测试与最小宿主）。消息截到 2KB——完成摘要不是又一份报告。
   */
  notify(parent: Host, text: string): void {
    const content = [{ type: 'text', text: truncateText(text, 2048) }];
    const source = { kind: 'agent-message', form: 'relay', senderSessionId: parent?.id };
    void (async () => {
      try {
        let message: unknown;
        try {
          const llm: any = await import('@deepseek-ai/dsh-llm');
          if (typeof llm?.createUserMessage === 'function') message = llm.createUserMessage({ content, source });
        } catch { /* optional host package */ }
        if (message === undefined) message = { role: 'user', content, id: randomUUID(), source };
        parent.followup(message);
      } catch (error) { this.ctx.logger?.warn?.(`Workflow notice: ${String(error)}`); }
    })();
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    // host 审批的 reject 在 presentApprovalRequest 里映射成 cancelled：dsh 的 waterfall 不会悬挂。
    for (const approval of [...this.approvals.values()]) approval.reject(new Error('Workflow plugin unloaded'));
    this.approvals.clear();
    this.hostPending.clear();
    this.approvalPreviews.clear();
    for (const question of [...this.questions.values()]) question.reject(new Error('Workflow plugin unloaded'));
    this.questions.clear();
    for (const run of this.active.values()) run.controller.abort('interrupted');
    await Promise.allSettled([...this.active.values()].map(run => run.done));
    this.journal.close();
  }
}

// ——————————————————————————————— 自由函数 ———————————————————————————————

function normalizeOptions(value: ServiceCallOptions | string | boolean | undefined): ServiceCallOptions {
  if (typeof value === 'string') return { toolCallId: value };
  if (typeof value === 'boolean') return {};
  return value ?? {};
}

function runMetaPath(service: WorkflowService, runId: string): string | undefined {
  return service.journal.metadata<WorkflowMeta>(runId)?.scriptPath;
}

function runMetaLineOffset(service: WorkflowService, runId: string): number | undefined {
  return service.journal.metadata<WorkflowMeta>(runId)?.scriptLineOffset;
}

function rejectionKey(sessionId: string, runId: string, holeId: string): string {
  return `${sessionId}\u0000${runId}\u0000${holeId}`;
}

/** 会话级授权的唯一键：检查、port 的 allowed-session、approve 的 session 三处必须一致。 */
function sessionKey(owner: string, operation: string): string {
  return `${owner}:${operation}`;
}

/** hostPending 的键：有 callId 按工具调用定位，没有时按 owner+工具名 FIFO。 */
function hostPendingKey(owner: string, toolName: string, callId?: string): string {
  return callId !== undefined && callId !== '' ? `${toolName}:${callId}` : `${owner}:${toolName}`;
}

/** 审批预览的键：callId 在会话内唯一，owner 隔离不同会话。 */
function approvalPreviewKey(owner: string, callId: string): string {
  return `${owner}\u0000${callId}`;
}

function draftNameFromScript(script: string): string | undefined {
  try {
    const analysis = analyzeWorkflowScript(script);
    const phases = analysis.causality?.phases ?? [];
    for (const phase of phases as any[]) if (typeof phase.name === 'string' && phase.name.trim() !== '') return phase.name;
  } catch { /* draft naming is best effort */ }
  return undefined;
}

function compileFailureResponse(name: string, draftPath: string | undefined, cwd: string, diagnostics: readonly Diagnostic[], lineOffset = 0): string {
  const lines = [
    'The workflow script has errors:',
    ...diagnostics.map(diagnostic => `L${diagnostic.line + lineOffset}:C${diagnostic.column} ${diagnostic.message}`),
    '',
  ];
  if (draftPath !== undefined) lines.push(`The draft is saved at ${describeScriptPath(cwd, draftPath)}. Edit that file in place and call CreateWorkflow with \`path\` once it compiles.`);
  else lines.push('Fix the errors above and call CreateWorkflow again with the corrected script.');
  return lines.join('\n');
}

function fillCompileFailureResponse(
  holeId: string,
  runId: string,
  holeName: string,
  diagnostics: readonly (Diagnostic & { inFill: boolean })[],
  fillFile: string | undefined,
  draftPath: string | undefined,
  cwd: string,
  draftLineOffset = 0,
): string {
  const anchors = diagnostics.map(diagnostic => {
    const anchor = diagnostic.inFill ? fillFile : draftPath;
    const line = diagnostic.inFill ? diagnostic.line : diagnostic.line + draftLineOffset;
    const where = `L${line}:C${diagnostic.column}`;
    return `${anchor === undefined ? where : `${describeScriptPath(cwd, anchor)}:${where}`} ${diagnostic.message}`;
  });
  const lead = fillFile === undefined
    ? 'The fill could not be saved to a file; fix the body below and resubmit it inline.'
    : `The fill is saved at ${describeScriptPath(cwd, fillFile)}. Edit that file in place and resubmit with \`path\`.`;
  return [lead, 'The effective script does not compile:', ...anchors, '', `NOTE: Nothing was spliced or journaled — hole ${holeId} ("${holeName}") of run ${runId} is still waiting for its body.`].join('\n');
}
