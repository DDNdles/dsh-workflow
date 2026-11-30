import {
  collectSites, createWorkflowProgram,
  type ActorRecord, type FilledHole, type NodeRecord, type OpenHole, type RunEvent,
  type RunRecord, type RunStatus, type RunStopReason, type StoredEvent,
} from '@zcode/dynamic-workflow';
import type {
  ApprovalHoleView, GetWorkflowRunArtifact, GetWorkflowRunHole, GetWorkflowRunOutput,
  GetWorkflowRunPhase, GetWorkflowRunSubagent, GetWorkflowRunUsage, SubagentPermissionMode,
  UiHole, UiQuestion, UiRunNode, UiSnapshot,
} from './service-api.js';
import { resolveEffectiveSandboxMode } from './settings.js';
import type { SqliteJournal } from '../journal/sqlite.js';
import { describeScriptPath } from './drafts.js';
import { primaryFirstArtifacts } from './notifications.js';

const LOG_TAIL_LIMIT = 20;
const SUBAGENT_LIMIT = 64;
const PHASE_LIMIT = 32;
const HOLE_LIMIT = 32;
const SUMMARY_MAX_CHARS = 400;
const TERMINAL_STATUSES = new Set<RunStatus>(['completed', 'errored', 'stopped']);
const EVENT_LIMIT = 4000;
const NODE_LIMIT = 1000;
const NODE_RESULT_BYTES = 8 * 1024 * 1024;

/** 投影只读服务的一小块面：journal、在飞引擎的停驻表、默认并发、问题停驻表。 */
export interface SnapshotService {
  readonly journal: SqliteJournal;
  readonly active: Map<string, { engine: { openHoles(): OpenHole[]; filledHoles?: () => FilledHole[] } }>;
  readonly defaultConcurrency: number;
  readonly ctx?: unknown;
  getDefaultPermission?(): SubagentPermissionMode;
  cwdOf(parent: unknown): string;
  sessionIdOf(parent: unknown): string;
  liveQuestions(runId: string): UiQuestion[];
}

interface NodeTrace {
  phaseName?: string;
  lifecycle: string[];
  lastLifecycle?: string;
  lastAt?: number;
  instructionsHead?: string;
  startedAt?: number;
  lastTool?: { name: string; target?: string; at?: number };
  turn?: number;
  toolCalls?: number;
  wait?: { cause: 'slot' | 'backoff'; reason?: string; retryAfterMs?: number; since?: number };
  lastActivityAt?: number;
}

interface EventIndex {
  nodes: Map<string, NodeTrace>;
  phases: Map<string, { rounds: number; enteredAt?: number; exitedAt?: number }>;
  settlements: { key: string; outcome: 'ok' | 'failed' | 'cancelled'; cached: boolean }[];
  lastProgressAt?: number;
  stalledSince?: number;
  concurrency?: { effective: number; cap: number; reason?: string; since?: number };
  logs: { sequence: number; message: string; at?: number }[];
  artifacts: Map<string, NonNullable<Extract<RunEvent, { type: 'artifact-published' }>['artifact']>>;
  reportCounts: Map<string, number>;
  launch?: Extract<RunEvent, { type: 'run-launched' }>;
  holeReached: { event: Extract<RunEvent, { type: 'hole-reached' }>; at?: number }[];
  holeFilled: Map<string, Extract<RunEvent, { type: 'hole-filled' }>>;
}

function key(siteId: string, ordinal: number): string { return `${siteId}@${ordinal}`; }

function traceOf(index: EventIndex, siteId: string, ordinal: number): NodeTrace {
  const id = key(siteId, ordinal);
  let trace = index.nodes.get(id);
  if (!trace) { trace = { lifecycle: [] }; index.nodes.set(id, trace); }
  return trace;
}

function touch(index: EventIndex, trace: NodeTrace, at: number | undefined) {
  if (at === undefined) return;
  trace.lastAt = at;
  trace.lastActivityAt = at;
  index.lastProgressAt = Math.max(index.lastProgressAt ?? 0, at);
}

