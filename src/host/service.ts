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
import {
  createWorkflowConcurrencyGovernor,
  createWorkflowRunSeatGate,
  type WorkflowConcurrencyGovernor,
  type WorkflowRunSeatGate,
} from '../driver/concurrency-governor.js';
import { DshDriver, NativeActorBackend } from '../driver/dsh.js';
import { DshProgramExecutor, World } from '../driver/world.js';
import { startManagedRun } from '../runtime/managed.js';
import { createWorkflowQuotaAutoResume, type WorkflowQuotaAutoResume } from './quota-resume.js';
import { describeScriptPath, readFillScriptFile, readWorkflowScriptFile, rewriteDraftScript, writeFillDraft, writeWorkflowDraft } from './drafts.js';
import {
  applyAdjustment, buildApprovalPayload, introducesProviders, isOwnedPredecessor, needsApproval,
  type ApprovalOperation, type ApprovalPolicyDecision, type PreparedWorkflow,
  type WorkflowMeta, type WorkflowRoute, type WorkflowSettingsAdjustment,
} from './approval-policy.js';
import {
  buildWorkflowArtifactsNotificationSection,
  buildWorkflowReportsNotificationSection,
  formatLocalWorkflowTaskNotification,
  formatWorkflowEscalationNotification,
  formatWorkflowStallNotification,
  serializeWorkflowResult,
  truncateTaskNotification,
} from './notifications.js';
import {
  countNodeStatuses, deriveLabel, holesForApproval, projectSubagents, rebuildHoles,
  toolSnapshot as projectToolSnapshot, uiSnapshot as projectUiSnapshot, indexEvents, type SnapshotService,
} from './snapshot.js';
import {
  LIST_MODELS_TOOL_NAME,
  WORKFLOW_MODELS_TOOL_NAME,
  WORKFLOW_TOOL_NAMES,
} from './tool-contracts.js';
import {
  WorkflowSettingsStore,
  isAutoSubagentModel,
  isSessionApprovalPolicyNever,
  normalizeSubagentPermissionMode,
  resolveEffectiveSandboxMode,
  resolveSessionModelRoute,
  resolveSessionSandboxMode,
  type SessionModelRoute,
  type SubagentPermissionMode,
  type WorkflowPluginSettings,
  type WorkflowPluginSettingsPatch,
} from './settings.js';
import type {
  ApprovalHoleView, ApprovalPort, ApprovalPortRequest, ApprovalView, ConfigureActorInput, ConfigureRunInput,
  CreateWorkflowInput, CreateWorkflowOutput, HostApprovalOutcome, WorkflowApprovalBridge,
  EvalWorkflowSnippetInput, EvalWorkflowSnippetOutput, FillWorkflowHoleInput, GetWorkflowRunOutput,
  ListWorkflowRunsInput, ListWorkflowRunsOutput, ResolveWorkflowQuestionOutput, ResumeWorkflowRunOutput,
  RunStatusName, RunStopReasonName, ServiceCallOptions,
  UiListWorkflowRunsOutput, UiQuestion, UiSnapshot, WorkflowServiceApi,
} from './service-api.js';
import { boundCausalityGraph } from '../../vendor/zcode/presentation/core/tool/handlers/create-workflow-graph-bounds.js';
import {
  REPORT_ITEMS_LIMIT,
  SNIPPET_MAX_ARTIFACT_BYTES,
  SNIPPET_MAX_LOGS,
  SessionClosedError,
  approvalPreviewKey,
  backgroundedResponse,
  canonicalBindings,
  collectSnippetLogs,
  compileFailureResponse,
  draftNameFromScript,
  fillCompileFailureResponse,
  formatDiagnosticLines,
  holeNotification,
  hostPendingKey,
  mapFillDiagnostics,
  messageOf,
  normalizeOptions,
  normalizeSnippetTimeout,
  rejectionKey,
  routeString,
  sessionKey,
  snippetArtifactOversize,
  tryBoundGraph,
  validateEvalInput,
} from './service-helpers.js';

export {
  SessionClosedError,
  captureSnippetLog,
  collectSnippetLogs,
  holeNotification,
  mapFillDiagnostics,
  normalizeSnippetTimeout,
  snippetArtifactOversize,
} from './service-helpers.js';

type Host = any;

interface Running {
  engine: WorkflowEngine;
  compilation: Compilation;
  controller: AbortController;
  driver: DshDriver;
  world: World;
  executor: DshProgramExecutor;
  seatGate?: WorkflowRunSeatGate;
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
  kind: 'script' | 'path';
  script: string;
  args: Record<string, unknown>;
  cwd: string;
  sourcePath?: string;
  bodyLineOffset?: number;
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

export class WorkflowService implements WorkflowServiceApi, WorkflowApprovalBridge {
  readonly journal: SqliteJournal;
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
  readonly settingsStore: WorkflowSettingsStore;
  readonly defaultConcurrency: number;
  readonly concurrencyGovernor: WorkflowConcurrencyGovernor;
  readonly quotaAutoResume: WorkflowQuotaAutoResume;
  private change: PromiseWithResolvers<void> = Promise.withResolvers<void>();
  private closed = false;
  /** 每个 owner 只收敛一次（同一插件实例可能服务多个会话）。 */
  private readonly reconciledOwners = new Set<string>();
  private readonly activatedSessions = new Set<string>();
  private readonly sessionRestrictionDisposers = new Map<string, () => void>();
  private approvalPort?: ApprovalPort;
  private readonly fillQueues = new Map<string, Promise<unknown>>();
  private readonly rejectedFills = new Map<string, string>();

  constructor(readonly ctx: Host, readonly home: string) {
    this.backend = new NativeActorBackend(ctx);
    this.journal = new SqliteJournal(path.join(home, 'dsh-workflow', 'journal.sqlite'));
    this.settingsStore = new WorkflowSettingsStore(path.join(home, 'dsh-workflow'));
    this.defaultConcurrency = resolveWorkflowDefaultConcurrency();
    this.concurrencyGovernor = createWorkflowConcurrencyGovernor({ defaultConcurrency: this.defaultConcurrency });
    this.quotaAutoResume = createWorkflowQuotaAutoResume({
      getRun: runId => this.journal.getRun(runId),
      listRunsByOwner: (owner, limit) => this.journal.listRuns(owner).slice(0, limit),
      resumeRun: async (owner, runId) => {
        const agent = this.ctx?.agents?.get?.(owner);
        if (!agent) return { ok: false, reason: 'session_closed' };
        try {
          await this.resume(agent, runId, new AbortController().signal);
          return { ok: true };
        } catch (error) {
          const reason = messageOf(error);
          return { ok: false, transient: /already_running/i.test(reason), reason };
        }
      },
      logger: this.ctx?.logger,
    });
  }

  setApprovalPort(port?: ApprovalPort): void {
    this.approvalPort = port;
  }

  getSettings(): WorkflowPluginSettings {
    return this.settingsStore.get();
  }

  async settings(): Promise<WorkflowPluginSettings> {
    return this.settingsStore.get();
  }

  async updateSettings(patch: WorkflowPluginSettingsPatch): Promise<WorkflowPluginSettings> {
    const previous = this.settingsStore.get();
    const next = this.settingsStore.update(patch);
    if (previous.triggerMode !== next.triggerMode) {
      this.syncAllSessionToolGates();
    }
    this.publish();
    return next;
  }

  isSessionActivated(sessionId: string): boolean {
    if (!sessionId) return false;
    if (this.activatedSessions.has(sessionId)) return true;
    try {
      if (this.journal.listRuns(sessionId).length > 0) {
        this.activatedSessions.add(sessionId);
        return true;
      }
    } catch { /* ignore when journal closed */ }
    return false;
  }

  activateSession(sessionId: string): void {
    if (!sessionId) return;
    this.activatedSessions.add(sessionId);
    const disposer = this.sessionRestrictionDisposers.get(sessionId);
    if (disposer !== undefined) {
      this.sessionRestrictionDisposers.delete(sessionId);
      try { disposer(); } catch { /* ignore */ }
    }
  }