/** 事件 → 相位索引：节点生命周期、阶段刻点、产物、report 计数、留白。 */
export function indexEvents(events: readonly StoredEvent[], defaultConcurrency: number): EventIndex {
  const index: EventIndex = {
    nodes: new Map(), phases: new Map(), settlements: [], logs: [], artifacts: new Map(),
    reportCounts: new Map(), holeReached: [], holeFilled: new Map(),
  };
  let enteredAt: number | undefined;
  let previousPhase: string | undefined;
  for (const stored of events) {
    const event = stored.event;
    const at = stored.timeCreated;
    switch (event.type) {
      case 'run-launched':
        if (index.launch === undefined) index.launch = event;
        break;
      case 'actor-created':
        break;
      case 'node-queued': {
        const trace = traceOf(index, event.instance.siteId, event.instance.ordinal);
        trace.lifecycle.push(event.type);
        trace.lastLifecycle = event.type;
        if (event.phaseName !== undefined) trace.phaseName = event.phaseName;
        if (event.instructionsHead !== undefined) trace.instructionsHead = event.instructionsHead;
        touch(index, trace, at);
        break;
      }
      case 'node-dispatched': {
        const trace = traceOf(index, event.instance.siteId, event.instance.ordinal);
        trace.lifecycle.push(event.type);
        trace.lastLifecycle = event.type;
        if (event.phaseName !== undefined) trace.phaseName = event.phaseName;
        if (event.instructionsHead !== undefined) trace.instructionsHead = event.instructionsHead;
        if (trace.startedAt === undefined && at !== undefined) trace.startedAt = at;
        touch(index, trace, at);
        break;
      }
      case 'node-repairing':
      case 'node-nudged':
      case 'node-executing': {
        const trace = traceOf(index, event.instance.siteId, event.instance.ordinal);
        trace.lifecycle.push(event.type);
        trace.lastLifecycle = event.type;
        index.stalledSince = undefined;
        touch(index, trace, at);
        break;
      }
      case 'node-waiting': {
        const trace = traceOf(index, event.instance.siteId, event.instance.ordinal);
        trace.lifecycle.push(event.type);
        trace.lastLifecycle = event.type;
        trace.wait = { cause: event.cause, ...(event.reason === undefined ? {} : { reason: event.reason }), ...(event.retryAfterMs === undefined ? {} : { retryAfterMs: event.retryAfterMs }), ...(at === undefined ? {} : { since: at }) };
        touch(index, trace, at);
        break;
      }
      case 'node-settled': {
        const trace = traceOf(index, event.instance.siteId, event.instance.ordinal);
        trace.lifecycle.push(event.type);
        trace.lastLifecycle = event.type;
        if (event.phaseName !== undefined) trace.phaseName = event.phaseName;
        index.settlements.push({ key: key(event.instance.siteId, event.instance.ordinal), outcome: event.outcome, cached: event.cached === true });
        index.stalledSince = undefined;
        touch(index, trace, at);
        break;
      }
      case 'node-progress': {
        const trace = traceOf(index, event.instance.siteId, event.instance.ordinal);
        if (event.turn !== undefined) trace.turn = event.turn;
        if (event.toolCalls !== undefined) trace.toolCalls = event.toolCalls;
        if (event.lastTool !== undefined) trace.lastTool = { name: event.lastTool.name, ...(event.lastTool.target === undefined ? {} : { target: event.lastTool.target }), ...(at === undefined ? {} : { at }) };
        index.stalledSince = undefined;
        touch(index, trace, at);
        break;
      }
      case 'phase-entered': {
        const phase = index.phases.get(event.name) ?? { rounds: 0 };
        phase.rounds = Math.max(phase.rounds, event.ordinal);
        if (at !== undefined && phase.enteredAt === undefined) phase.enteredAt = at;
        index.phases.set(event.name, phase);
        if (previousPhase !== undefined && previousPhase !== event.name && enteredAt !== undefined) {
          const previous = index.phases.get(previousPhase);
          if (previous && previous.exitedAt === undefined) previous.exitedAt = at;
        }
        previousPhase = event.name;
        enteredAt = at;
        break;
      }
      case 'log':
        index.logs.push({ sequence: stored.sequence, message: event.message, ...(at === undefined ? {} : { at }) });
        touch(index, { lifecycle: [] }, at);
        break;
      case 'report':
        if (event.artifactId !== undefined) index.reportCounts.set(event.artifactId, (index.reportCounts.get(event.artifactId) ?? 0) + 1);
        touch(index, { lifecycle: [] }, at);
        break;
      case 'artifact-published':
        index.artifacts.set(event.artifact.id, event.artifact);
        touch(index, { lifecycle: [] }, at);
        break;
      case 'concurrency-changed':
        index.concurrency = {
          effective: event.next,
          cap: Math.min(event.next, defaultConcurrency),
          reason: event.reason,
          ...(at === undefined ? {} : { since: at }),
        };
        break;
      case 'hole-reached':
        index.holeReached.push({ event, at });
        touch(index, { lifecycle: [] }, at);
        break;
      case 'hole-filled':
        index.holeFilled.set(event.siteId, event);
        touch(index, { lifecycle: [] }, at);
        break;
      case 'run-stalled':
        if (at !== undefined) {
          const sinceMs = typeof event.sinceMs === 'number' && Number.isFinite(event.sinceMs) && event.sinceMs >= 0 ? event.sinceMs : 0;
          index.stalledSince = Math.max(0, at - sinceMs);
        }
        break;
      default:
        break;
    }
  }
  return index;
}

function readLedger(service: SnapshotService, run: RunRecord, withResult: boolean) {
  const events = service.journal.listEvents(run.runId, { types: 'all', reportItems: { limit: 0 }, limit: EVENT_LIMIT });
  const nodes = service.journal.listNodes(run.runId, withResult
    ? { kinds: 'all', withResult: true, limit: NODE_LIMIT, maxResultBytes: NODE_RESULT_BYTES }
    : { kinds: 'all', withResult: false, limit: NODE_LIMIT });
  const actors = service.journal.listActors(run.runId, { withPersona: true });
  return { events, nodes, actors };
}

export function countNodeStatuses(nodes: readonly NodeRecord[]): {
  observed: number;
  running: number;
  settled: number;
  completed: number;
  failed: number;
} {
  let running = 0, completed = 0, failed = 0;
  for (const node of nodes) {
    if (node.status === 'running') running += 1;
    else if (node.status === 'completed') completed += 1;
    else failed += 1;
  }
  const observed = nodes.length;
  return { observed, running, settled: observed - running, completed, failed };
}

function countStatuses(nodes: readonly NodeRecord[]) {
  return countNodeStatuses(nodes);
}

/** 一条 run 的展示标签：`name` → 脚本首个非空非注释行（≤80） → runId。 */
export function deriveLabel(run: RunRecord): Pick<GetWorkflowRunOutput, 'label' | 'labelSource'> {
  const name = run.name?.trim();
  if (name) return { label: name, labelSource: 'name' };
  const script = run.scriptText;
  if (script !== undefined) {
    let block = false;
    for (const raw of script.split(/\r?\n/u)) {
      const line = raw.trim();
      if (line === '') continue;
      if (block) { if (line.includes('*/')) block = false; continue; }
      if (line.startsWith('/*')) { if (!line.includes('*/')) block = true; continue; }
      if (line.startsWith('//')) continue;
      return { label: truncate(line, 80), labelSource: 'script' };
    }
  }
  return { label: run.runId, labelSource: 'script' };
}

function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

export function projectUsage(run: RunRecord, nodes: readonly NodeRecord[]): GetWorkflowRunUsage {
  const counts = countStatuses(nodes);
  return {
    spentTokens: run.spentTokens,
    nodesObserved: counts.running + counts.completed + counts.failed,
    nodesRunning: counts.running,
    nodesCompleted: counts.completed,
    nodesFailed: counts.failed,
  };
}

export function projectLogTail(index: EventIndex): GetWorkflowRunOutput['logTail'] {
  return index.logs.slice(-LOG_TAIL_LIMIT).map(entry => ({
    sequence: entry.sequence,
    message: entry.message,
    ...(entry.at === undefined ? {} : { at: entry.at }),
  }));
}

/** 脚本的顶层返回值：completed 才有；string 原样，其余 pretty JSON。 */
export function projectResult(run: RunRecord): string | undefined {
  if (run.status !== 'completed' || run.result === undefined) return undefined;
  return typeof run.result === 'string' ? run.result : JSON.stringify(run.result, null, 2);
}

/** 结构化失败：errored 恒有；stopped 只对 provider / interrupted。 */
export function projectError(run: RunRecord): GetWorkflowRunOutput['error'] {
  if (run.failure === undefined) return undefined;
  if (run.status !== 'errored' && !(run.status === 'stopped' && (run.stopReason === 'provider' || run.stopReason === 'interrupted'))) return undefined;
  const failure = run.failure as { code: string; message: string; providerStop?: Record<string, unknown> };
  return {
    code: failure.code,
    message: failure.message,
    ...(failure.providerStop === undefined ? {} : { providerStop: failure.providerStop as never }),
  };
}

export function projectArtifacts(index: EventIndex): GetWorkflowRunArtifact[] | undefined {
  if (index.artifacts.size === 0) return undefined;
  return primaryFirstArtifacts([...index.artifacts.values()].map(artifact => ({
    id: artifact.id,
    kind: artifact.kind as GetWorkflowRunArtifact['kind'],
    ...(artifact.title === undefined ? {} : { title: artifact.title }),
    version: artifact.version,
    ...(artifact.contentType === undefined ? {} : { contentType: artifact.contentType }),
    ...(artifact.bytes === undefined ? {} : { bytes: artifact.bytes }),
    ...(artifact.sourcePath === undefined ? {} : { sourcePath: artifact.sourcePath }),
    itemCount: index.reportCounts.get(artifact.id) ?? 0,
    ...(artifact.primary === true ? { primary: true as const } : {}),
  })));
}

export function projectPhases(run: RunRecord, index: EventIndex, nodes: readonly NodeRecord[], status: RunStatus): GetWorkflowRunPhase[] | undefined {
  const declared = index.launch?.phaseNames ?? [];
  const entered = [...index.phases.keys()];
  if (declared.length === 0 && entered.length === 0) return undefined;
  const names = [...declared];
  for (const name of entered) if (!names.includes(name)) names.push(name);
  const terminal = TERMINAL_STATUSES.has(status);
  const current = currentPhase([], index);
  const openRows = new Set(terminal ? nodes.filter(node => node.status === 'running').map(node => key(node.siteId, node.ordinal)) : []);
  const result: GetWorkflowRunPhase[] = [];
  for (const name of names.slice(0, PHASE_LIMIT)) {
    const trace = index.phases.get(name);
    const rounds = trace?.rounds ?? 0;
    const owned = nodes.filter(node => index.nodes.get(key(node.siteId, node.ordinal))?.phaseName === name);
    let running = 0, settled = 0;
    for (const node of owned) {
      const open = node.status === 'running' || openRows.has(key(node.siteId, node.ordinal));
      if (open) running += 1; else settled += 1;
    }
    const state: GetWorkflowRunPhase['state'] = rounds === 0
      ? 'ahead'
      : terminal
        ? (owned.some(node => node.kind !== 'world-read' && (node.status === 'running' || openRows.has(key(node.siteId, node.ordinal)))) ? 'unfinished' : 'done')
        : (current === name ? 'current' : 'done');
    result.push({
      name, state, rounds, nodesSettled: settled, nodesRunning: running,
      ...(trace?.enteredAt === undefined ? {} : { enteredAt: trace.enteredAt }),
      ...(trace?.exitedAt === undefined ? {} : { exitedAt: trace.exitedAt }),
    });
  }
  return result;
}