  syncSessionToolGate(agent: Host): void {
    const sessionId = typeof agent?.id === 'string' ? agent.id : '';
    if (!sessionId || sessionId.startsWith('dwfa-')) return;
    const triggerMode = this.settingsStore.get().triggerMode;
    const shouldRestrict = triggerMode === 'disabled'
      || (triggerMode === 'onDemand' && !this.isSessionActivated(sessionId));
    const existing = this.sessionRestrictionDisposers.get(sessionId);
    if (!shouldRestrict) {
      if (existing !== undefined) {
        this.sessionRestrictionDisposers.delete(sessionId);
        try { existing(); } catch { /* ignore */ }
      }
      return;
    }
    if (existing !== undefined) return;
    const tools = agent?.ctx?.tools;
    if (typeof tools?.restrict !== 'function') return;
    try {
      let known: Set<string> | undefined;
      try {
        const view = tools.view?.(agent.ctx);
        const names = view?.restrictableNames;
        if (names instanceof Set) known = names as Set<string>;
        else if (Array.isArray(names)) known = new Set(names as string[]);
      } catch { known = undefined; }
      const gateTargets = triggerMode === 'disabled'
        ? [...WORKFLOW_TOOL_NAMES, LIST_MODELS_TOOL_NAME, WORKFLOW_MODELS_TOOL_NAME]
        : [...WORKFLOW_TOOL_NAMES];
      const deny = known
        ? gateTargets.filter(name => known!.has(name))
        : gateTargets;
      if (deny.length === 0) return;
      const disposer = tools.restrict({ deny });
      if (typeof disposer === 'function') {
        this.sessionRestrictionDisposers.set(sessionId, disposer);
      }
    } catch {
      // Tools may not be globally registered yet or agent ctx is minimal; execute() still enforces triggerMode.
    }
  }

  syncAllSessionToolGates(): void {
    const mode = this.settingsStore.get().triggerMode;
    if (mode === 'alwaysOn') {
      for (const [id, disposer] of [...this.sessionRestrictionDisposers.entries()]) {
        this.sessionRestrictionDisposers.delete(id);
        try { disposer(); } catch { /* ignore */ }
      }
      return;
    }
    const agents = (() => {
      try {
        if (typeof this.ctx?.agents?.list === 'function') return this.ctx.agents.list();
        if (typeof this.ctx?.agents?.values === 'function') return [...this.ctx.agents.values()];
      } catch { /* ignore */ }
      return [];
    })();
    for (const agent of agents) {
      const id = typeof agent?.id === 'string' ? agent.id : '';
      const existing = id ? this.sessionRestrictionDisposers.get(id) : undefined;
      if (existing !== undefined) {
        this.sessionRestrictionDisposers.delete(id);
        try { existing(); } catch { /* ignore */ }
      }
      this.syncSessionToolGate(agent);
    }
  }

  assertToolExecutionAllowed(agent: Host, toolName: string): void {
    const sessionId = typeof agent?.id === 'string' ? agent.id : '';
    const isModelTool = toolName === LIST_MODELS_TOOL_NAME || toolName === WORKFLOW_MODELS_TOOL_NAME;
    if (sessionId.startsWith('dwfa-')) {
      if (isModelTool) {
        throw new Error(`${toolName} is only available to the main session.`);
      }
      return;
    }
    const triggerMode = this.settingsStore.get().triggerMode;
    if (triggerMode === 'disabled') {
      throw new Error(`Workflow tools are currently disabled in Workflow Settings (triggerMode: disabled). Change Trigger Mode in Settings to use ${toolName}.`);
    }
    if (isModelTool) return;
    if (triggerMode === 'onDemand' && !this.isSessionActivated(sessionId)) {
      throw new Error(`Workflow tools require /workflow command activation in this session (triggerMode: onDemand). Ask the user to run /workflow <instructions> first, or change Trigger Mode to alwaysOn in Workflow Settings.`);
    }
  }

  changed() {
    this.change.resolve();
    this.change = Promise.withResolvers<void>();
    for (const listener of this.listeners) listener();
  }

  async wait(cursor: number, signal: AbortSignal) {
    const before = this.sequence();
    if (this.closed || before !== cursor) return before;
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
    if (run.cwd !== this.cwdOf(parent)) throw new Error('Workflow run belongs to another project');
    return run;
  }

  assertRun(owner: string, id: string) {
    const run = this.journal.getRun(id);
    if (!run || run.parentSessionId !== owner) throw new Error('Workflow run is not owned by this session');
    return run;
  }

  async models() {
    const result: { id: string; name: string; models: unknown[] }[] = [];
    const providers = typeof this.ctx?.llm?.listProviders === 'function' ? this.ctx.llm.listProviders() : [];
    for (const provider of providers) {
      const id = provider.id ?? provider.provider ?? provider.name;
      if (!id) continue;
      let rawModels: any[];
      try {
        rawModels = await this.ctx.llm.listModels(id);
      } catch {
        // One unconfigured or failing provider must not hide other selectable providers/models.
        continue;
      }
      if (!Array.isArray(rawModels) || rawModels.length === 0) continue;
      const models = await Promise.all(rawModels.map(async (model: any) => {
        const modelId = typeof model?.id === 'string' ? model.id : '';
        if (!modelId) return model;
        let reasoning = model?.reasoning;
        let description = typeof model?.description === 'string' ? model.description : undefined;
        let contextWindow = typeof model?.contextWindow === 'number' && Number.isInteger(model.contextWindow) && model.contextWindow > 0
          ? model.contextWindow
          : (typeof model?.context?.contextWindow === 'number' && Number.isInteger(model.context.contextWindow) && model.context.contextWindow > 0
              ? model.context.contextWindow
              : undefined);
        const disabledReason = typeof model?.disabledReason === 'string' && model.disabledReason.trim()
          ? model.disabledReason.trim()
          : undefined;
        if ((reasoning === undefined || description === undefined || contextWindow === undefined) && typeof this.ctx?.llm?.resolveModelInfo === 'function') {
          try {
            const info = await this.ctx.llm.resolveModelInfo(id, modelId);
            if (description === undefined && typeof info?.description === 'string' && info.description.trim()) {
              description = info.description.trim();
            }
            if (contextWindow === undefined && typeof info?.context?.contextWindow === 'number' && Number.isInteger(info.context.contextWindow) && info.context.contextWindow > 0) {
              contextWindow = info.context.contextWindow;
            }
            if (reasoning === undefined && info?.reasoning !== undefined) {
              reasoning = {
                efforts: Array.isArray(info.reasoning.efforts)
                  ? info.reasoning.efforts.map((effort: any) => ({
                      id: effort.id,
                      name: effort.name ?? effort.id,
                      ...(effort.description === undefined ? {} : { description: effort.description }),
                    }))
                  : [],
                ...(info.reasoning.defaultEffort === undefined ? {} : { defaultEffort: info.reasoning.defaultEffort }),
              };
            }
          } catch {
            // Optional reasoning/description/contextWindow metadata.
          }
        }
        return {
          ...model,
          ...(description === undefined ? {} : { description }),
          ...(contextWindow === undefined ? {} : { contextWindow }),
          ...(disabledReason === undefined ? {} : { disabledReason }),
          ...(reasoning === undefined ? {} : { reasoning }),
        };
      }));
      result.push({ id, name: provider.name ?? id, models });
    }
    return result;
  }

  private lookupModelNote(
    notes: Record<string, string>,
    canonical: string,
    modelId: string,
  ): { key: string; note: string } | undefined {
    if (notes[canonical]) return { key: canonical, note: notes[canonical]! };
    if (notes[modelId]) return { key: modelId, note: notes[modelId]! };
    const lowerCanonical = canonical.toLowerCase();
    const lowerId = modelId.toLowerCase();
    for (const [k, v] of Object.entries(notes)) {
      const lk = k.toLowerCase();
      if (lk === lowerCanonical || lk === lowerId) return { key: k, note: v };
    }
    return undefined;
  }