export function currentPhase(_events: readonly StoredEvent[], index?: EventIndex): string | undefined {
  const map = index?.phases;
  if (map === undefined) return undefined;
  // 最后进入的那个阶段：`phase-entered` 的首次进入时刻最大者。
  let latest: string | undefined;
  let at = -1;
  for (const [name, phase] of map) if ((phase.enteredAt ?? -1) >= at) { latest = name; at = phase.enteredAt ?? -1; }
  return latest;
}

export function pendingCount(questions: readonly unknown[] | undefined): number {
  return questions?.length ?? 0;
}

export function lastLog(index: EventIndex): string | undefined {
  return index.logs.at(-1)?.message;
}

function asksOf(nodes: readonly NodeRecord[], actor: Pick<ActorRecord, 'siteId' | 'ordinal'>): NodeRecord[] {
  return nodes
    .filter(node => node.actorSiteId === actor.siteId && node.actorOrdinal === actor.ordinal)
    .sort((left, right) => (left.actorSeq ?? 0) - (right.actorSeq ?? 0));
}

export function projectSubagents(
  run: RunRecord,
  index: EventIndex,
  actors: readonly ActorRecord[],
  nodes: readonly NodeRecord[],
  pendingQuestions: readonly { qid: string; actor: string }[],
): GetWorkflowRunSubagent[] {
  const terminal = TERMINAL_STATUSES.has(run.status);
  return actors.slice(0, SUBAGENT_LIMIT).map(actor => {
    const asks = asksOf(nodes, actor);
    const settled = asks.filter(ask => ask.status !== 'running');
    const runningAsk = asks.filter(ask => ask.status === 'running').at(-1);
    const runningTrace = runningAsk === undefined ? undefined : index.nodes.get(key(runningAsk.siteId, runningAsk.ordinal));
    const parkedOn = pendingQuestions.find(question => question.actor === key(actor.siteId, actor.ordinal))?.qid;
    const lastAskFailed = settled.at(-1)?.status === 'failed';
    const state: GetWorkflowRunSubagent['state'] = terminal
      ? (runningAsk !== undefined ? 'unfinished' : lastAskFailed ? 'failed' : 'done')
      : parkedOn !== undefined
        ? 'parked'
        : runningAsk !== undefined
          ? (runningTrace?.lastLifecycle === 'node-waiting' ? 'waiting' : 'executing')
          : lastAskFailed ? 'failed' : 'idle';
    let lastProgressAt: number | undefined;
    for (const ask of asks) lastProgressAt = laterOf(lastProgressAt, index.nodes.get(key(ask.siteId, ask.ordinal))?.lastActivityAt);
    const latest = runningAsk ?? settled.at(-1);
    const phaseName = latest === undefined ? undefined : index.nodes.get(key(latest.siteId, latest.ordinal))?.phaseName;
    return {
      siteId: actor.siteId,
      ordinal: actor.ordinal,
      ...(actor.name === undefined ? {} : { name: actor.name }),
      state,
      ...(phaseName === undefined ? {} : { phaseName }),
      ...(runningAsk === undefined ? {} : {
        currentAsk: {
          siteId: runningAsk.siteId,
          ordinal: runningAsk.ordinal,
          ...(runningAsk.actorSeq === undefined ? {} : { actorSeq: runningAsk.actorSeq }),
          ...(runningTrace?.instructionsHead === undefined ? {} : { instructionsHead: runningTrace.instructionsHead }),
          ...(runningTrace?.startedAt === undefined ? {} : { startedAt: runningTrace.startedAt }),
          ...(runningTrace?.turn === undefined ? {} : { turn: runningTrace.turn }),
          ...(runningTrace?.toolCalls === undefined ? {} : { toolCalls: runningTrace.toolCalls }),
          ...(runningTrace?.lastTool === undefined ? {} : { lastTool: runningTrace.lastTool }),
        },
      }),
      ...(runningTrace?.wait === undefined ? {} : { wait: runningTrace.wait }),
      ...(parkedOn === undefined ? {} : { parkedOn }),
      stepsSettled: settled.length,
      stepsFailed: settled.filter(ask => ask.status === 'failed').length,
      tokens: settled.reduce((total, ask) => total + (ask.stats?.tokens ?? 0), 0),
      ...(lastProgressAt === undefined ? {} : { lastProgressAt }),
    };
  });
}

function laterOf(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Math.max(left, right);
}

export function projectHealth(
  run: RunRecord,
  index: EventIndex,
  nodes: readonly NodeRecord[],
  pendingQuestionsKnown: boolean,
): GetWorkflowRunOutput['health'] {
  const terminal = TERMINAL_STATUSES.has(run.status);
  const leftover = terminal ? nodes.filter(node => node.status === 'running').length : 0;
  const askKeys = new Set(nodes.filter(node => node.kind === 'ask').map(node => key(node.siteId, node.ordinal)));
  let consecutiveFailures = 0;
  for (let position = index.settlements.length - 1; position >= 0; position -= 1) {
    const settlement = index.settlements[position]!;
    if (!askKeys.has(settlement.key)) continue;
    if (settlement.outcome !== 'failed') break;
    consecutiveFailures += 1;
  }
  const concurrency = index.concurrency !== undefined && index.concurrency.effective < run.caps.maxConcurrency
    ? { ...index.concurrency, cap: run.caps.maxConcurrency }
    : undefined;
  return {
    ...(index.lastProgressAt === undefined ? {} : { lastProgressAt: index.lastProgressAt }),
    ...(index.stalledSince === undefined || terminal ? {} : { stalledSince: index.stalledSince }),
    ...(concurrency === undefined ? {} : { concurrency }),
    consecutiveFailures,
    cachedSteps: index.settlements.filter(settlement => settlement.cached).length,
    ...(leftover === 0 ? {} : { leftoverRunning: leftover }),
    pendingQuestionsKnown,
  };
}

/** 一轮 run 的留白：到达过的每一处；`waiting` 只在本进程真有 promise 停驻时成立。 */
export function rebuildHoles(
  service: SnapshotService,
  run: RunRecord,
  index: EventIndex,
  limit = HOLE_LIMIT,
): GetWorkflowRunHole[] {
  if (index.holeReached.length === 0) return [];
  const active = service.active.get(run.runId);
  // 活着的引擎是权威：它说没停驻就是没停驻（进程死后再报「在等」是谎话）。
  // 冷读面没有引擎，按 journal 重建：到达过、且没有 hole-filled 的，就是仍在等的留白——
  // resume 会重新到达它，通知也还会再来一次。
  const live = active !== undefined;
  const waiting = new Set((active?.engine.openHoles() ?? []).map(hole => key(hole.siteId, hole.ordinal)));
  const compiled = compiledHoles(run.scriptText);
  const byId = new Map(compiled.map(hole => [hole.siteId, hole]));
  const byName = new Map(compiled.map(hole => [hole.name, hole]));
  const byInstance = new Map<string, GetWorkflowRunHole>();
  for (const { event, at } of index.holeReached) {
    const { siteId, ordinal } = event.instance;
    const instanceKey = key(siteId, ordinal);
    const filled = index.holeFilled.get(siteId);
    const isWaiting = live ? waiting.has(instanceKey) : filled === undefined;
    if (!isWaiting && filled === undefined) continue;
    if (!byInstance.has(instanceKey) && byInstance.size >= limit) break;
    const info = byId.get(siteId) ?? byName.get(event.name);
    byInstance.set(instanceKey, {
      siteId,
      ordinal,
      name: event.name,
      type: info?.type ?? 'unknown',
      ...(isWaiting
        ? { state: 'waiting' as const, ...(at === undefined ? {} : { since: at }) }
        : { state: 'filled' as const, ...(filled?.filledAt === undefined ? {} : { filledAt: filled.filledAt }), ...(filled?.filledBy === undefined ? {} : { filledBy: filled.filledBy }) }),
    });
  }
  return [...byInstance.values()];
}

interface CompiledHoleInfo {
  siteId: string;
  name: string;
  type: string;
  line: number;
  open: boolean;
}

const COMPILED_HOLES_CACHE_LIMIT = 64;
const compiledHolesCache = new Map<string, CompiledHoleInfo[]>();

function compiledHoles(scriptText: string | undefined): CompiledHoleInfo[] {
  if (scriptText === undefined) return [];
  const cached = compiledHolesCache.get(scriptText);
  if (cached !== undefined) {
    compiledHolesCache.delete(scriptText);
    compiledHolesCache.set(scriptText, cached);
    return cached;
  }
  let parsed: CompiledHoleInfo[];
  try {
    parsed = collectSites(createWorkflowProgram(scriptText)).holes.map(site => ({
      siteId: site.id,
      name: site.name ?? site.id,
      type: site.typeText ?? 'unknown',
      line: site.loc.line,
      open: site.body === undefined,
    }));
  } catch {
    parsed = [];
  }
  if (compiledHolesCache.size >= COMPILED_HOLES_CACHE_LIMIT) {
    const oldest = compiledHolesCache.keys().next().value;
    if (oldest !== undefined) compiledHolesCache.delete(oldest);
  }
  compiledHolesCache.set(scriptText, parsed);
  return parsed;
}

/** 审批载荷里的留白：run 的 waiting/filled；没有到达记录时退回编译期 open。 */
export function holesForApproval(service: SnapshotService, run: RunRecord): ApprovalHoleView[] {
  const events = service.journal.listEvents(run.runId, { types: ['hole-reached', 'hole-filled', 'run-launched'], reportItems: { limit: 0 } });
  const index = indexEvents(events, service.defaultConcurrency);
  const prompts = new Map(index.holeReached.map(({ event }) => [event.instance.siteId, event.prompt]));
  const holes = rebuildHoles(service, run, index).map(hole => ({
    siteId: hole.siteId,
    name: hole.name,
    type: hole.type,
    state: hole.state,
    ...(hole.since === undefined ? {} : { since: hole.since }),
    ...(prompts.get(hole.siteId) === undefined ? {} : { prompt: prompts.get(hole.siteId) }),
  }));
  if (holes.length) return holes;
  return compiledHoles(run.scriptText).filter(hole => hole.open).map(hole => ({
    siteId: hole.siteId, name: hole.name, type: hole.type, state: 'open' as const,
  }));
}

function launchMeta(service: SnapshotService, run: RunRecord, index: EventIndex) {
  const meta = service.journal.metadata<{
    scriptPath?: string; subagentModel?: string;
    modelBindings?: Record<string, Record<string, string>>;
  }>(run.runId);
  let scriptPath = meta?.scriptPath;
  if (scriptPath === undefined) {
    scriptPath = index.launch?.scriptPath;
    for (const filled of index.holeFilled.values()) if (filled.scriptPath !== undefined) scriptPath = filled.scriptPath;
  }
  const subagentModel = meta?.subagentModel ?? index.launch?.subagentModel;
  const modelBindings = meta?.modelBindings === undefined
    ? index.launch?.modelBindings
    : Object.fromEntries(Object.entries(meta.modelBindings).map(([name, route]) => {
      const canonical = `${route.provider}/${route.model}${route.reasoningEffort ? `$${route.reasoningEffort}` : ''}`;
      return [name, canonical];
    }));
  return { scriptPath, subagentModel, modelBindings };
}