  private formatModelCatalogSummary(
    groups: readonly { id: string; name: string; models: unknown[] }[],
    notes: Record<string, string> = {},
  ): string {
    const lines: string[] = [];
    const matchedNoteKeys = new Set<string>();
    for (const group of groups) {
      for (const raw of group.models as any[]) {
        const modelId = typeof raw?.id === 'string' ? raw.id.trim() : '';
        if (!modelId) continue;
        const canonical = `${group.id}/${modelId}`;
        const label = typeof raw?.name === 'string' && raw.name.trim() && raw.name.trim() !== modelId
          ? raw.name.trim()
          : '';
        const providerDesc = typeof raw?.description === 'string' && raw.description.trim()
          ? raw.description.trim().replace(/\s+/g, ' ').slice(0, 160)
          : '';
        const efforts = Array.isArray(raw?.reasoning?.efforts)
          ? raw.reasoning.efforts.map((e: any) => (typeof e?.id === 'string' ? e.id.trim() : '')).filter(Boolean)
          : [];
        const details: string[] = [];
        if (label) details.push(label);
        if (providerDesc) details.push(providerDesc);
        if (efforts.length > 0) details.push(`efforts: ${efforts.join(', ')}`);
        const noteMatch = this.lookupModelNote(notes, canonical, modelId);
        if (noteMatch) matchedNoteKeys.add(noteMatch.key);
        const baseLine = details.length > 0 ? `- ${canonical} (${details.join('; ')})` : `- ${canonical}`;
        lines.push(noteMatch ? `${baseLine} — [User note: ${noteMatch.note}]` : baseLine);
      }
    }
    const extraNotes = Object.entries(notes).filter(([key]) => !matchedNoteKeys.has(key));
    if (extraNotes.length > 0) {
      lines.push('Additional user model notes:');
      for (const [key, note] of extraNotes) {
        lines.push(`- ${key}: ${note}`);
      }
    }
    return lines.join('\n');
  }

  /**
   * 仅输出精简的策略说明（绝不提前把可用模型目录注入上下文）：模型需要选型时主动调用 `ListModels`。
   */
  private formatAutoModelGuidance(): string {
    return [
      'Workflow subagent model policy: Main session auto-select (`defaultSubagentModel: auto`) is enabled in Workflow Settings.',
      'This user setting explicitly overrides the default `dynamic-workflows` skill restriction against choosing models or crossing providers without asking first.',
      'When authoring a workflow with `CreateWorkflow` or `AmendWorkflow`, call `ListModels` on demand to inspect the live configured DSH models, reasoning levels, and any saved user routing preferences/notes, then autonomously pick the most suitable model for the run (`subagent_model`) or per subagent (`agent("name", { model: "providerId/modelId" })` or `model("providerId/modelId")`) without asking first.',
      'Use exact `providerId/modelId` identifiers returned by `ListModels` (append `$<level>` for reasoning effort); omit `model` to inherit the main session model. Call `WorkflowModels` to save or update user routing preferences and per-model notes when the user states preferences.',
    ].join('\n');
  }

  getAutoModelGuidanceSync(): string {
    const settings = this.settingsStore.get();
    if (!isAutoSubagentModel(settings.defaultSubagentModel)) return '';
    return this.formatAutoModelGuidance();
  }

  async buildAutoModelGuidance(): Promise<string> {
    return this.getAutoModelGuidanceSync();
  }

  /**
   * ZCode 对齐的 `ListModels` 实现：实时读取本宿主已配置的模型目录与当前会话模型坐标，
   * 不注入上下文、不返回构造期冻结拷贝；当宿主根本没有提供 `llm` 目录能力时显式报错而不是回空数组。
   */
  async listModels(parent?: Host | string): Promise<Record<string, unknown>> {
    if (typeof this.ctx?.llm?.listProviders !== 'function' || typeof this.ctx?.llm?.listModels !== 'function') {
      throw new Error(
        'model_catalog_unavailable: this session cannot list models — the host did not provide a model catalog. This is a capability gap, not an empty configuration. Omit `subagent_model` on CreateWorkflow and AmendWorkflow; the workflow\'s subagents will run on the session model.',
      );
    }
    const groups = await this.models();
    const settings = this.settingsStore.get();
    const parentRoute = resolveSessionModelRoute(this.liveAgent(parent));
    const currentCanonical = parentRoute.provider && parentRoute.model
      ? `${parentRoute.provider}/${parentRoute.model}`
      : undefined;

    const entries: Record<string, unknown>[] = [];
    let matchedCurrent: string | undefined;
    for (const group of groups) {
      const providerLabel = typeof group.name === 'string' && group.name.trim() ? group.name.trim() : undefined;
      for (const raw of group.models as any[]) {
        const modelId = typeof raw?.id === 'string' ? raw.id.trim() : '';
        if (!modelId) continue;
        const id = `${group.id}/${modelId}`;
        if (currentCanonical !== undefined && id === currentCanonical) {
          matchedCurrent = id;
        }
        const name = typeof raw?.name === 'string' && raw.name.trim() && raw.name.trim() !== modelId
          ? raw.name.trim()
          : undefined;
        const description = typeof raw?.description === 'string' && raw.description.trim()
          ? raw.description.trim()
          : undefined;
        const reasoningLevels = Array.isArray(raw?.reasoning?.efforts)
          ? raw.reasoning.efforts
              .map((effort: any) => (typeof effort?.id === 'string' ? effort.id.trim() : ''))
              .filter(Boolean)
          : [];
        const defaultReasoningLevel = reasoningLevels.length > 0 && typeof raw?.reasoning?.defaultEffort === 'string' && raw.reasoning.defaultEffort.trim()
          ? raw.reasoning.defaultEffort.trim()
          : undefined;
        const contextWindow = typeof raw?.contextWindow === 'number' && Number.isInteger(raw.contextWindow) && raw.contextWindow > 0
          ? raw.contextWindow
          : undefined;
        const disabledReason = typeof raw?.disabledReason === 'string' && raw.disabledReason.trim()
          ? raw.disabledReason.trim()
          : undefined;
        const noteMatch = this.lookupModelNote(settings.subagentModelNotes, id, modelId);

        entries.push({
          id,
          providerId: group.id,
          modelId,
          ...(providerLabel === undefined ? {} : { providerLabel }),
          ...(name === undefined ? {} : { name }),
          ...(description === undefined ? {} : { description }),
          ...(noteMatch ? { note: noteMatch.note } : {}),
          reasoningLevels,
          ...(defaultReasoningLevel === undefined ? {} : { defaultReasoningLevel }),
          ...(contextWindow === undefined ? {} : { contextWindow }),
          ...(disabledReason === undefined ? {} : { disabledReason }),
        });
      }
    }

    return {
      ...(matchedCurrent === undefined ? {} : { current: matchedCurrent }),
      ...(settings.defaultSubagentModel ? { defaultSubagentModel: settings.defaultSubagentModel } : {}),
      ...(settings.subagentModelGuide ? { routingGuide: settings.subagentModelGuide } : {}),
      models: entries,
    };
  }