function buildToolSnapshot(
  service: SnapshotService,
  parent: unknown,
  run: RunRecord,
  ledger: ReturnType<typeof readLedger>,
  index: EventIndex,
): GetWorkflowRunOutput {
  const generatedAt = Date.now();
  const label = deriveLabel(run);
  const meta = launchMeta(service, run, index);
  const live = service.liveQuestions(run.runId);
  const pendingQuestions = live.length === 0 ? undefined : live.map(question => ({
    qid: question.qid,
    actor: question.actor,
    ...(question.actorName === undefined ? {} : { actorName: question.actorName }),
    question: question.question,
    ...(question.context === undefined ? {} : { context: question.context }),
    askedAt: question.askedAt,
  }));
  const holes = rebuildHoles(service, run, index);
  const terminal = TERMINAL_STATUSES.has(run.status);
  const pendingQuestionsKnown = service.active.has(run.runId) || terminal;
  const phases = projectPhases(run, index, ledger.nodes, run.status);
  const subagents = projectSubagents(run, index, ledger.actors, ledger.nodes, live.map(question => ({ qid: question.qid, actor: question.actor })));
  const artifacts = projectArtifacts(index);
  const runTimes = typeof service.journal.runTimes === 'function' ? service.journal.runTimes(run.runId) : undefined;
  const createdAt = runTimes?.createdAt ?? service.journal.firstEventTime(run.runId) ?? 0;
  const updatedAt = runTimes?.updatedAt ?? service.journal.lastEventTime(run.runId) ?? createdAt;
  const ownedByThisSession = run.parentSessionId !== undefined && run.parentSessionId === service.sessionIdOf(parent);
  const base: Omit<GetWorkflowRunOutput, 'summary'> = {
    runId: run.runId,
    label: label.label,
    labelSource: label.labelSource,
    status: run.status,
    ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }),
    ...(run.resumedFrom === undefined ? {} : { resumedFrom: run.resumedFrom }),
    ...(run.supersededBy === undefined ? {} : { supersededBy: run.supersededBy }),
    ownedByThisSession,
    ...(run.status === 'running' && ownedByThisSession && !service.active.has(run.runId) ? { possiblyInterrupted: true } : {}),
    createdAt,
    updatedAt,
    generatedAt,
    usage: projectUsage(run, ledger.nodes),
    ...(run.caps.maxConcurrency !== service.defaultConcurrency ? { maxConcurrency: run.caps.maxConcurrency } : {}),
    ...(meta.subagentModel === undefined ? {} : { subagentModel: meta.subagentModel }),
    ...(meta.modelBindings === undefined ? {} : { modelBindings: meta.modelBindings }),
    ...(meta.scriptPath === undefined ? {} : { scriptPath: describeScriptPath(service.cwdOf(parent), meta.scriptPath) }),
    actors: ledger.actors.map(actor => ({ siteId: actor.siteId, ordinal: actor.ordinal, ...(actor.name === undefined ? {} : { name: actor.name }) })),
    logTail: projectLogTail(index),
    ...(phases === undefined ? {} : { phases }),
    subagents,
    ...(ledger.actors.length > SUBAGENT_LIMIT ? { subagentsTruncated: true as const } : {}),
    health: projectHealth(run, index, ledger.nodes, pendingQuestionsKnown),
    ...(() => { const result = projectResult(run); return result === undefined ? {} : { result }; })(),
    ...(() => { const error = projectError(run); return error === undefined ? {} : { error }; })(),
    ...(pendingQuestions === undefined ? {} : { pendingQuestions }),
    ...(holes.length === 0 ? {} : { holes }),
    ...(artifacts === undefined ? {} : { artifacts }),
  };
  return { ...base, summary: summarize(base) };
}

/**
 * GetWorkflowRun 的工具投影（官方 contract 8）：只给模型该看的截面；`pendingQuestions`
 * 只含此刻真有 promise 停驻的问题。
 */
export async function toolSnapshot(service: SnapshotService, parent: unknown, run: RunRecord): Promise<GetWorkflowRunOutput> {
  const ledger = readLedger(service, run, false);
  const index = indexEvents(ledger.events, service.defaultConcurrency);
  return buildToolSnapshot(service, parent, run, ledger, index);
}

/** 一句话摘要：确定性拼装，超出 400 字时整句整句丢尾。 */
export function summarize(facts: Omit<GetWorkflowRunOutput, 'summary'>): string {
  const terminal = TERMINAL_STATUSES.has(facts.status);
  const settled = facts.usage.nodesCompleted + facts.usage.nodesFailed;
  const required = [
    `${statusClause(facts.status, facts.stopReason, facts.createdAt, facts.updatedAt, facts.generatedAt, terminal)}${phaseClause(facts.phases)}.`,
    terminal
      ? `${settled} step${settled === 1 ? '' : 's'} settled${facts.usage.nodesFailed ? `, ${facts.usage.nodesFailed} failed` : ''}, ${facts.usage.spentTokens} tokens.`
      : `${settled} of ${facts.usage.nodesObserved} dispatched steps settled${facts.usage.nodesRunning ? `, ${facts.usage.nodesRunning} running` : ''}.`,
  ];
  const optional: string[] = [];
  if (facts.error !== undefined) optional.push(`Failure: ${facts.error.code}.`);
  if (facts.health.pendingQuestionsKnown && (facts.pendingQuestions?.length ?? 0) > 0) optional.push(`${facts.pendingQuestions!.length} question${facts.pendingQuestions!.length === 1 ? '' : 's'} awaiting your answer.`);
  const waitingHoles = (facts.holes ?? []).filter(hole => hole.state === 'waiting').length;
  if (waitingHoles > 0) optional.push(`${waitingHoles} hole${waitingHoles === 1 ? '' : 's'} awaiting your code.`);
  if (facts.health.lastProgressAt !== undefined && !terminal) optional.push(`Last progress ${Math.max(0, Math.round((facts.generatedAt - facts.health.lastProgressAt) / 1000))}s ago.`);
  const primary = facts.artifacts?.find(artifact => artifact.primary === true);
  if (facts.status === 'completed' && primary !== undefined) optional.push(`Deliverable: ${primary.title ?? primary.id} (${primary.kind}, primary).`);
  if (facts.ownedByThisSession === false) optional.push('Owned by another session.');
  const sentences = [...required, ...optional];
  while (sentences.length > required.length && sentences.join(' ').length > SUMMARY_MAX_CHARS) sentences.pop();
  const text = sentences.join(' ');
  return text.length <= SUMMARY_MAX_CHARS ? text : `${text.slice(0, SUMMARY_MAX_CHARS - 1)}…`;
}

function statusClause(status: RunStatusNameLike, stopReason: RunStopReason | undefined, createdAt: number, updatedAt: number, now: number, terminal: boolean): string {
  const elapsed = Math.max(0, Math.round((updatedAt - createdAt) / 1000));
  if (!terminal) return status === 'pending' ? 'Pending, not dispatched yet' : `Running for ${Math.max(0, Math.round((now - createdAt) / 1000))}s`;
  if (status === 'completed') return `Completed in ${elapsed}s`;
  if (status === 'errored') return `Errored after ${elapsed}s`;
  const reason = stopReason ?? 'stopped';
  return `Stopped (${reason}) ${Math.max(0, Math.round((now - updatedAt) / 1000))}s ago after ${elapsed}s`;
}

function phaseClause(phases: GetWorkflowRunPhase[] | undefined): string {
  if (phases === undefined || phases.length === 0) return '';
  const index = phases.findIndex(phase => phase.state === 'current' || phase.state === 'unfinished');
  if (index < 0) return `, across ${phases.filter(phase => phase.state !== 'ahead').length} phases`;
  return `, in phase ${index + 1} of ${phases.length} (${phases[index]!.name})`;
}

type RunStatusNameLike = RunStatus;

/** UI RPC `get`：一次读取与索引 journal，在工具投影之外补充时间线/转录/看板数据。 */
export async function uiSnapshot(service: SnapshotService, parent: unknown, run: RunRecord): Promise<UiSnapshot> {
  const ledger = readLedger(service, run, true);
  const index = indexEvents(ledger.events, service.defaultConcurrency);
  const { holes: _toolHoles, ...base } = buildToolSnapshot(service, parent, run, ledger, index);
  const metadata = service.journal.metadata<{ graph?: unknown; createdAt?: number; source?: string; subagentPermission?: SubagentPermissionMode }>(run.runId);
  const defaultPerm = service.getDefaultPermission?.() ?? 'inherit';
  const effectiveRunSandbox = resolveEffectiveSandboxMode(service.ctx, parent, metadata?.subagentPermission, defaultPerm);
  const live = new Set(service.liveQuestions(run.runId).map(question => question.qid));
  const questions: UiQuestion[] = service.journal
    .questions<{
      id: string; qid?: string; actor?: string; actorName?: string; question?: string; context?: string;
      askedAt?: number; createdAt?: number; actorSiteId?: string; actorOrdinal?: number; status?: string;
    }>(run.runId)
    .filter(question => question.status !== 'answered')
    .map(question => {
      const qid = question.qid ?? question.id;
      const actor = question.actor ?? `${question.actorSiteId ?? ''}@${question.actorOrdinal ?? 0}`;
      return {
        qid,
        actor,
        ...(question.actorName === undefined ? {} : { actorName: question.actorName }),
        question: question.question ?? '',
        ...(question.context === undefined ? {} : { context: question.context }),
        askedAt: question.askedAt ?? question.createdAt ?? 0,
        actorSiteId: question.actorSiteId ?? actor.split('@')[0] ?? '',
        actorOrdinal: question.actorOrdinal ?? Number(question.actorOrdinal ?? actor.split('@')[1] ?? 0),
        live: live.has(qid),
      };
    });
  return {
    ...base,
    actors: ledger.actors.map(actor => {
      const state = typeof service.journal.actorState === 'function'
        ? service.journal.actorState<{ sandboxMode?: SubagentPermissionMode; resolvedModel?: string }>(run.runId, `${actor.siteId}@${actor.ordinal}`)
        : undefined;
      const resolvedModel = actor.resolvedModel ?? state?.resolvedModel;
      const sandboxMode = state?.sandboxMode;
      const effectiveSandboxMode = resolveEffectiveSandboxMode(
        service.ctx,
        parent,
        sandboxMode,
        metadata?.subagentPermission,
        defaultPerm,
      );
      return {
        siteId: actor.siteId,
        ordinal: actor.ordinal,
        ...(actor.name === undefined ? {} : { name: actor.name }),
        ...(actor.sessionId === undefined ? {} : { sessionId: actor.sessionId }),
        ...(resolvedModel === undefined ? {} : { resolvedModel }),
        ...(sandboxMode === undefined ? {} : { sandboxMode }),
        effectiveSandboxMode,
      };
    }),
    nodes: projectNodes(ledger.events, ledger.nodes, index),
    events: ledger.events.map(stored => ({ sequence: stored.sequence, event: stored.event, ...(stored.timeCreated === undefined ? {} : { timeCreated: stored.timeCreated }) })),
    questions,
    meta: {
      ...(metadata?.graph === undefined ? {} : { graph: metadata.graph }),
      createdAt: metadata?.createdAt ?? base.createdAt ?? 0,
      ...(metadata?.source === undefined ? {} : { source: metadata.source }),
      ...(metadata?.subagentPermission === undefined ? {} : { subagentPermission: metadata.subagentPermission }),
      effectiveSandboxMode: effectiveRunSandbox,
    },
    ...(run.scriptHash === undefined ? {} : { scriptHash: run.scriptHash }),
    ...(run.scriptText === undefined ? {} : { scriptText: run.scriptText }),
    holes: rebuildUiHoles(service, parent, run, index),
  };
}