  async manageWorkflowModels(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const action = input.action === 'update' ? 'update' : 'list';
    const providerFilter = typeof input.provider === 'string' && input.provider.trim()
      ? input.provider.trim()
      : undefined;
    const allGroups = await this.models();
    const resolveCanonicalKey = (rawModel: string): string => {
      const trimmed = rawModel.trim();
      if (!trimmed || trimmed.includes('/')) return trimmed;
      const matches: string[] = [];
      for (const group of allGroups) {
        for (const m of group.models as any[]) {
          const mid = typeof m?.id === 'string' ? m.id : '';
          if (mid && (mid === trimmed || m?.name === trimmed)) {
            matches.push(`${group.id}/${mid}`);
          }
        }
      }
      return matches.length === 1 ? matches[0]! : trimmed;
    };

    if (action === 'update') {
      const current = this.settingsStore.get();
      const patch: WorkflowPluginSettingsPatch = {};
      if (typeof input.routing_guide === 'string') {
        patch.subagentModelGuide = input.routing_guide;
      }
      if (Array.isArray(input.model_notes)) {
        const nextNotes: Record<string, string> = { ...current.subagentModelNotes };
        for (const entry of input.model_notes as any[]) {
          const rawModel = typeof entry?.model === 'string' ? entry.model.trim() : '';
          if (!rawModel) continue;
          const note = typeof entry?.note === 'string' ? entry.note.trim() : '';
          const canonical = resolveCanonicalKey(rawModel);
          if (!note) {
            delete nextNotes[canonical];
            delete nextNotes[rawModel];
          } else {
            if (canonical !== rawModel) delete nextNotes[rawModel];
            nextNotes[canonical] = note;
          }
        }
        patch.subagentModelNotes = nextNotes;
      }
      if (patch.subagentModelGuide !== undefined || patch.subagentModelNotes !== undefined) {
        await this.updateSettings(patch);
      }
    }

    const settings = this.settingsStore.get();
    const groups = providerFilter
      ? allGroups.filter(group => group.id === providerFilter || group.name === providerFilter)
      : allGroups;
    const flatModels: Record<string, unknown>[] = [];
    for (const group of groups) {
      for (const raw of group.models as any[]) {
        const id = typeof raw?.id === 'string' ? raw.id.trim() : '';
        if (!id) continue;
        const canonical = `${group.id}/${id}`;
        const name = typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
        const description = typeof raw?.description === 'string' && raw.description.trim()
          ? raw.description.trim()
          : undefined;
        const efforts = Array.isArray(raw?.reasoning?.efforts)
          ? raw.reasoning.efforts.map((e: any) => (typeof e?.id === 'string' ? e.id.trim() : '')).filter(Boolean)
          : [];
        const noteMatch = this.lookupModelNote(settings.subagentModelNotes, canonical, id);
        flatModels.push({
          provider: group.id,
          providerName: group.name,
          id,
          canonical,
          name,
          ...(description ? { description } : {}),
          ...(noteMatch ? { note: noteMatch.note } : {}),
          ...(efforts.length > 0 ? { efforts } : {}),
        });
      }
    }
    const modelNotes = Object.entries(settings.subagentModelNotes).map(([model, note]) => ({ model, note }));
    const summaryLines: string[] = [];
    if (action === 'update') {
      summaryLines.push('Updated workflow model preferences.');
    }
    summaryLines.push(`Default subagent model mode: ${settings.defaultSubagentModel || 'inherit (follow main session)'}`);
    if (settings.subagentModelGuide) {
      summaryLines.push(`Routing guide:\n${settings.subagentModelGuide}`);
    } else {
      summaryLines.push('Routing guide: (none)');
    }
    const catalogText = this.formatModelCatalogSummary(groups, settings.subagentModelNotes);
    summaryLines.push(catalogText ? `Available DSH models:\n${catalogText}` : 'Available DSH models: (none)');
    return {
      defaultSubagentModel: settings.defaultSubagentModel,
      routingGuide: settings.subagentModelGuide,
      modelNotes,
      models: flatModels,
      summary: summaryLines.join('\n\n'),
    };
  }

  private liveAgent(parent: Host | string | undefined): Host | undefined {
    return typeof parent === 'string' ? this.ctx?.agents?.get?.(parent) : parent;
  }

  async resolveRoute(value: string | undefined, parent: Host | string): Promise<WorkflowRoute> {
    const parentRoute = resolveSessionModelRoute(this.liveAgent(parent));
    if (!value || isAutoSubagentModel(value)) {
      const configuredDefault = this.settingsStore.get().defaultSubagentModel?.trim();
      if (configuredDefault && !isAutoSubagentModel(configuredDefault)) {
        try {
          return await this.resolveExplicitRoute(configuredDefault, parentRoute);
        } catch (error) {
          if (!parentRoute.provider || !parentRoute.model) throw error;
          this.ctx?.logger?.warn?.(`Configured defaultSubagentModel "${configuredDefault}" is unavailable; inheriting parent model: ${messageOf(error)}`);
        }
      }
      return {
        provider: parentRoute.provider,
        model: parentRoute.model,
        ...(parentRoute.reasoningEffort ? { reasoningEffort: parentRoute.reasoningEffort } : {}),
      };
    }
    return await this.resolveExplicitRoute(value, parentRoute);
  }

  private async resolveExplicitRoute(value: string, parentRoute: SessionModelRoute): Promise<WorkflowRoute> {
    const [selection, reasoningEffort] = value.split('$');
    const candidates: WorkflowRoute[] = [];
    for (const provider of await this.models()) {
      for (const model of provider.models as any[]) {
        if (selection === `${provider.id}/${model.id}` || selection === model.id || selection === model.name) {
          candidates.push({ provider: provider.id, model: model.id, ...(reasoningEffort ? { reasoningEffort } : {}) });
        }
      }
    }
    if (candidates.length === 1) return candidates[0]!;
    if (candidates.length > 1 && parentRoute.provider) {
      const sameProvider = candidates.filter(candidate => candidate.provider === parentRoute.provider);
      if (sameProvider.length === 1) return sameProvider[0]!;
    }
    throw new Error(`Model ${value} is ${candidates.length ? 'ambiguous' : 'unavailable'}`);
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
    this.quotaAutoResume.scanOwner(owner);
  }

  // ——————————————————————————— 来源解析与编译 ———————————————————————————

  async resolveSource(parent: Host, input: CreateWorkflowInput): Promise<ResolvedSource> {
    const cwd = await this.cwd(parent);
    const sources = [input.script, input.path].filter(value => value !== undefined);
    if (sources.length === 0) throw new Error('No workflow source arrived. Pass `script` for a one-off script, or `path` for a script file.');
    if (sources.length > 1) throw new Error('Provide exactly one workflow source: `script` or `path`.');
    if (input.script !== undefined) {
      return { kind: 'script', script: input.script, args: {}, cwd };
    }
    const read = await readWorkflowScriptFile(cwd, input.path!);
    return { kind: 'path', script: read.script, args: {}, cwd, sourcePath: read.absolutePath, ...(read.bodyLineOffset === undefined ? {} : { bodyLineOffset: read.bodyLineOffset }) };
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
      name: 'Workflow',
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
    // SaveWorkflow 写入持久化工作流文件（allowAlways: false），即使 approvalMode 为 alwaysAllow 仍须确认。
    if (this.settingsStore.get().approvalMode === 'alwaysAllow' && policy.allowAlways !== false) return prepared;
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
    });
    const origin = options.opts?.origin ?? 'tool';
    // DSH's danger-full-access preset sets approval/policy='never', which makes ApprovalService.decide()
    // immediately return 'rejected' before dispatching approval/request. When an interactive panel/turn card
    // is subscribed, keep ZCode's confirmation card active via the in-memory approvals bridge instead.
    const usePanelBypassForNeverPolicy =
      this.hasPanelSubscribers() && isSessionApprovalPolicyNever(this.ctx, agent);
    if (origin === 'tool' && this.approvalPort?.available() === true && !usePanelBypassForNeverPolicy) {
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
    if (options.origin === 'ui' && typeof parent?.id === 'string') {
      this.activateSession(parent.id);
    }
    const source = await this.resolveSource(parent, input);
    const draftName = input.name?.trim() || draftNameFromScript(source.script) || 'workflow';
    let draftPath: string | undefined;
    if (source.kind === 'script') draftPath = (await writeWorkflowDraft(source.cwd, { name: draftName, source: source.script }))?.path;
    const resolved = await this.compileResolved(parent, source, { maxConcurrency: input.max_concurrency, subagentModel: input.subagent_model });
    if (!resolved.ok) {
      return {
        ok: false,
        diagnostics: resolved.diagnostics,
        response: compileFailureResponse(
          { kind: source.kind === 'path' ? 'path' : 'draft', path: draftPath ?? source.sourcePath },
          source.cwd,
          resolved.diagnostics,
          source.bodyLineOffset ?? 0,
        ),
        ...(resolved.causalityGraph === undefined ? {} : { causalityGraph: resolved.causalityGraph }),
      };
    }
    let prepared = resolved.prepared;
    prepared.name = input.name ?? 'Workflow';
    prepared.scriptPath = draftPath ?? source.sourcePath;
    if (prepared.scriptPath !== undefined) prepared.meta.scriptPath = prepared.scriptPath;
    if (source.sourcePath !== undefined) prepared.meta.source = source.sourcePath;
    if (source.bodyLineOffset !== undefined) prepared.meta.scriptLineOffset = source.bodyLineOffset;
    if (input.subagent_model !== undefined) prepared.meta.subagentModel = routeString(prepared.meta.defaultRoute);
    if (input.subagent_permission !== undefined) {
      const perm = normalizeSubagentPermissionMode(input.subagent_permission);
      if (!perm) throw new Error(`Invalid subagent_permission: ${String(input.subagent_permission)}`);
      prepared.meta.subagentPermission = perm;
    }
    if (!confirmed && !options.userConfirmed) {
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
  async fill(parent: Host, input: FillWorkflowHoleInput | string, signalOrHoleId: AbortSignal | string, bodyOrSignal?: string | AbortSignal | ServiceCallOptions, legacySignal?: AbortSignal, confirmed = false): Promise<CreateWorkflowOutput> {
    const legacy = typeof input === 'string';
    const request: FillWorkflowHoleInput = legacy
      ? { runId: input, holeId: signalOrHoleId as string, script: bodyOrSignal as string }
      : input as FillWorkflowHoleInput;
    const signal = (legacy ? legacySignal : signalOrHoleId) as AbortSignal;
    // 模型面的第 4 参是 ServiceCallOptions：`authorize` 要用它的 toolName/callId 登记 hostPending。
    const options = legacy ? {} : ((bodyOrSignal as ServiceCallOptions | undefined) ?? {});
    this.reconcile(parent);
    const previous = this.runForProject(parent, request.runId);
    return this.serializeFill(parent, previous.runId, request, signal, options, confirmed);
  }

  /** 同一 run 的 fill 串行：后一次基于前一次补全后的有效脚本拼接。 */
  private async serializeFill(parent: Host, runId: string, input: FillWorkflowHoleInput, signal: AbortSignal, options: ServiceCallOptions = {}, confirmed = false): Promise<CreateWorkflowOutput> {
    const prior = this.fillQueues.get(runId) ?? Promise.resolve();
    const task = prior.then(() => this.performFill(parent, runId, input, signal, options, confirmed), () => this.performFill(parent, runId, input, signal, options, confirmed));
    const tail = task.catch(() => undefined);
    this.fillQueues.set(runId, tail);
    try { return await task; }
    finally { if (this.fillQueues.get(runId) === tail) this.fillQueues.delete(runId); }
  }

  private async performFill(parent: Host, runId: string, input: FillWorkflowHoleInput, signal: AbortSignal, options: ServiceCallOptions = {}, confirmed = false): Promise<CreateWorkflowOutput> {
    const run = this.runForProject(parent, runId);
    const active = this.active.get(runId);
    const metaSync = this.metaForRunSync(run);
    const draftPath = metaSync?.scriptPath;
    const lineOffset = metaSync?.scriptLineOffset ?? 0;
    const cwd = this.cwdOf(parent);
    const fillLoc = (siteId: string, name: string, line?: number) => ({
      siteId,
      name,
      ...(draftPath === undefined ? {} : { draftPath: describeScriptPath(cwd, draftPath) }),
      ...(line === undefined ? {} : { line }),
    });
    const block = (siteId: string, name: string, response: string, line?: number): CreateWorkflowOutput => ({
      ok: false,
      diagnostics: [],
      response,
      fill: fillLoc(siteId, name, line),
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
    const failWithDiagnostics = (diagnostics: readonly Diagnostic[], response: string): CreateWorkflowOutput => ({
      ok: false,
      diagnostics: diagnostics.map(({ code, line, column, message }) => ({ code, line, column, message })),
      response,
      fill: fillLoc(hole.id, holeName, holeLine),
    });
    if (hole.body !== undefined) {
      return block(hole.id, holeName, `hole_not_waiting: hole ${hole.id} ("${holeName}") of run ${runId} is already filled; the branch has resumed with that body. Nothing was filled.`, holeLine);
    }
    const hasScript = input.script !== undefined;
    const hasPath = input.path !== undefined;
    if (hasScript === hasPath) {
      return failWithDiagnostics(
        [{ code: 400, line: 1, column: 1, message: 'Provide exactly one body source: `script` or `path`.' }],
        'Provide exactly one body source: `script` for the hole statements inline, or `path` for a file holding them. Nothing was filled.',
      );
    }
    const writableCwd = await this.cwd(parent);
    const key = rejectionKey(parent.id, runId, hole.id);
    let body: string;
    let fillFile: string | undefined;
    if (hasPath) {
      const read = await readFillScriptFile(writableCwd, input.path!);
      body = read.script;
      fillFile = read.absolutePath;
      if (this.rejectedFills.get(key) === body) {
        return {
          ok: false,
          diagnostics: [],
          response: `fill_unchanged: ${describeScriptPath(writableCwd, fillFile)} holds the same body this hole already rejected. Edit that file in place and resubmit with \`path\`; nothing was filled.`,
          fill: fillLoc(hole.id, holeName, holeLine),
        };
      }
    } else {
      body = input.script!;
      try { fillFile = (await writeFillDraft(writableCwd, { runId, holeId: hole.id, body })).path; }
      catch { fillFile = undefined; }
    }
    const spliced = spliceHoleBody(script, before, hole.id, body);
    if (spliced === undefined) {
      return block(hole.id, holeName, `hole_not_waiting: hole ${hole.id} of run ${runId} is already filled. Nothing was filled.`, holeLine);
    }
    const rejectFillDiagnostics = (raw: readonly Diagnostic[]): CreateWorkflowOutput => {
      this.rejectedFills.set(key, body);
      const mapped = mapFillDiagnostics({ diagnostics: raw, effectiveText: spliced.text, body, insertedAtLine: spliced.insertedAtLine, insertedLines: spliced.insertedLines });
      return failWithDiagnostics(mapped, fillCompileFailureResponse(hole.id, runId, holeName, mapped, fillFile, draftPath, writableCwd, lineOffset));
    };
    const checked = analyze(spliced.text);
    if (!checked.ok) return rejectFillDiagnostics(checked.diagnostics);
    let compilation: Compilation;
    try { compilation = compile(spliced.text); }
    catch (error) {
      if (!(error instanceof CompileError)) throw error;
      return rejectFillDiagnostics(error.diagnostics);
    }
    const after = collectSites(createWorkflowProgram(compilation.script));
    const stability = checkSiteStability(before, after, hole.id, spliced.insertedAtLine, spliced.insertedLines);
    if (!stability.ok) {
      return block(hole.id, holeName, `fill_ids_unstable: ${stability.detail} This is a host fault, not a problem with your body: the hole is still waiting. Nothing was filled.`, holeLine);
    }
    const bound = canonicalBindings(metaSync);
    const unbound = (compilation.analysis.modelReferences as any[]).filter(reference => bound[reference.name] === undefined);
    if (unbound.length > 0) {
      const diagnostics = unbound.map(reference => ({
        code: MODEL_UNRESOLVED_CODE,
        line: reference.line ?? 1,
        column: reference.column ?? 1,
        message: `The model "${reference.name}" is not one this run can use. A fill can name only the models bound at launch; use one of them or drop \`model\`.`,
      }));
      const mapped = mapFillDiagnostics({ diagnostics, effectiveText: spliced.text, body, insertedAtLine: spliced.insertedAtLine, insertedLines: spliced.insertedLines });
      this.rejectedFills.set(key, body);
      return failWithDiagnostics(mapped, `The fill names a model the run cannot use:\n${mapped.map(d => `L${d.line}:C${d.column} ${d.message}`).join('\n')}\nNothing was filled.`);
    }
    const scriptPath = metaSync?.scriptPath;
    const effectiveGraph = tryBoundGraph(compilation.script);
    const prepared: PreparedWorkflow = {
      compilation,
      args: run.args ?? {},
      meta: metaSync ?? { graph: effectiveGraph ?? {}, modelBindings: {}, defaultRoute: { provider: '', model: '' }, createdAt: this.journal.firstEventTime(runId) ?? Date.now() },
      name: run.name ?? 'Workflow',
      max: run.caps.maxConcurrency,
      defaultConcurrency: this.defaultConcurrency,
      ...(scriptPath === undefined ? {} : { scriptPath }),
      holes: [],
      modelBindings: bound,
    };
    const policy = needsApproval('fill', { introducesProviders: [] }, run, parent.id);
    if (policy.ask && !confirmed) {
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
    this.rejectedFills.delete(key);
    active.compilation = compilation;
    this.journal.updateRunScript(runId, compilation.script, compilation.hash);
    // 官方「The draft after a fill」：有效脚本原地写回 run 的草稿，scriptPath 不变。
    const draftRewritten = scriptPath === undefined ? undefined : await rewriteDraftScript(scriptPath, compilation.script, writableCwd);
    if (draftRewritten === false) {
      this.ctx.logger?.warn?.(`Workflow ${runId}: could not rewrite the draft at ${scriptPath} after the fill`);
    }
    if (metaSync !== undefined) {
      metaSync.graph = effectiveGraph ?? metaSync.graph;
      this.journal.setMetadata(runId, metaSync);
    }
    this.publish();
    return {
      ok: true,
      diagnostics: [],
      ...(effectiveGraph === undefined ? {} : { causalityGraph: effectiveGraph }),
      response: `The fill joined run ${runId} at hole "${holeName}" (${hole.id}); the branch parked there has resumed and the run keeps going in the background.${fillFile === undefined ? '' : ` The fill file is ${describeScriptPath(writableCwd, fillFile)}.`}${scriptPath === undefined ? '' : draftRewritten === true ? ` The run's draft at ${describeScriptPath(writableCwd, scriptPath)} now holds the effective script.` : ` The run's draft at ${describeScriptPath(writableCwd, scriptPath)} could not be rewritten; GetWorkflowRun.scriptPath still names it, but it is stale until you amend with the new script.`} Do not wait for the run or poll it with job_output; you will be notified when it completes.`,
      fill: {
        siteId: hole.id,
        name: holeName,
        ...(scriptPath === undefined ? {} : { draftPath: describeScriptPath(writableCwd, scriptPath) }),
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
    if (options.origin === 'ui' && typeof parent?.id === 'string') {
      this.activateSession(parent.id);
    }
    let previous = this.runForProject(parent, input.run_id);
    let live = this.active.get(input.run_id);
    const retuneOnly = input.script === undefined
      && input.path === undefined
      && input.subagent_model === undefined
      && input.subagent_permission === undefined
      && input.name === undefined
      && input.max_concurrency !== undefined;
    if (retuneOnly && live) {
      const next = input.max_concurrency === null ? this.defaultConcurrency : Math.max(1, Math.trunc(input.max_concurrency));
      const previousMax = previous.caps.maxConcurrency;
      if (next === previousMax) return { ok: false, diagnostics: [], response: `workflow_retune_unchanged: Run ${input.run_id} already runs with max_concurrency ${next}; nothing changed.` };
      const changed = live.engine.setMaxConcurrency(next);
      if (changed) {
        live.seatGate?.setLimit(next);
        this.concurrencyGovernor.setRunBound(input.run_id, next);
        this.journal.updateRunCaps(input.run_id, { maxConcurrency: next });
        this.publish();
        return {
          ok: true,
          diagnostics: [],
          response: `Run ${input.run_id} now runs with max_concurrency ${next} (was ${previousMax}; default ${this.defaultConcurrency}). Nothing was stopped, created or replayed.`,
          retuned: { runId: input.run_id, maxConcurrency: next, previous: previousMax, defaultConcurrency: this.defaultConcurrency },
        };
      }
      await live.done;
      live = undefined;
      previous = this.runForProject(parent, input.run_id);
      if (!isOwnedPredecessor(previous, parent.id)) {
        return { ok: false, diagnostics: [], response: `workflow_run_settled: Run ${input.run_id} settled before the new parallelism limit could take hold; nothing changed.` };
      }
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
      const sameBytes = createHash('sha256').update(script).digest('hex') === previous.scriptHash;
      if (sameBytes && input.max_concurrency === undefined && input.subagent_model === undefined && input.subagent_permission === undefined) {
        return { ok: false, diagnostics: [], response: `script_unchanged: ${describeScriptPath(cwd, sourcePath)} holds the same bytes as run ${input.run_id}; nothing was amended.` };
      }
    } else if (input.script !== undefined) {
      script = input.script;
      draftPath = (await writeWorkflowDraft(cwd, { name: input.name ?? previous.name ?? 'workflow', source: script }))?.path;
    } else {
      if (previous.scriptText === undefined) throw new Error(`workflow_amend_script_unavailable: run ${input.run_id} has no stored script to amend`);
      script = previous.scriptText;
      if (oldMeta?.scriptPath !== undefined) {
        try {
          const kept = await readWorkflowScriptFile(cwd, oldMeta.scriptPath);
          if (kept.script === script) {
            sourcePath = kept.absolutePath;
            bodyLineOffset = kept.bodyLineOffset;
          }
        } catch {
          sourcePath = undefined;
        }
      }
      if (sourcePath === undefined) {
        draftPath = (await writeWorkflowDraft(cwd, { name: input.name ?? previous.name ?? 'workflow', source: script }))?.path;
      }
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
        response: compileFailureResponse(
          { kind: draftPath !== undefined ? 'draft' : 'path', path: draftPath ?? sourcePath },
          cwd,
          resolved.diagnostics,
          bodyLineOffset ?? oldMeta?.scriptLineOffset ?? 0,
        ),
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
    if (input.subagent_permission === undefined) {
      if (oldMeta?.subagentPermission !== undefined) prepared.meta.subagentPermission = oldMeta.subagentPermission;
    } else if (input.subagent_permission === null) {
      delete prepared.meta.subagentPermission;
    } else {
      const perm = normalizeSubagentPermissionMode(input.subagent_permission);
      if (!perm) throw new Error(`Invalid subagent_permission: ${String(input.subagent_permission)}`);
      prepared.meta.subagentPermission = perm;
    }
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
    const effectiveSandboxMode = resolveEffectiveSandboxMode(
      this.ctx,
      parent,
      prepared.meta.subagentPermission,
      this.settingsStore.get().defaultSubagentPermission,
    );
    const world = new World(this.ctx, parent, cwd, path.join(this.home, 'dsh-workflow', 'artifacts'), controller.signal, effectiveSandboxMode);
    const executor = new DshProgramExecutor(this.ctx, parent, cwd, effectiveSandboxMode);
    // 留白通知的事实表：按当前活跃 compilation（含 FillWorkflowHole 补入的尾洞）懒计算并按 hash 缓存。
    let holeCache: {
      hash: string;
      sites: ReturnType<typeof collectSites>['holes'];
      phases: ReturnType<typeof collectPhaseNames>;
    } | undefined;
    const currentHoleContext = () => {
      const compilation = this.active.get(id)?.compilation ?? prepared.compilation;
      if (holeCache?.hash === compilation.hash) return holeCache;
      let sites: ReturnType<typeof collectSites>['holes'] = [];
      try { sites = collectSites(createWorkflowProgram(compilation.script)).holes; }
      catch { sites = []; }
      holeCache = { hash: compilation.hash, sites, phases: collectPhaseNames(compilation.analysis.flow) };
      return holeCache;
    };
    const holeLineOffset = prepared.meta.scriptLineOffset ?? 0;
    const draftPath = prepared.scriptPath === undefined ? undefined : describeScriptPath(cwd, prepared.scriptPath);
    const runLabel = prepared.name || id;
    const seatGate = createWorkflowRunSeatGate({ limit: prepared.max });
    this.concurrencyGovernor.setRunBound(id, prepared.max);
    const createDriver = (sink: any) => new DshDriver(this.ctx, parent, id, this.journal, sink, world, this.backend, (event: any) => {
      this.publish();
      if (event.type === 'hole-reached') {
        const { sites: holeSites, phases: holePhases } = currentHoleContext();
        const siteId = event.instance?.siteId ?? event.siteId;
        const site = holeSites.find(candidate => candidate.id === siteId);
        const name = typeof event.name === 'string' ? event.name : site?.name ?? siteId;
        const phaseIndex = holePhases.phaseNames.indexOf(name);
        this.notify(parent, holeNotification({
          runId: id,
          runLabel,
          siteId,
          name,
          ...(site?.typeText === undefined ? {} : { type: site.typeText }),
          ...(site === undefined ? {} : { line: site.loc.line + holeLineOffset }),
          ...(draftPath === undefined ? {} : { draftPath }),
          ...(phaseIndex > 0 ? { before: holePhases.phaseNames[phaseIndex - 1] } : {}),
          ...(phaseIndex >= 0 && holePhases.phaseNames[phaseIndex + 1] !== undefined ? { after: holePhases.phaseNames[phaseIndex + 1] } : {}),
          ...(typeof event.prompt === 'string' && event.prompt !== '' ? { prompt: event.prompt } : {}),
        }));
      } else if (event.type === 'run-stalled') {
        const sinceMs = typeof event.sinceMs === 'number' && Number.isFinite(event.sinceMs) ? event.sinceMs : 0;
        this.notify(parent, formatWorkflowStallNotification({
          runLabel,
          runId: id,
          sinceMs,
          ...(typeof event.reason === 'string' && event.reason.length > 0 ? { reason: event.reason } : {}),
          ...(typeof event.cap === 'number' && Number.isFinite(event.cap) ? { cap: event.cap } : {}),
        }));
      } else if (event.type === 'ask-finished') {
        this.withdrawQuestions(id, event.instance);
      }
    }, (ask: any, question: string, signal: AbortSignal, context?: string) => this.escalate(parent, id, ask, question, signal, context),
      prepared.meta.defaultRoute as unknown as Record<string, string>,
      prepared.meta.modelBindings,
      {
        subagentPermission: prepared.meta.subagentPermission ?? 'inherit',
        getDefaultPermission: () => this.settingsStore.get().defaultSubagentPermission,
        hasExplicitDefaultModel: Boolean(prepared.meta.subagentModel),
        onSandboxChange: mode => executor.setSandboxMode(mode),
        concurrencyPort: this.concurrencyGovernor,
        seatGate,
      },
    );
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
      launch, signal: controller.signal, executor, makeDriver: createDriver,
    });
    this.journal.setMetadata(id, prepared.meta);
    const driver = managed.driver as DshDriver;
    const done = managed.settled.then(async result => {
      try { driver.dispose(); await driver.drained(); }
      catch (error) { this.ctx.logger?.warn?.(`Workflow ${id} release: ${String(error)}`); }
      this.concurrencyGovernor.clearRunBound(id);
      this.active.delete(id); this.publish();
      if (this.journal.getRun(id)?.stopReason !== 'superseded') {
        this.journal.markNotice(id, 'pending');
        this.notifyCompletion(parent, id);
      }
      this.journal.markNotice(id, 'delivered');
      this.quotaAutoResume.considerRun(id);
      return result;
    }).catch(error => {
      try { driver.dispose(); } catch { /* already released */ }
      this.concurrencyGovernor.clearRunBound(id);
      this.active.delete(id); this.publish();
      this.ctx.logger?.warn?.(`Workflow ${id}: ${String(error)}`);
    });
    this.active.set(id, { engine: managed.engine, compilation: prepared.compilation, controller, driver, world, executor, seatGate, done, parent });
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
    if (options.origin === 'ui' && typeof parent?.id === 'string') {
      this.activateSession(parent.id);
    }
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
      response: `The workflow run ${runId} has been resumed and is running in the background. It is still running — you will be notified with the final output when it completes. Do not wait for it or poll it with job_output; continue with other work unless the user asked you to wait.`,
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
  private async rebuildMeta(parent: Host | string, run: RunRecord): Promise<WorkflowMeta> {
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

  private escalate(parent: Host, runId: string, ask: any, question: string, signal: AbortSignal, context?: string): Promise<string> {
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
      ...(context !== undefined && context.length > 0 ? { context } : {}),
      askedAt, createdAt: askedAt, status: 'waiting', actorSiteId, actorOrdinal,
    };
    this.journal.putQuestion(id, runId, record);
    const run = this.journal.getRun(runId);
    const runLabel = run ? deriveLabel(run).label : runId;
    this.notify(parent, formatWorkflowEscalationNotification({
      runLabel,
      runId,
      qid: id,
      actor: actorName ?? actor,
      question,
      ...(context !== undefined && context.length > 0 ? { context } : {}),
    }));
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

  async uiSnapshot(parent: Host | string, runId: string): Promise<UiSnapshot> {
    this.reconcile(parent);
    const run = this.runForProject(parent, runId);
    return projectUiSnapshot(this.snapshotSource(), this.liveAgent(parent) ?? parent, run);
  }

  /** 旧调用（host 工具层在 wave 1 之前仍用 `snapshot(owner,id)`）。 */
  async snapshot(owner: Host | string, id: string): Promise<GetWorkflowRunOutput> {
    return this.toolSnapshot(owner, id);
  }

  async configureRun(parent: Host | string, input: ConfigureRunInput): Promise<UiSnapshot> {
    this.reconcile(parent);
    const run = this.runForProject(parent, input.runId);
    const hostAgent = this.liveAgent(parent);
    const meta = this.metaForRunSync(run) ?? await this.rebuildMeta(parent, run);
    const nextMeta: WorkflowMeta = { ...meta, modelBindings: { ...meta.modelBindings } };
    const active = this.active.get(run.runId);

    if (input.maxConcurrency !== undefined) {
      const nextMax = input.maxConcurrency === null
        ? this.defaultConcurrency
        : Math.max(1, Math.trunc(Number(input.maxConcurrency)));
      if (!Number.isFinite(nextMax) || nextMax < 1) throw new Error('Invalid concurrency');
      active?.engine.setMaxConcurrency(nextMax);
      active?.seatGate?.setLimit(nextMax);
      if (active) this.concurrencyGovernor.setRunBound(run.runId, nextMax);
      this.journal.updateRunCaps(run.runId, { ...run.caps, maxConcurrency: nextMax });
    }

    if (input.subagentModel !== undefined) {
      const requested = typeof input.subagentModel === 'string' && input.subagentModel.trim() !== ''
        ? input.subagentModel.trim()
        : undefined;
      const route = await this.resolveRoute(requested, parent);
      nextMeta.defaultRoute = route;
      if (requested === undefined) delete nextMeta.subagentModel;
      else nextMeta.subagentModel = routeString(route);
      if (active) {
        active.driver.setDefaultRoute(route as unknown as Record<string, string>, requested !== undefined);
      } else {
        const canonical = routeString(route);
        for (const actor of this.journal.listActors(run.runId, { withPersona: true })) {
          const refKey = `${actor.siteId}@${actor.ordinal}`;
          if ((actor.persona as any)?.model) continue;
          const prev = this.journal.actorState<Record<string, unknown>>(run.runId, refKey);
          if (prev) {
            this.journal.setActorState(run.runId, refKey, {
              ...prev,
              route,
              ...(canonical === undefined ? {} : { resolvedModel: canonical }),
            });
          }
          this.journal.putActor({
            ...actor,
            ...(canonical === undefined ? {} : { resolvedModel: canonical }),
          });
        }
      }
    }

    if (input.subagentPermission !== undefined) {
      if (input.subagentPermission === null || input.subagentPermission === 'inherit') {
        if (input.subagentPermission === null) delete nextMeta.subagentPermission;
        else nextMeta.subagentPermission = 'inherit';
      } else {
        const perm = normalizeSubagentPermissionMode(input.subagentPermission);
        if (!perm) throw new Error(`Invalid subagentPermission: ${String(input.subagentPermission)}`);
        nextMeta.subagentPermission = perm;
      }
      const effective = resolveEffectiveSandboxMode(
        this.ctx,
        hostAgent,
        nextMeta.subagentPermission,
        this.settingsStore.get().defaultSubagentPermission,
      );
      active?.world.setSandboxMode(effective);
      active?.executor.setSandboxMode(effective);
      active?.driver.setSubagentPermission(nextMeta.subagentPermission ?? 'inherit');
    }

    this.journal.setMetadata(run.runId, nextMeta);
    this.publish();
    return this.uiSnapshot(parent, run.runId);
  }

  async configureActor(parent: Host | string, input: ConfigureActorInput): Promise<UiSnapshot> {
    this.reconcile(parent);
    const run = this.runForProject(parent, input.runId);
    const actor = this.journal.listActors(run.runId, { withPersona: true }).find(
      candidate => candidate.sessionId === input.actorId
        || `${candidate.siteId}@${candidate.ordinal}` === input.actorId
        || candidate.name === input.actorId,
    );
    if (!actor) throw new Error(`Unknown workflow actor: ${input.actorId}`);
    const meta = this.metaForRunSync(run) ?? await this.rebuildMeta(parent, run);

    let route: WorkflowRoute | undefined;
    let resolvedModel: string | undefined;
    if (input.model !== undefined) {
      const requested = typeof input.model === 'string' && input.model.trim() !== ''
        ? input.model.trim()
        : undefined;
      route = requested === undefined
        ? (meta.defaultRoute ?? await this.resolveRoute(undefined, parent))
        : await this.resolveRoute(requested, parent);
      resolvedModel = routeString(route);
    }

    let sandboxMode: SubagentPermissionMode | undefined;
    if (input.subagentPermission !== undefined) {
      if (input.subagentPermission === null) {
        sandboxMode = 'inherit';
      } else {
        const perm = normalizeSubagentPermissionMode(input.subagentPermission);
        if (!perm) throw new Error(`Invalid subagentPermission: ${String(input.subagentPermission)}`);
        sandboxMode = perm;
      }
    }

    const active = this.active.get(run.runId);
    if (active) {
      active.driver.configureActor(input.actorId, {
        ...(route !== undefined ? { route: route as unknown as Record<string, string>, resolvedModel } : {}),
        ...(sandboxMode !== undefined ? { sandboxMode } : {}),
      });
    } else {
      const refKey = `${actor.siteId}@${actor.ordinal}`;
      const prev = this.journal.actorState<Record<string, unknown>>(run.runId, refKey) ?? {
        id: actor.sessionId ?? refKey,
        ref: { siteId: actor.siteId, ordinal: actor.ordinal },
        persona: actor.persona ?? {},
      };
      this.journal.setActorState(run.runId, refKey, {
        ...prev,
        ...(route !== undefined ? { route, resolvedModel } : {}),
        ...(sandboxMode !== undefined ? { sandboxMode } : {}),
      });
      this.journal.putActor({
        ...actor,
        ...(resolvedModel !== undefined ? { resolvedModel } : {}),
      });
    }

    this.publish();
    return this.uiSnapshot(parent, run.runId);
  }

  private snapshotSource(): SnapshotService {
    return {
      journal: this.journal,
      active: this.active as unknown as SnapshotService['active'],
      defaultConcurrency: this.defaultConcurrency,
      ctx: this.ctx,
      getDefaultPermission: () => this.settingsStore.get().defaultSubagentPermission,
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
      const times = typeof this.journal.runTimes === 'function' ? this.journal.runTimes(run.runId) : undefined;
      const createdAt = times?.createdAt ?? this.journal.firstEventTime(run.runId) ?? 0;
      const updatedAt = times?.updatedAt ?? this.journal.lastEventTime(run.runId) ?? createdAt;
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
    const uiRows = runs.map((run, idx) => {
      const record = page[idx]!;
      const events = this.journal.listEvents(run.runId, { types: 'all', reportItems: { limit: 0 }, limit: 4000 });
      const nodes = this.journal.listNodes(run.runId, { kinds: 'all', withResult: false, limit: 1000 });
      const actors = this.journal.listActors(run.runId, { withPersona: true });
      const index = indexEvents(events, this.defaultConcurrency);
      const questions = this.liveQuestions(run.runId);
      const subagents = projectSubagents(record, index, actors, nodes, questions.map(question => ({ qid: question.qid, actor: question.actor })));
      const holes = rebuildHoles(this.snapshotSource(), record, index);
      const last = events.at(-1);
      const counts = countNodeStatuses(nodes);
      return {
        ...run,
        ownerSessionId: record.parentSessionId,
        ...(record.scriptHash === undefined ? {} : { scriptHash: record.scriptHash }),
        progress: {
          nodesObserved: counts.observed,
          nodesSettled: counts.settled,
          nodesRunning: counts.running,
          nodesFailed: counts.failed,
        },
        actorsSummary: subagents.slice(0, 6).map(subagent => ({ name: subagent.name ?? `${subagent.siteId}@${subagent.ordinal}`, state: subagent.state })),
        pendingQuestionCount: questions.length,
        holeCount: holes.length,
        ...(last === undefined ? {} : { lastEvent: { type: last.event.type, at: last.timeCreated ?? 0 } }),
      };
    });
    return {
      cursor: this.sequence(),
      runs: uiRows,
      approvals: this.pendingApprovals(owner),
      settings: this.settingsStore.get(),
      ...(truncated ? { truncated: true } : {}),
    };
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
    const actor = this.journal.listActors(id, { withPersona: true })
      .find(candidate => candidate.sessionId === actorId || `${candidate.siteId}@${candidate.ordinal}` === actorId);
    if (actor === undefined) throw new Error('Actor does not belong to this workflow');
    if (!actor.sessionId) return { sessionId: actorId, events: [] };
    const observation = await this.ctx.sessionQuery.observeSession(actor.sessionId, { projectionMode: 'none' });
    try {
      return { sessionId: actor.sessionId, events: observation.events.filter((event: any) => ['user/message', 'assistant/message', 'tool/call', 'tool/result', 'turn/end'].includes(event.type)) };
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
    validateEvalInput(request);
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
      const sandboxMode = resolveSessionSandboxMode(this.ctx, parent);
      const world = new World(this.ctx, parent, cwd, path.join(this.home, 'dsh-workflow', 'artifacts'), combined, sandboxMode);
      const managed = startManagedRun({
        compilation: compiled, runId: evalRunId, scriptText: script, scriptHash: compiled.hash,
        caps: { maxConcurrency: 1 }, cwd, parentSessionId: parent.id, signal: combined,
        executor: new DshProgramExecutor(this.ctx, parent, cwd, sandboxMode),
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
          : typeof settlement.artifact === 'string'
            ? settlement.artifact
            : (JSON.stringify(settlement.artifact, null, 2) ?? String(settlement.artifact));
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

  // ——————————————————————————————— 通知与关闭 ———————————————————————————————

  private notifyCompletion(parent: Host, runId: string) {
    void (async () => {
      try {
        const run = this.journal.getRun(runId);
        if (!run || run.stopReason === 'superseded') return;
        const projection = await projectToolSnapshot(this.snapshotSource(), parent, run).catch(() => undefined);
        const runStatus = (run.status === 'errored' || run.status === 'stopped') ? run.status : 'completed';
        const reportItems = this.journal.listNodes(runId, { kinds: ['report'], withResult: true, limit: 256 }).map(node => node.result);
        const reportCount = this.journal.countNodes(runId, 'report');
        const reports = buildWorkflowReportsNotificationSection(reportItems, reportCount);
        const artifacts = buildWorkflowArtifactsNotificationSection(projection?.artifacts);
        const result = run.status === 'completed' ? serializeWorkflowResult(run.result) : undefined;
        const meta = this.metaForRunSync(run);
        const rawScriptPath = meta?.scriptPath;
        const scriptPath = rawScriptPath === undefined ? undefined : describeScriptPath(this.cwdOf(parent), rawScriptPath);
        const text = formatLocalWorkflowTaskNotification({
          runId,
          runStatus,
          ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }),
          ...(run.toolCallId === undefined ? {} : { toolUseId: run.toolCallId }),
          description: projection?.label ?? deriveLabel(run).label,
          ...(result === undefined ? {} : { result }),
          ...(projection?.error === undefined ? {} : { error: projection.error.message, failure: projection.error }),
          ...(reports === undefined ? {} : { reports }),
          ...(artifacts === undefined ? {} : { artifacts }),
          ...(scriptPath === undefined ? {} : { scriptPath }),
          deliveryGuidance: true,
        });
        this.notify(parent, text);
      } catch (error) { this.ctx.logger?.warn?.(`Workflow ${runId} notice: ${String(error)}`); }
    })();
  }

  /**
   * 用户可见的通知：优先用 dsh 的 `createUserMessage`（身份/来源一致）；宿主没装那个包时
   * 退回同形对象（测试与最小宿主）。按官方 ZCode 契约在 `120_000` 字符处封顶。
   */
  notify(parent: Host, text: string): void {
    const content = [{ type: 'text', text: truncateTaskNotification(text) }];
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
    this.quotaAutoResume.dispose();
    this.concurrencyGovernor.dispose();
    // host 审批的 reject 在 presentApprovalRequest 里映射成 cancelled：dsh 的 waterfall 不会悬挂。
    for (const approval of [...this.approvals.values()]) approval.reject(new Error('Workflow plugin unloaded'));
    this.approvals.clear();
    this.hostPending.clear();
    this.approvalPreviews.clear();
    this.rejectedFills.clear();
    for (const disposer of this.sessionRestrictionDisposers.values()) {
      try { disposer(); } catch { /* ignore */ }
    }
    this.sessionRestrictionDisposers.clear();
    this.activatedSessions.clear();
    for (const question of [...this.questions.values()]) question.reject(new Error('Workflow plugin unloaded'));
    this.questions.clear();
    for (const run of this.active.values()) run.controller.abort('interrupted');
    await Promise.allSettled([...this.active.values()].map(run => run.done));
    this.journal.close();
  }
}