/**
 * `uiSnapshot` 的 holes：先按 journal/引擎重建官方留白，再补 UI 三字段。`line` 只在脚本
 * 仍可编译时给出；补全会把有效脚本原地写回草稿，所以偏移在补全后依然有效。
 */
export function rebuildUiHoles(
  service: SnapshotService,
  parent: unknown,
  run: RunRecord,
  index: EventIndex,
  limit = HOLE_LIMIT,
): UiHole[] {
  if (index.holeReached.length === 0) return [];
  const metadata = service.journal.metadata<{ scriptPath?: string; scriptLineOffset?: number }>(run.runId);
  const scriptPath = metadata?.scriptPath ?? index.launch?.scriptPath;
  const draftPath = scriptPath === undefined ? undefined : describeScriptPath(service.cwdOf(parent), scriptPath);
  const lineOffset = metadata?.scriptLineOffset ?? 0;
  const sites = new Map(compiledHoles(run.scriptText).map(hole => [hole.siteId, hole]));
  const prompts = new Map(index.holeReached.map(({ event }) => [event.instance.siteId, event.prompt]));
  return rebuildHoles(service, run, index, limit).map(hole => {
    const site = sites.get(hole.siteId);
    const prompt = prompts.get(hole.siteId);
    return {
      ...hole,
      ...(prompt === undefined ? {} : { prompt }),
      ...(draftPath === undefined ? {} : { draftPath }),
      ...(site === undefined ? {} : { line: site.line + lineOffset }),
    };
  });
}

/** journal 节点行 + 事件相位 → UI 节点（`phase` / `outcome` 是展示层的状态词）。 */
export function projectNodes(
  events: readonly StoredEvent[],
  nodes: readonly NodeRecord[],
  index: EventIndex = indexEvents(events, 1),
): UiRunNode[] {
  return nodes.map(node => {
    const trace = index.nodes.get(key(node.siteId, node.ordinal));
    const phase: UiRunNode['phase'] = trace?.lastLifecycle === 'node-settled'
      ? 'settled'
      : trace?.lastLifecycle === 'node-waiting'
        ? 'waiting'
        : trace?.lastLifecycle === 'node-executing'
          ? 'executing'
          : trace?.lastLifecycle === 'node-repairing'
            ? 'repairing'
            : trace?.lastLifecycle === 'node-nudged'
              ? 'nudged'
              : trace?.lastLifecycle === 'node-dispatched'
                ? 'dispatched'
                : trace?.lastLifecycle === 'node-queued'
                  ? 'queued'
                  : node.status === 'completed' ? 'settled' : node.status === 'failed' ? 'settled' : 'dispatched';
    const settlement = [...index.settlements].reverse().find(entry => entry.key === key(node.siteId, node.ordinal));
    const outcome: UiRunNode['outcome'] = settlement?.outcome ?? (node.status === 'completed' ? 'ok' : node.status === 'failed' ? 'failed' : undefined);
    return {
      phase,
      ...(outcome === undefined ? {} : { outcome }),
      siteId: node.siteId,
      ordinal: node.ordinal,
      kind: node.kind,
      ...(trace?.phaseName === undefined ? {} : { phaseName: trace.phaseName }),
      status: node.status,
      ...(node.stats === undefined ? {} : { stats: node.stats }),
      ...(node.result === undefined ? {} : { result: node.result }),
      ...(node.error === undefined ? {} : { failure: node.error }),
      ...(node.messageBoundary === undefined ? {} : { messageBoundary: node.messageBoundary }),
      ...(node.actorSiteId === undefined ? {} : { actorSiteId: node.actorSiteId }),
      ...(node.actorOrdinal === undefined ? {} : { actorOrdinal: node.actorOrdinal }),
      ...(node.actorSeq === undefined ? {} : { actorSeq: node.actorSeq }),
    };
  });
}
