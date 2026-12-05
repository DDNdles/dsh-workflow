import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Maximize2, Play, Square, Workflow, X } from 'lucide-react';
import de from '../../locale/de.json' with { type: 'json' };
import en from '../../locale/en.json' with { type: 'json' };
import es from '../../locale/es.json' with { type: 'json' };
import fr from '../../locale/fr.json' with { type: 'json' };
import ja from '../../locale/ja.json' with { type: 'json' };
import pt from '../../locale/pt.json' with { type: 'json' };
import ru from '../../locale/ru.json' with { type: 'json' };
import zh from '../../locale/zh.json' with { type: 'json' };
import { buildWorkflowTimeline } from '../../vendor/zcode/presentation/ui/components/workflow-timeline/timeline-model.js';
import { flattenDictionary } from './locale.js';
import { ApprovalCard, ApprovalDetail } from './approval.js';
import { WorkflowArtifactStrip } from './artifacts-ui.js';
import { RemoteCallError, rpc } from './rpc.js';
import { RunDetail } from './run-detail.js';
import { WorkflowSettingsSection } from './settings.js';
import { ZCODE_CSS } from './styles.js';
import { WorkflowStatusDot, WorkflowTimeline, normalizeTimelineGraph, statusLabel, timelineRun } from './timeline.js';
import { WorkflowWhaleAvatar, type WhaleAvatarStatus } from './whale-avatar.js';

export { RemoteCallError, rpc } from './rpc.js';

const NS = 'dsh-workflow';
const PANEL_ID = 'dsh-workflow';
const TAB_ID = 'dsh-workflow-run';
const TAB_KIND = 'dshWorkflowRun';
const WORKFLOW_COMMAND_NAME = 'workflow';

export function WorkflowCommandIcon({ size }: { size?: number }) {
  return <Workflow size={size ?? 14} strokeWidth={1.75} />;
}

/** Case-insensitive substring or subsequence match against a localized command label. */
export function matchesCommandLabel(label: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return false;
  const haystack = label.toLowerCase();
  if (haystack.includes(needle)) return true;
  let at = 0;
  for (const ch of needle) {
    const found = haystack.indexOf(ch, at);
    if (found < 0) return false;
    at = found + 1;
  }
  return true;
}

/**
 * Give the host-registered `/workflow` slash command the same localized face
 * (icon + label + alias + description) as DSH's built-in commands in the `/` menu.
 * DSH's `dsh-client-ui-commands` only applies `builtinRowFace` to its 6 hardcoded
 * first-party commands and throws on host/contribution name collisions, so we
 * wrap `commandUi.candidates` within a Cordis effect and restore it on dispose.
 */
function registerWorkflowCommandFace(ctx: any, t: Translator): void {
  if (typeof ctx?.inject !== 'function') return;
  ctx.inject(['commandUi'], (scope: any) => {
    const commandUi = scope?.commandUi ?? scope?.get?.('commandUi');
    if (!commandUi || typeof commandUi.candidates !== 'function') return;
    const ownDesc = Object.getOwnPropertyDescriptor(commandUi, 'candidates');
    const proto = Object.getPrototypeOf(commandUi);
    const original = ownDesc ? ownDesc.value : proto?.candidates ?? commandUi.candidates;
    if (typeof original !== 'function') return;

    let disposed = false;
    const decorate = (row: any) => ({
      ...row,
      label: t('command.label'),
      description: t('command.description'),
      icon: WorkflowCommandIcon,
    });

    const wrapped = async function (this: any, session: any, req: any) {
      const rows = await original.call(this, session, req);
      if (disposed || !Array.isArray(rows)) return rows;

      let matched = false;
      const next = rows.map((row: any) => {
        if (row?.name !== WORKFLOW_COMMAND_NAME) return row;
        matched = true;
        return decorate(row);
      });
      if (matched) return next;

      const query = typeof req?.query === 'string' ? req.query : '';
      const label = t('command.label');
      if (!query || !matchesCommandLabel(label, query)) return next;

      const sessionId = typeof session?.sessionId === 'string' ? session.sessionId : '';
      const descriptor = sessionId ? this?.directory?.resolve?.(sessionId, WORKFLOW_COMMAND_NAME) : undefined;
      if (!descriptor) return next;
      if (req?.position !== 'leading' && descriptor.input !== undefined) return next;

      return [
        ...next,
        decorate({
          name: descriptor.name,
          description: descriptor.description,
          ...(descriptor.input !== undefined ? { hint: descriptor.input.hint } : {}),
        }),
      ];
    };

    scope.effect(() => {
      commandUi.candidates = wrapped;
      return () => {
        disposed = true;
        const currentDesc = Object.getOwnPropertyDescriptor(commandUi, 'candidates');
        if (currentDesc?.value === wrapped) {
          if (ownDesc) Object.defineProperty(commandUi, 'candidates', ownDesc);
          else delete commandUi.candidates;
        }
      };
    });
  });
}

// Package-level dsh.client.inject loads modules; Cordis inject grants service access.
export const inject = ['connection', 'locale', 'slots', 'sidebarRight', 'sidebarRightTabs', 'uiWorkspace'];

type Translator = (key: string, params?: Record<string, unknown>) => string;

/** Access answer for one endpoint on the global resource and (when known) the Session resource. */
export function useAccess(props: any, sessionId: string | undefined, endpoint: string): boolean {
  const action = `dshWorkflow/${endpoint}`;
  // Both Hooks must run on every render (Hook order); a missing prop is stable for the
  // lifetime of a slot body, so the conditional call itself never changes between renders.
  const global = typeof props?.useRemoteAccess === 'function' ? props.useRemoteAccess(action) : true;
  const scoped = typeof props?.useSessionAccess === 'function' ? props.useSessionAccess(sessionId ?? '', action) : true;
  return global !== false && scoped !== false;
}

export interface SessionListState {
  value?: any;
  error: string;
  loading: boolean;
}

/**
 * One list+wait loop per Session, shared by the center, the turn cards and the run
 * tab. Subscribers retain/release the store; the loop stops with the last release.
 */
export class SessionStore {
  state: SessionListState = { error: '', loading: false };
  private listeners = new Set<(state: SessionListState) => void>();
  private controller: AbortController | undefined;
  private refs = 0;

  constructor(readonly ctx: any, readonly sessionId: string) {}

  subscribe(listener: (state: SessionListState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => { this.listeners.delete(listener); };
  }

  retain(): void {
    this.refs += 1;
    if (!this.controller && this.sessionId) this.start();
  }

  release(): void {
    this.refs = Math.max(0, this.refs - 1);
    if (this.refs === 0) this.stop();
  }

  private publish(state: SessionListState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }

  private start(): void {
    const controller = new AbortController();
    this.controller = controller;
    void this.loop(controller);
  }

  private stop(): void {
    this.controller?.abort();
    this.controller = undefined;
  }

  private async loop(controller: AbortController): Promise<void> {
    let cursor = 0;
    while (!controller.signal.aborted) {
      try {
        const result = await rpc(this.ctx, this.sessionId, 'list', {}, controller.signal);
        if (controller.signal.aborted) return;
        cursor = typeof result?.cursor === 'number' ? result.cursor : cursor;
        this.publish({ value: result, error: '', loading: false });
        const next = await rpc(this.ctx, this.sessionId, 'wait', { cursor }, controller.signal);
        if (controller.signal.aborted) return;
        if (typeof next === 'number') cursor = next;
        else if (typeof next?.cursor === 'number') cursor = next.cursor;
      } catch (cause) {
        if (controller.signal.aborted) return;
        this.publish({ ...this.state, error: cause instanceof Error ? cause.message : String(cause), loading: false });
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 1800);
          controller.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    }
  }

  async refresh(): Promise<void> {
    if (!this.sessionId) return;
    try {
      const result = await rpc(this.ctx, this.sessionId, 'list', {});
      this.publish({ value: result, error: '', loading: false });
    } catch (cause) {
      this.publish({ ...this.state, error: cause instanceof Error ? cause.message : String(cause), loading: false });
    }
  }
}

let stores = new WeakMap<object, Map<string, SessionStore>>();

export function __resetWorkflowStores(): void {
  stores = new WeakMap();
}

export function sessionStoreFor(ctx: any, sessionId: string): SessionStore {
  let bySession = stores.get(ctx);
  if (!bySession) { bySession = new Map(); stores.set(ctx, bySession); }
  let store = bySession.get(sessionId);
  if (!store) { store = new SessionStore(ctx, sessionId); bySession.set(sessionId, store); }
  return store;
}

function useWorkflowList(ctx: any, sessionId: string) {
  const [state, setState] = useState<SessionListState>({ error: '', loading: Boolean(sessionId) });
  useEffect(() => {
    if (!sessionId) { setState({ error: '', loading: false }); return; }
    const store = sessionStoreFor(ctx, sessionId);
    setState(store.state);
    const unsubscribe = store.subscribe(setState);
    store.retain();
    return () => { unsubscribe(); store.release(); };
  }, [ctx, sessionId]);
  const store = sessionId ? sessionStoreFor(ctx, sessionId) : undefined;
  return { ...state, refresh: () => store?.refresh() };
}

function useRunSnapshot(ctx: any, sessionId: string, runId: string, cursor: number) {
  const [state, setState] = useState<{ value?: any; error: string; code: string; loading: boolean }>({ error: '', code: '', loading: false });
  useEffect(() => {
    if (!sessionId || !runId) { setState({ error: '', code: '', loading: false }); return; }
    const controller = new AbortController();
    setState(current => ({ ...current, loading: current.value === undefined }));
    void rpc(ctx, sessionId, 'get', { runId }, controller.signal).then((value: any) => {
      if (!controller.signal.aborted) setState({ value, error: '', code: '', loading: false });
    }).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      const code = cause instanceof RemoteCallError ? cause.code : '';
      setState(current => ({
        value: current.value,
        error: cause instanceof Error ? cause.message : String(cause),
        code,
        loading: false,
      }));
    });
    return () => controller.abort();
  }, [ctx, sessionId, runId, cursor]);
  return state;
}

/** Runs a turn card should show: live, queued, or a stopped run that can resume. */
export function selectActiveRuns(runs: any[]): any[] {
  return (runs ?? [])
    .filter((run: any) => run && (run.status === 'running' || run.status === 'pending' || (run.status === 'stopped' && run.stopReason !== 'superseded')))
    .sort((left: any, right: any) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
}

export interface TurnCardView {
  runId: string;
  title: string;
  status: string;
  progressLabel: string;
  actors: { name: string; state: string }[];
  pendingQuestions: number;
  holes: number;
  lastEventType?: string;
  lastEventAt?: number;
  error: string;
}

/** Everything the turn card says, derived only from the list UI row. */
export function buildTurnCardView(run: any, t: Translator): TurnCardView {
  const progress = run?.progress ?? {};
  const settled = progress.nodesSettled ?? run?.nodesSettled ?? 0;
  const observed = progress.nodesObserved ?? run?.nodesObserved ?? 0;
  const running = progress.nodesRunning ?? 0;
  const failed = progress.nodesFailed ?? 0;
  const actors = (run?.actorsSummary ?? []).slice(0, 6).map((actor: any) => ({
    name: actor?.name ?? actor?.siteId ?? '?',
    state: actor?.state ?? 'pending',
  }));
  const error = run?.failure?.message ?? run?.error?.message ?? (run?.status === 'errored' ? t('status.errored') : '');
  return {
    runId: String(run?.runId ?? ''),
    title: run?.name ?? run?.label ?? String(run?.runId ?? ''),
    status: run?.status ?? 'pending',
    progressLabel: t('chat.progress', { settled, observed, running, failed }),
    actors,
    pendingQuestions: run?.pendingQuestionCount ?? 0,
    holes: run?.holeCount ?? 0,
    ...(run?.lastEvent?.type ? { lastEventType: run.lastEvent.type } : {}),
    ...(typeof run?.lastEvent?.at === 'number' ? { lastEventAt: run.lastEvent.at } : {}),
    error,
  };
}

const LAST_RUN_PREFIX = 'dsh-workflow:last-run:';
const LAST_RUN_NAME_PREFIX = 'dsh-workflow:last-run-name:';
const LAST_SESSION_KEY = 'dsh-workflow:last-session';

interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Renderer `localStorage`; absent in SSR tests and swallowed when storage is blocked. */
function uiStore(): KeyValueStore | undefined {
  try {
    const store = (globalThis as { localStorage?: KeyValueStore }).localStorage;
    return store && typeof store.getItem === 'function' && typeof store.setItem === 'function' ? store : undefined;
  } catch {
    return undefined;
  }
}

function readStored(key: string): string {
  try { return uiStore()?.getItem(key) ?? ''; } catch { return ''; }
}

function writeStored(key: string, value: string): void {
  try { uiStore()?.setItem(key, value); } catch { /* quota or blocked storage must not break the panel */ }
}

function cleanRunLabel(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || /^dwfrun-[a-f0-9-]+$/i.test(text)) return '';
  return text;
}

export function rememberRun(sessionId: string, runId: string, runName?: string) {
  if (!sessionId || !runId) return;
  const label = cleanRunLabel(runName);
  lastRunBySession.set(sessionId, runId);
  if (label) {
    lastRunNameByRunId.set(runId, label);
    writeStored(LAST_RUN_NAME_PREFIX + runId, label);
  }
  lastRunTab = { sessionId, runId, ...(label ? { runName: label } : {}) };
  writeStored(LAST_SESSION_KEY, sessionId);
  writeStored(LAST_RUN_PREFIX + sessionId, runId);
}

const lastRunBySession = new Map<string, string>();
const lastRunNameByRunId = new Map<string, string>();
/**
 * The sidebar keeps no navigation params across a reload and the slot body gets no
 * session id, so the last opened (session, run) pair is the identity fallback. The
 * pair is mirrored into `localStorage` so a renderer reload restores it too.
 */
let lastRunTab: { sessionId: string; runId: string; runName?: string } | undefined;

/** The run last opened for a session: in-memory first, then the persisted value. */
export function lastRunFor(sessionId: string): string {
  if (!sessionId) return '';
  const remembered = lastRunBySession.get(sessionId);
  if (remembered) return remembered;
  const stored = readStored(LAST_RUN_PREFIX + sessionId);
  if (stored) lastRunBySession.set(sessionId, stored);
  return stored;
}

export function lastRunNameFor(runId: string): string {
  if (!runId) return '';
  const remembered = lastRunNameByRunId.get(runId);
  if (remembered) return remembered;
  const stored = cleanRunLabel(readStored(LAST_RUN_NAME_PREFIX + runId));
  if (stored) lastRunNameByRunId.set(runId, stored);
  return stored;
}

export function __resetLastRunTabs(): void {
  lastRunBySession.clear();
  lastRunNameByRunId.clear();
  lastRunTab = undefined;
}

/**
 * The run tab identity: navigation params when present, then an explicitly picked run,
 * then the last run remembered for this session (and, when the params are gone after a
 * reload, the remembered session itself).
 */
export function resolveRunTabIdentity(
  params: { sessionId?: string; runId?: string } | undefined,
  propsSessionId: string | undefined,
  picked: string,
): { sessionId: string; runId: string } {
  const sessionId = params?.sessionId || propsSessionId || lastRunTab?.sessionId || readStored(LAST_SESSION_KEY) || '';
  const remembered = lastRunFor(sessionId) || (lastRunTab?.sessionId === sessionId ? lastRunTab?.runId ?? '' : '');
  return { sessionId, runId: params?.runId || picked || remembered || '' };
}

function openRunTab(ctx: any, sessionId: string, runId: string, runName?: string) {
  const label = cleanRunLabel(runName);
  rememberRun(sessionId, runId, label);
  ctx.sidebarRight?.openTab?.(TAB_KIND, { params: { sessionId, runId, ...(label ? { runName: label } : {}) } });
}

export function hasSidebarChatBridge(): boolean {
  const bridges = globalThis as {
    __DSH_SIDEBAR_CHAT__?: { openSession?: unknown };
    __DSH_READONLY_CHAT__?: { openSession?: unknown };
  };
  return (
    typeof bridges.__DSH_SIDEBAR_CHAT__?.openSession === 'function' ||
    typeof bridges.__DSH_READONLY_CHAT__?.openSession === 'function'
  );
}

export function openActorConversationTab(
  _ctx: any,
  parentSessionId: string | undefined,
  childSessionId: string,
  label?: string,
): boolean {
  if (!childSessionId) return false;
  const globalBridges = globalThis as {
    __DSH_SIDEBAR_CHAT__?: {
      openSession?: (options: {
        sessionId: string;
        parentSessionId?: string;
        title?: string;
        mode?: string;
        preferNewPane?: boolean;
      }) => void;
    };
    __DSH_READONLY_CHAT__?: {
      openSession?: (options: {
        sessionId: string;
        parentSessionId?: string;
        title?: string;
        mode?: string;
        preferNewPane?: boolean;
      }) => void;
    };
  };
  const sidebarBridge = globalBridges.__DSH_SIDEBAR_CHAT__ ?? globalBridges.__DSH_READONLY_CHAT__;
  if (typeof sidebarBridge?.openSession !== 'function') {
    return false;
  }
  sidebarBridge.openSession({
    sessionId: childSessionId,
    ...(parentSessionId ? { parentSessionId } : {}),
    ...(label ? { title: label } : {}),
    mode: 'unknown',
    preferNewPane: false,
  });
  return true;
}

function actorSessionIdForPill(snapshot: any, pill: any): string | undefined {
  if (!pill?.instance) return undefined;
  const actors: any[] = snapshot?.actors ?? [];
  const match = actors.find(
    (actor) =>
      actor?.siteId === pill.instance.siteId &&
      Number(actor?.ordinal ?? 0) === Number(pill.instance.ordinal ?? 0),
  );
  return typeof match?.sessionId === 'string' && match.sessionId ? match.sessionId : undefined;
}

function cardKindKey(status: string, stopReason?: string, supersededBy?: string): string {
  if (supersededBy || stopReason === 'superseded') return 'card.kind.superseded';
  if (status === 'running') return 'card.kind.running';
  if (status === 'completed' || status === 'done') return 'card.kind.completed';
  if (status === 'stopped') return 'card.kind.stopped';
  if (status === 'errored' || status === 'failed') return 'card.kind.errored';
  return 'card.kind.pending';
}

function normalizeActorState(state: string): WhaleAvatarStatus {
  if (state === 'done' || state === 'completed') return 'done';
  if (state === 'failed' || state === 'errored') return 'failed';
  if (state === 'running' || state === 'executing' || state === 'repairing' || state === 'nudged') return 'running';
  return 'pending';
}

function WorkflowTurnRunCard({
  ctx,
  sessionId,
  run,
  cursor,
  t,
  canStop,
  canResume,
  onAct,
}: {
  ctx: any;
  sessionId: string;
  run: any;
  cursor: number;
  t: Translator;
  canStop: boolean;
  canResume: boolean;
  onAct: (runId: string, endpoint: string) => void;
}) {
  const view = buildTurnCardView(run, t);
  const snapshot = useRunSnapshot(ctx, sessionId, view.runId, cursor);
  const snap = snapshot.value;
  const graph = snap?.meta?.graph;

  const model = useMemo(() => {
    if (!graph) return null;
    try {
      return buildWorkflowTimeline(normalizeTimelineGraph(graph), timelineRun(snap));
    } catch {
      return null;
    }
  }, [graph, snap]);

  const effectiveStatus = snap?.status ?? view.status;
  const stopReason = snap?.stopReason ?? run?.stopReason;
  const supersededBy = snap?.supersededBy ?? run?.supersededBy;
  const phaseCount = model?.stations?.length ?? snap?.phases?.length ?? 0;
  const agentCount = (snap?.actors ?? []).length || view.actors.length;
  const subagentModel = snap?.subagentModel ?? run?.subagentModel;
  const summaryParts: string[] = [];
  if (phaseCount > 0) summaryParts.push(t('card.phases', { count: phaseCount }));
  if (agentCount > 0) summaryParts.push(t('card.agents', { count: agentCount }));
  if (subagentModel) summaryParts.push(String(subagentModel));
  const summaryText = summaryParts.length > 0 ? summaryParts.join(' · ') : view.progressLabel;

  return (
    <div className="dwf-turncard-z" data-run-id={view.runId} data-status={effectiveStatus}>
      <div className="dwf-card-header">
        <div className="dwf-card-head-left">
          <span className={`dwf-card-icon ${effectiveStatus === 'running' ? 'is-running' : ''}`.trim()}>
            <Workflow size={15} />
          </span>
          <span className="dwf-card-kind">{t(cardKindKey(effectiveStatus, stopReason, supersededBy))}</span>
          <span className="dwf-card-title" title={view.title}>{view.title}</span>
        </div>

        <div className="dwf-card-head-right">
          <span className="dwf-card-stats dwf-num">{summaryText}</span>
          {effectiveStatus === 'running' ? (
            <button
              aria-label={t('run.stop')}
              className="dwf-card-expand-btn"
              disabled={!canStop}
              onClick={() => onAct(view.runId, 'stop')}
              title={t('run.stop')}
              type="button"
            >
              <Square size={12} />
            </button>
          ) : null}
          {effectiveStatus === 'stopped' && stopReason !== 'superseded' && !supersededBy ? (
            <button
              aria-label={t('run.resume')}
              className="dwf-card-expand-btn"
              disabled={!canResume}
              onClick={() => onAct(view.runId, 'resume')}
              title={t('run.resume')}
              type="button"
            >
              <Play size={12} />
            </button>
          ) : null}
          <button
            aria-label={t('chat.openRun')}
            className="dwf-card-expand-btn"
            onClick={() => openRunTab(ctx, sessionId, view.runId, view.title)}
            title={t('chat.openRun')}
            type="button"
          >
            <Maximize2 size={14} />
          </button>
        </div>
      </div>

      {graph && snap ? (
        <WorkflowTimeline
          graph={graph}
          onOpenMore={() => openRunTab(ctx, sessionId, view.runId, view.title)}
          {...(hasSidebarChatBridge()
            ? {
                onOpenPill: (pill) => {
                  const childSessionId = actorSessionIdForPill(snap, pill);
                  if (childSessionId) {
                    openActorConversationTab(ctx, run?.ownerSessionId || sessionId, childSessionId, pill.lane?.name ?? pill.instance?.siteId);
                  }
                },
              }
            : {})}
          onSelectStation={() => openRunTab(ctx, sessionId, view.runId, view.title)}
          snapshot={snap}
          t={t}
        />
      ) : (
        <>
          {view.actors.length > 0 ? (
            <div className="dwf-chat-actors">
              {view.actors.map((actor, index) => {
                const st = normalizeActorState(actor.state);
                const canOpen = hasSidebarChatBridge();
                return (
                  <button
                    className={`dwf-pill dwf-pill-md ${canOpen ? 'dwf-pill-openable' : ''}`.trim()}
                    data-status={st}
                    disabled={!canOpen}
                    key={`${actor.name}:${index}`}
                    onClick={canOpen ? () => openRunTab(ctx, sessionId, view.runId, view.title) : undefined}
                    style={{ width: 'auto', maxWidth: 180 }}
                    type="button"
                  >
                    <WorkflowWhaleAvatar
                      avatarIndex={index}
                      name={actor.name}
                      showCompletionMark={st === 'done'}
                      size={18}
                      status={st}
                    />
                    <span className="dwf-pill-name">{actor.name}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
          <div className="dwf-card-fallback-row">
            <span>{view.progressLabel}</span>
            {view.lastEventType ? (
              <span>
                · {view.lastEventType}
                {view.lastEventAt ? ` · ${new Date(view.lastEventAt).toLocaleTimeString()}` : ''}
              </span>
            ) : null}
            {view.pendingQuestions > 0 ? (
              <span className="dwf-chip is-accent">{t('chat.questions', { count: view.pendingQuestions })}</span>
            ) : null}
            {view.holes > 0 ? (
              <span className="dwf-chip is-warn">{t('chat.holes', { count: view.holes })}</span>
            ) : null}
          </div>
        </>
      )}

      {(snap?.artifacts?.length ?? 0) > 0 ? (
        <WorkflowArtifactStrip
          artifacts={snap.artifacts}
          onOpen={() => openRunTab(ctx, sessionId, view.runId, view.title)}
          t={t}
        />
      ) : null}

      {view.error ? (
        <div className="dwf-error-banner">{view.error}</div>
      ) : null}
    </div>
  );
}

/**
 * Conversation turn card: renders active or resumable workflow runs inline with the
 * ZCode horizontal timeline card header, whale pills, and artifact strip.
 */
export function WorkflowTurnCard(props: any) {
  const { ctx, t } = props;
  const sessionId = typeof props.sessionId === 'string' && props.sessionId
    ? props.sessionId
    : (typeof props.session?.id === 'string' ? props.session.id : '');
  const { value, error, refresh } = useWorkflowList(ctx, sessionId);
  const [actionError, setActionError] = useState('');
  const canApprove = useAccess(props, sessionId, 'approve');
  const canStop = useAccess(props, sessionId, 'stop');
  const canResume = useAccess(props, sessionId, 'resume');
  const approvals: any[] = (value?.approvals ?? []).filter((approval: any) => approval?.native !== true);
  const runs = selectActiveRuns(value?.runs ?? []).filter((run: any) => run.ownedByThisSession !== false).slice(0, 3);
  if (!runs.length && !approvals.length) return null;
  const act = async (runId: string, endpoint: string) => {
    setActionError('');
    try {
      await rpc(ctx, sessionId, endpoint, { runId });
      await refresh();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  return (
    <div aria-label={t('run.title')} className="dwf-turncard-list" data-testid="workflow-turn-card">
      {(error || actionError) ? (
        <div className="dwf-error-banner">{actionError || error}</div>
      ) : null}
      {approvals.map((approval: any) => (
        <ApprovalCard
          key={approval.id}
          approval={approval}
          ctx={ctx}
          t={t}
          rpc={(endpoint, payload, signal) => rpc(ctx, sessionId, endpoint, payload, signal)}
          onChanged={refresh}
          onError={setActionError}
          disabled={!canApprove}
          defaultPermission={value?.settings?.defaultSubagentPermission}
        />
      ))}
      {runs.map((run: any) => (
        <WorkflowTurnRunCard
          canResume={canResume}
          canStop={canStop}
          ctx={ctx}
          cursor={value?.cursor ?? 0}
          key={run.runId}
          onAct={(id, ep) => void act(id, ep)}
          run={run}
          sessionId={sessionId}
          t={t}
        />
      ))}
    </div>
  );
}

/** Runs shown in the compact composer dock: active runs plus the most recent non-superseded session run. */
export function selectDockRuns(runs: any[]): any[] {
  const owned = (runs ?? [])
    .filter((run: any) => run && run.ownedByThisSession !== false && run.stopReason !== 'superseded' && !run.supersededBy)
    .sort((left: any, right: any) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
  const active = owned.filter((run: any) => run.status === 'running' || run.status === 'pending');
  if (active.length > 0) return active.slice(0, 4);
  return owned.slice(0, 1);
}

function dockStatusTone(status: string): string {
  if (status === 'completed' || status === 'done') return 'is-done';
  if (status === 'running' || status === 'pending') return 'is-running';
  if (status === 'errored' || status === 'failed') return 'is-failed';
  return 'is-pending';
}

function DockRunTimeline({
  ctx,
  sessionId,
  run,
  cursor,
  t,
}: {
  ctx: any;
  sessionId: string;
  run: any;
  cursor: number;
  t: Translator;
}) {
  const view = buildTurnCardView(run, t);
  const snapshot = useRunSnapshot(ctx, sessionId, view.runId, cursor);
  const snap = snapshot.value;
  const graph = snap?.meta?.graph;
  const ownerSessionId = run?.ownerSessionId || sessionId;

  if (graph && snap) {
    return (
      <div className="dwf-input-dock-timeline" data-testid="workflow-input-dock-timeline">
        <WorkflowTimeline
          graph={graph}
          onOpenMore={() => openRunTab(ctx, sessionId, view.runId, view.title)}
          {...(hasSidebarChatBridge()
            ? {
                onOpenPill: (pill) => {
                  const childSessionId = actorSessionIdForPill(snap, pill);
                  if (childSessionId) {
                    openActorConversationTab(ctx, ownerSessionId, childSessionId, pill.lane?.name ?? pill.instance?.siteId);
                  }
                },
              }
            : {})}
          onSelectStation={() => openRunTab(ctx, sessionId, view.runId, view.title)}
          snapshot={snap}
          t={t}
        />
      </div>
    );
  }

  return (
    <div className="dwf-input-dock-fallback">
      {view.actors.length > 0 ? (
        <div className="dwf-input-dock-actors">
          {view.actors.map((actor, index) => {
            const st = normalizeActorState(actor.state);
            const canOpen = hasSidebarChatBridge();
            return (
              <button
                className={`dwf-pill dwf-pill-row ${canOpen ? 'dwf-pill-openable' : ''}`.trim()}
                data-status={st}
                disabled={!canOpen}
                key={`${view.runId}:${actor.name}:${index}`}
                onClick={canOpen ? () => openRunTab(ctx, sessionId, view.runId, view.title) : undefined}
                style={{ width: 'auto', maxWidth: 168, height: 26 }}
                type="button"
              >
                <WorkflowWhaleAvatar
                  avatarIndex={index}
                  name={actor.name}
                  showCompletionMark={st === 'done'}
                  size={16}
                  status={st}
                />
                <span className="dwf-pill-name">{actor.name}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="dwf-input-dock-loading">
          {snapshot.loading ? t('run.loading') : view.progressLabel}
        </div>
      )}
    </div>
  );
}

/**
 * Compact composer dock card (`conversation.input.dock`), modeled after DSH's TodoPanel and ZCode's
 * horizontal workflow card: floats directly above the chat input box with expandable scrollable graph.
 */
export function WorkflowInputDock(props: any) {
  const { ctx, t } = props;
  const sessionId = typeof props.sessionId === 'string' && props.sessionId
    ? props.sessionId
    : (typeof props.session?.id === 'string' ? props.session.id : '');
  const { value, refresh } = useWorkflowList(ctx, sessionId);
  const [collapsed, setCollapsed] = useState(true);
  const [selectedRunId, setSelectedRunId] = useState('');
  const [dismissedKey, setDismissedKey] = useState('');
  const [busyRunId, setBusyRunId] = useState('');
  const canStop = useAccess(props, sessionId, 'stop');
  const canResume = useAccess(props, sessionId, 'resume');

  const runs = useMemo(() => selectDockRuns(value?.runs ?? []), [value?.runs]);
  const primary = runs.find((item: any) => item.runId === selectedRunId) ?? runs[0];
  if (!sessionId || !primary) return null;

  const isLive = primary.status === 'running' || primary.status === 'pending';
  const terminalKey = `${primary.runId}:${primary.status}:${primary.updatedAt ?? 0}`;
  if (!isLive && dismissedKey === terminalKey) return null;

  const primaryView = buildTurnCardView(primary, t);
  const tone = dockStatusTone(primaryView.status);

  const act = async (runId: string, endpoint: 'stop' | 'resume') => {
    setBusyRunId(runId);
    try {
      await rpc(ctx, sessionId, endpoint, { runId });
      await refresh();
    } catch {
      // Errors surface in the run detail tab.
    } finally {
      setBusyRunId('');
    }
  };

  return (
    <section
      aria-label={t('run.title')}
      className="dwf-input-dock"
      data-status={primaryView.status}
      data-testid="workflow-input-dock"
    >
      <div className="dwf-input-dock-body">
        <div className="dwf-input-dock-head">
          <button
            aria-expanded={!collapsed}
            className="dwf-input-dock-toggle"
            onClick={() => setCollapsed((prev) => !prev)}
            type="button"
          >
            <span aria-hidden="true" className="dwf-input-dock-lead">
              <Workflow size={15} />
            </span>
            <span className="dwf-input-dock-title" title={primaryView.title}>
              {primaryView.title}
            </span>
            <span className="dwf-input-dock-meta dwf-num">
              <WorkflowStatusDot size={12} tone={tone} />
              <span>{statusLabel(primaryView.status, t)}</span>
              <span>· {primaryView.progressLabel}</span>
              {primaryView.pendingQuestions > 0 ? (
                <span className="dwf-chip is-accent">{t('chat.questions', { count: primaryView.pendingQuestions })}</span>
              ) : null}
              {primaryView.holes > 0 ? (
                <span className="dwf-chip is-warn">{t('chat.holes', { count: primaryView.holes })}</span>
              ) : null}
            </span>
          </button>

          <div className="dwf-input-dock-actions">
            {primaryView.status === 'running' && canStop ? (
              <button
                aria-label={t('run.stop')}
                className="dwf-input-dock-btn"
                disabled={busyRunId === primaryView.runId}
                onClick={() => void act(primaryView.runId, 'stop')}
                title={t('run.stop')}
                type="button"
              >
                <Square size={11} />
              </button>
            ) : null}
            {primaryView.status === 'stopped' && primary.stopReason !== 'superseded' && canResume ? (
              <button
                aria-label={t('run.resume')}
                className="dwf-input-dock-btn"
                disabled={busyRunId === primaryView.runId}
                onClick={() => void act(primaryView.runId, 'resume')}
                title={t('run.resume')}
                type="button"
              >
                <Play size={12} />
              </button>
            ) : null}
            <button
              aria-label={t('chat.openRun')}
              className="dwf-input-dock-btn"
              onClick={() => openRunTab(ctx, sessionId, primaryView.runId, primaryView.title)}
              title={t('chat.openRun')}
              type="button"
            >
              <Maximize2 size={13} />
            </button>
            <button
              aria-label={collapsed ? t('common.expand') : t('common.collapse')}
              className="dwf-input-dock-btn"
              onClick={() => setCollapsed((prev) => !prev)}
              title={collapsed ? t('common.expand') : t('common.collapse')}
              type="button"
            >
              {collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
            {!isLive ? (
              <button
                aria-label={t('common.close')}
                className="dwf-input-dock-btn"
                onClick={() => setDismissedKey(terminalKey)}
                title={t('common.close')}
                type="button"
              >
                <X size={13} />
              </button>
            ) : null}
          </div>
        </div>

        {!collapsed ? (
          <div className="dwf-input-dock-list">
            {runs.length > 1 ? (
              <div className="dwf-input-dock-tabs">
                {runs.map((run: any) => {
                  const view = buildTurnCardView(run, t);
                  const runTone = dockStatusTone(view.status);
                  const active = view.runId === primaryView.runId;
                  return (
                    <button
                      className={`dwf-input-dock-tab ${active ? 'is-active' : ''}`.trim()}
                      key={view.runId}
                      onClick={() => setSelectedRunId(view.runId)}
                      type="button"
                    >
                      <WorkflowStatusDot size={12} tone={runTone} />
                      <span className="dwf-input-dock-tab-name">{view.title}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
            <DockRunTimeline
              ctx={ctx}
              cursor={value?.cursor ?? 0}
              run={primary}
              sessionId={sessionId}
              t={t}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}

function WorkflowRunTab(props: any) {
  const { tab } = props.useTabInfo();
  const params = tab?.navigation?.params ?? {};
  const [picked, setPicked] = useState('');
  const { sessionId, runId } = resolveRunTabIdentity(params, props.sessionId, picked);
  useEffect(() => {
    if (params.sessionId && params.runId) rememberRun(params.sessionId, params.runId, params.runName);
  }, [params.sessionId, params.runId, params.runName]);
  const { value: list, error, refresh } = useWorkflowList(props.ctx, sessionId);
  const run = (list?.runs ?? []).find((item: any) => item.runId === runId);
  const snapshot = useRunSnapshot(props.ctx, sessionId, runId, list?.cursor ?? 0);
  useEffect(() => {
    const label = run?.label ?? snapshot.value?.label;
    if (sessionId && runId && label) rememberRun(sessionId, runId, label);
  }, [sessionId, runId, run?.label, snapshot.value?.label]);
  const canApprove = useAccess(props, sessionId, 'approve');
  const canStop = useAccess(props, sessionId, 'stop');
  const canResume = useAccess(props, sessionId, 'resume');
  const canAnswer = useAccess(props, sessionId, 'answer');
  const canFill = useAccess(props, sessionId, 'fill');
  const canConfigure = useAccess(props, sessionId, 'configureRun');
  const [panelError, setPanelError] = useState('');
  const call = useCallback(
    (endpoint: string, payload: Record<string, unknown> = {}, signal?: AbortSignal) => rpc(props.ctx, sessionId, endpoint, payload, signal),
    [props.ctx, sessionId],
  );
  const runOwnerSessionId = run?.ownerSessionId || sessionId;
  const readCall = useCallback(
    (endpoint: string, payload: Record<string, unknown> = {}, signal?: AbortSignal) => rpc(props.ctx, runOwnerSessionId, endpoint, payload, signal),
    [props.ctx, runOwnerSessionId],
  );
  const openRun = (id: string) => { rememberRun(sessionId, id); setPicked(id); };
  const canOpenActorTab = hasSidebarChatBridge();
  const openActorTab = useCallback((childSessionId: string, label?: string) => {
    openActorConversationTab(props.ctx, runOwnerSessionId, childSessionId, label);
  }, [props.ctx, runOwnerSessionId]);
  const t = props.t;
  if (!sessionId) return <div className="dwf" style={{ padding: 14 }}><div className="dwf-empty"><div><strong>{t('tab.unavailableTitle')}</strong>{t('tab.unavailable')}</div></div></div>;
  return <div className="dwf" style={{ overflow: 'auto', boxSizing: 'border-box' }}>
    {panelError && <div className="dwf-message" data-kind="error" style={{ margin: '10px 14px 0' }}>{panelError}</div>}
    {(list?.approvals ?? []).map((approval: any) => <div key={approval.id} style={{ padding: '8px 14px 0' }}><ApprovalCard approval={approval} ctx={props.ctx} t={t} rpc={call} onChanged={refresh} onError={setPanelError} disabled={!canApprove} defaultPermission={list?.settings?.defaultSubagentPermission} /></div>)}
    {run
      ? <RunDetail ctx={props.ctx} run={run} snapshot={snapshot.value} refreshKey={list?.cursor ?? 0} t={t} rpc={call} readRpc={readCall} onChanged={refresh} onOpenRun={openRun} onOpenSession={(id: string) => props.ctx.uiWorkspace?.openSession?.(id)} {...(canOpenActorTab ? { onOpenActorTab: openActorTab } : {})} access={{ stop: canStop && run.ownedByThisSession !== false, resume: canResume && run.ownedByThisSession !== false, answer: canAnswer, fill: canFill, configure: canConfigure }} loadError={snapshot.error} loadErrorCode={snapshot.code} ownerSessionId={runOwnerSessionId} />
      : <div className="dwf-empty"><div><strong>{error ? t('errors.title') : t('runs.select')}</strong>{error || t('tab.pickRun')}</div></div>}
    {snapshot.error && <div className="dwf-message" data-kind="error" style={{ margin: '8px 14px' }}>{snapshot.error}</div>}
  </div>;
}

function WorkflowTabTitle(props: any) {
  const { tab } = props.useTabInfo();
  const params = tab?.navigation?.params ?? {};
  const { runId } = resolveRunTabIdentity(params, props.sessionId, '');
  const label = cleanRunLabel(params?.runName) || lastRunNameFor(runId) || props.t('run.title');
  return <span title={label}><Workflow size={15} style={{ verticalAlign: 'middle', marginRight: 5 }} />{label}</span>;
}

const css = `
.dwf{height:100%;min-height:0;display:flex;flex-direction:column;color:var(--dwf-text,var(--dsw-alias-label-primary));background:var(--dwf-bg,var(--dsw-alias-bg-base));font-family:inherit;font-size:13px;line-height:1.45;overflow:hidden}
:where(.dwf button,.dwf input,.dwf select,.dwf textarea){font:inherit;color:inherit}.dwf button{cursor:pointer}.dwf button:disabled{cursor:default;opacity:.48}
.dwf-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.dwf button:focus-visible,.dwf input:focus-visible,.dwf select:focus-visible,.dwf textarea:focus-visible,.dwf [tabindex]:focus-visible{outline:2px solid var(--dwf-accent,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dwf-head{display:flex;align-items:center;gap:12px;padding:18px 22px 14px;border-bottom:1px solid var(--dwf-border,var(--dsw-alias-border-l2));flex:none}.dwf-brand{display:flex;align-items:center;gap:10px;min-width:0}.dwf-brand-icon{width:32px;height:32px;display:grid;place-items:center;color:var(--dwf-accent,var(--dsw-alias-state-business-primary));background:color-mix(in srgb,var(--dwf-accent,var(--dsw-alias-state-business-primary)) 12%,transparent);border-radius:7px;flex:none}.dwf-brand h1{font-size:17px;line-height:22px;margin:0;font-weight:650}.dwf-subtitle{font-size:12px;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary))}.dwf-spacer{flex:1}.dwf-session{max-width:260px;min-width:120px}.dwf-input,.dwf-select,.dwf-textarea{box-sizing:border-box;width:100%;border:1px solid var(--dwf-border,var(--dsw-alias-border-l2));border-radius:6px;background:var(--dwf-bg,var(--dsw-alias-bg-base));color:var(--dwf-text,var(--dsw-alias-label-primary));padding:7px 9px;outline:none}.dwf-input:focus,.dwf-select:focus,.dwf-textarea:focus{border-color:var(--dwf-accent,var(--dsw-alias-state-business-primary))}.dwf-select{max-width:100%}.dwf-tabs{display:flex;gap:4px;padding:10px 22px 0;border-bottom:1px solid var(--dwf-border,var(--dsw-alias-border-l2));flex:none}.dwf-tab{background:transparent;border:0;border-bottom:2px solid transparent;padding:8px 10px;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary))}.dwf-tab[aria-selected=true]{color:var(--dwf-text,var(--dsw-alias-label-primary));border-color:var(--dwf-accent,var(--dsw-alias-state-business-primary))}
.dwf-body{display:grid;grid-template-columns:minmax(190px,26%) minmax(0,1fr);min-height:0;flex:1}.dwf-list{border-right:1px solid var(--dwf-border,var(--dsw-alias-border-l2));overflow:auto;min-height:0;padding:12px}.dwf-detail{overflow:auto;min-width:0;min-height:0;padding:18px 22px 32px}.dwf-section-title{font-size:11px;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary));text-transform:uppercase;padding:6px 8px;font-weight:650}.dwf-row{width:100%;display:flex;align-items:flex-start;gap:9px;text-align:left;padding:9px 9px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--dwf-text,var(--dsw-alias-label-primary))}.dwf-row:hover{background:var(--dwf-surface-hover,var(--dsw-alias-interactive-bg-hover))}.dwf-row[aria-current=true]{background:var(--dwf-surface,var(--dsw-alias-bg-module-platform));border-color:var(--dwf-border,var(--dsw-alias-border-l2))}.dwf-row-main{min-width:0;flex:1}.dwf-row-title{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:550}.dwf-row-meta{display:block;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary));font-size:11px;margin-top:2px;overflow-wrap:anywhere}.dwf-status{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary));font-size:11px}.dwf-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-idle-primary,#71717a)}.dwf-status[data-state=running] .dwf-dot,.dwf-dot[data-state=running]{background:var(--dwf-accent,var(--dsw-alias-state-business-primary))}.dwf-status[data-state=completed] .dwf-dot,.dwf-status[data-state=done] .dwf-dot,.dwf-dot[data-state=completed],.dwf-dot[data-state=done]{background:var(--dwf-success,var(--dsw-alias-state-success-primary))}.dwf-status[data-state=errored] .dwf-dot,.dwf-status[data-state=failed] .dwf-dot,.dwf-dot[data-state=errored],.dwf-dot[data-state=failed]{background:var(--dwf-danger,var(--dsw-alias-state-error-primary))}.dwf-status[data-state=waiting] .dwf-dot,.dwf-status[data-state=stopped] .dwf-dot,.dwf-dot[data-state=waiting],.dwf-dot[data-state=stopped]{background:var(--dwf-warning,var(--dsw-alias-state-warn-primary))}
.dwf-actions{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.dwf-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:30px;padding:5px 9px;background:var(--dwf-panel,var(--dsw-alias-bg-layer-1));color:var(--dwf-text,var(--dsw-alias-label-primary));border:1px solid var(--dwf-border,var(--dsw-alias-border-l2));border-radius:6px}.dwf-btn:hover:not(:disabled){background:var(--dwf-surface,var(--dsw-alias-bg-module-platform))}.dwf-btn-primary{background:var(--dsw-alias-brand-primary,var(--dwf-accent));color:var(--dsw-alias-label-primary-foreground,#ffffff);border-color:transparent}.dwf-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary,var(--dwf-accent)))}.dwf-btn-danger{color:var(--dwf-danger,var(--dsw-alias-state-error-primary))}.dwf-btn-quiet{background:transparent}.dwf-icon-btn{width:30px;height:30px;border:1px solid var(--dwf-border,var(--dsw-alias-border-l2));border-radius:6px;background:transparent;display:grid;place-items:center}.dwf-titleline{display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap}.dwf-titleline h2{font-size:16px;margin:0;font-weight:620;overflow-wrap:anywhere}.dwf-kv{display:flex;gap:14px;flex-wrap:wrap;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary));font-size:12px;margin:10px 0 16px}.dwf-block{margin-top:18px}.dwf-block h3{font-size:12px;margin:0 0 8px;font-weight:650}.dwf-empty{height:100%;min-height:180px;display:grid;place-items:center;text-align:center;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary));padding:24px}.dwf-empty strong{display:block;color:var(--dwf-text,var(--dsw-alias-label-primary));font-size:14px;margin-bottom:4px}.dwf-message{padding:9px 11px;border:1px solid var(--dwf-border,var(--dsw-alias-border-l2));border-radius:6px;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary));margin:8px 0}.dwf-message[data-kind=error]{color:var(--dwf-danger,var(--dsw-alias-state-error-primary));border-color:color-mix(in srgb,var(--dwf-danger,var(--dsw-alias-state-error-primary)) 40%,var(--dwf-border,transparent))}.dwf-message[data-kind=warning]{color:var(--dwf-warning,var(--dsw-alias-state-warn-primary));border-color:color-mix(in srgb,var(--dwf-warning,var(--dsw-alias-state-warn-primary)) 40%,var(--dwf-border,transparent))}.dwf-message[data-kind=success]{color:var(--dwf-success,var(--dsw-alias-state-success-primary))}.dwf-card{border:1px solid var(--dwf-border,var(--dsw-alias-border-l2));border-radius:7px;padding:12px;margin:8px 0;background:var(--dwf-card-bg,var(--dsw-alias-bg-layer-1));color:var(--dwf-text,var(--dsw-alias-label-primary))}.dwf-card h3{margin:0 0 6px;color:var(--dwf-text,var(--dsw-alias-label-primary))}.dwf-card p{margin:4px 0 10px;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary))}.dwf-pre{white-space:pre-wrap;overflow:auto;max-height:360px;background:var(--dwf-panel,var(--dsw-alias-markdown-code-block));color:var(--dwf-text,var(--dsw-alias-label-primary));border:1px solid var(--dwf-border,var(--dsw-alias-border-l2));border-radius:6px;padding:10px;font:11px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}.dwf-textarea{min-height:150px;resize:vertical;font:12px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}.dwf-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px}.dwf-label{display:flex;flex-direction:column;gap:4px;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary));font-size:11px}.dwf-check{display:inline-flex;align-items:center;gap:6px;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary));font-size:11px}.dwf-question{border-left:3px solid var(--dwf-warning,var(--dsw-alias-state-warn-primary));padding:10px 12px;margin:9px 0;background:var(--dwf-card-bg,var(--dsw-alias-bg-layer-1));color:var(--dwf-text,var(--dsw-alias-label-primary))}
.dwf-timeline-wrap{position:relative;min-width:0}.dwf-timeline-scroll{position:relative;overflow:auto;padding:12px 0 4px;outline:none}.dwf-timeline{position:relative;min-height:176px}.dwf-station{position:absolute;box-sizing:border-box;padding:9px;border:1px solid var(--dwf-border,var(--dsw-alias-border-l2));border-radius:7px;background:var(--dwf-card-bg,var(--dsw-alias-bg-layer-1));z-index:1;overflow:hidden}.dwf-station[data-status=running]{border-color:var(--dwf-accent)}.dwf-station[data-status=completed],.dwf-station[data-status=done]{border-color:color-mix(in srgb,var(--dwf-success) 50%,var(--dwf-border))}.dwf-station[data-status=errored],.dwf-station[data-status=failed]{border-color:var(--dwf-danger)}.dwf-station[data-hole-state]{border-style:dashed}.dwf-station[data-hole-state=waiting]{border-color:var(--dwf-warning)}.dwf-station[data-ghost=true]{opacity:.4}.dwf-station-title{display:flex;align-items:center;gap:7px;font-weight:600;min-width:0}.dwf-station-title span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dwf-station-meta{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:4px}.dwf-pills{display:flex;gap:4px;flex-wrap:wrap;margin-top:8px}.dwf-pill{font-size:11px;border:1px solid var(--dwf-border,var(--dsw-alias-border-l2));background:var(--dwf-panel,transparent);padding:2px 6px;border-radius:5px;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary));display:inline-flex;align-items:center;gap:3px;max-width:100%}.dwf-pill[data-state=waiting],.dwf-pill[data-state=executing],.dwf-pill[data-state=running]{border-color:color-mix(in srgb,var(--dwf-warning) 50%,var(--dwf-border));color:var(--dwf-warning)}.dwf-pill[data-state=done],.dwf-pill[data-state=completed]{color:var(--dwf-success)}.dwf-pill[data-state=failed],.dwf-pill[data-state=errored]{color:var(--dwf-danger)}.dwf-pill-agent{max-width:150px}.dwf-pill-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dwf-avatar{display:inline-grid;place-items:center;width:14px;height:14px;border-radius:50%;background:var(--dwf-surface);font-size:9px}.dwf-pill-dot{width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-state-idle-primary,#71717a);flex:none}.dwf-pill-dot[data-state=executing],.dwf-pill-dot[data-state=running]{background:var(--dwf-accent)}.dwf-pill-dot[data-state=waiting]{background:var(--dwf-warning)}.dwf-pill-dot[data-state=done],.dwf-pill-dot[data-state=completed]{background:var(--dwf-success)}.dwf-pill-dot[data-state=failed]{background:var(--dwf-danger)}
.dwf-svg{position:absolute;inset:0;overflow:visible;pointer-events:none}.dwf-fill{position:absolute;border:1px dashed color-mix(in srgb,var(--dwf-accent) 45%,var(--dwf-border));border-radius:8px;pointer-events:none}.dwf-fill-head{position:absolute;left:6px;top:2px;display:inline-flex;align-items:center;gap:5px;pointer-events:auto;background:var(--dwf-bg);border:0;padding:0 4px;font-size:11px;color:var(--dwf-accent)}.dwf-tail-stub{opacity:.8}.dwf-ledge{position:absolute;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;gap:3px;z-index:3}.dwf-ledge-left{left:2px}.dwf-ledge-right{right:2px}.dwf-ledge-lamp{width:18px;height:18px;border-radius:50%;border:1px solid var(--dwf-border);background:var(--dwf-bg);font-size:9px;display:grid;place-items:center}.dwf-timeline-fade{position:absolute;top:0;bottom:0;width:28px;pointer-events:none;background:linear-gradient(to right,var(--dwf-bg),transparent)}.dwf-timeline-fade[data-side=right]{right:0;background:linear-gradient(to left,var(--dwf-bg),transparent)}.dwf-timeline-fade[data-side=both]{left:0;right:0;width:auto;background:linear-gradient(to right,var(--dwf-bg),transparent 22%,transparent 78%,var(--dwf-bg))}
.dwf-approval{border-left:3px solid var(--dwf-warning,var(--dsw-alias-state-warn-primary))}.dwf-approval[data-variant=detail]{border:0;background:transparent;padding:0;margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}.dwf-approval-graph{display:flex;flex-direction:column;gap:6px;margin:8px 0}.dwf-approval-phases,.dwf-approval-steps{display:flex;gap:4px;flex-wrap:wrap;align-items:center}.dwf-approval-phases .dwf-pill{border-color:color-mix(in srgb,var(--dwf-accent) 40%,var(--dwf-border));color:var(--dwf-accent)}.dwf-approval-command{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;word-break:break-all}.dwf-approval-desc{color:var(--dwf-text-subtle);margin:4px 0 10px}.dwf-approval-holes{display:flex;gap:5px;flex-wrap:wrap;margin:6px 0}.dwf-approval-model{display:flex;align-items:center;gap:7px;margin:8px 0;font-size:12px}.dwf-approval-model-input{max-width:260px}.dwf-approval-bindings{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px}.dwf-approval-concurrency{display:flex;align-items:center;gap:8px;margin:8px 0;font-size:12px}.dwf-approval-save{margin:8px 0;padding:8px 10px;border:1px solid var(--dwf-border);border-radius:6px;font-size:12px}.dwf-approval-save-path{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}.dwf-approval-save-path code{overflow-wrap:anywhere}.dwf-approval-save .dwf-message{margin:6px 0 0}.dwf-stepper{display:inline-flex;align-items:center;gap:4px}.dwf-stepper-value{min-width:22px;text-align:center;font-variant-numeric:tabular-nums}.dwf-approval-refine{margin-top:8px}.dwf-approval-actions{margin-top:10px}.dwf-source-toggle{margin-top:8px}
.dwf-split{display:flex;align-items:center;justify-content:space-between;gap:10px}.dwf-artifact img{max-width:100%;max-height:460px;object-fit:contain}.dwf-wide{width:100%}.dwf-chat-card{margin:8px 12px;padding:10px 12px;border:1px solid var(--dwf-border);border-left:3px solid var(--dwf-accent);border-radius:7px;background:var(--dwf-card-bg)}.dwf-chat-card button{border:0;background:transparent;padding:0;text-align:left}.dwf-chat-title{font-weight:600;display:flex;align-items:center;gap:7px}.dwf-chat-meta{font-size:11px;color:var(--dwf-text-subtle);margin-top:3px;display:flex;gap:6px;flex-wrap:wrap;align-items:center}.dwf-chat-run{margin-top:8px;padding-top:8px;border-top:1px solid var(--dwf-border)}.dwf-chat-run-head{display:flex;align-items:center;gap:7px;min-width:0}.dwf-chat-run-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}.dwf-chat-actors{display:flex;gap:4px;flex-wrap:wrap;margin-top:5px}
.dwf-transcript{display:flex;flex-direction:column;gap:8px;margin-top:8px}.dwf-transcript-row{border:1px solid var(--dwf-border);border-radius:7px;padding:8px 10px;background:var(--dwf-bg);color:var(--dwf-text)}.dwf-transcript-row[data-role=user]{border-left:3px solid var(--dwf-accent)}.dwf-transcript-meta{display:flex;gap:8px;align-items:baseline;font-size:11px;color:var(--dwf-text-subtle);margin-bottom:4px}.dwf-transcript-bubble{white-space:pre-wrap;overflow-wrap:anywhere}.dwf-transcript-tool{margin-top:5px;border-top:1px dashed var(--dwf-border);padding-top:5px}.dwf-transcript-tool summary{display:flex;gap:8px;align-items:baseline;cursor:pointer}.dwf-transcript-tool[data-kind=error] summary{color:var(--dwf-danger)}.dwf-transcript-tool-name{font-family:ui-monospace,Consolas,monospace;font-size:11px}.dwf-transcript-turn{display:flex;justify-content:space-between;gap:8px;color:var(--dwf-text-subtle);font-size:10px;border-top:1px solid var(--dwf-border);padding-top:4px}
.dwf-question-list{display:flex;flex-direction:column;gap:8px}.dwf-question-head{display:flex;justify-content:space-between;gap:8px;align-items:baseline;flex-wrap:wrap;color:var(--dwf-text)}.dwf-question-meta{display:flex;gap:8px;align-items:baseline;color:var(--dwf-text-subtle);font-size:11px;flex-wrap:wrap}.dwf-question-meta code{font-size:10px;overflow-wrap:anywhere}.dwf-question-body{white-space:pre-wrap;overflow-wrap:anywhere;margin:6px 0;color:var(--dwf-text)}.dwf-question-context{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dwf-text-subtle);font-size:12px;margin:0 0 6px}.dwf-question-actions{display:flex;gap:7px;align-items:center}.dwf-question-readonly{font-size:12px;color:var(--dwf-text-subtle)}.dwf-question[data-live=false]{opacity:.85}
.dwf-hole .dwf-question-head{margin-bottom:4px}.dwf-hole-prompt{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dwf-text-subtle);font-size:12px}.dwf-hole-draft{display:flex;gap:8px;align-items:baseline;font-size:11px;color:var(--dwf-text-subtle);margin:4px 0}.dwf-hole-draft code{overflow-wrap:anywhere}
.dwf-chart{width:100%;max-width:560px}.dwf-chart svg{width:100%;height:auto}.dwf-chart-label{fill:var(--dwf-text-subtle);font-size:9px}.dwf-chart-legend{display:flex;gap:10px;flex-wrap:wrap;font-size:11px;color:var(--dwf-text-subtle)}.dwf-chart-legend i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:4px}.dwf-table-wrap{overflow:auto;max-height:420px}.dwf-table{border-collapse:collapse;width:100%;font-size:12px}.dwf-table th,.dwf-table td{border-bottom:1px solid var(--dwf-border);padding:5px 7px;text-align:left;vertical-align:top;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dwf-table th{position:sticky;top:0;background:var(--dwf-panel);font-weight:600}.dwf-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px}.dwf-metric{border:1px solid var(--dwf-border);border-radius:6px;padding:7px 9px;background:var(--dwf-bg);display:flex;flex-direction:column;gap:2px}.dwf-metric-label{font-size:11px;color:var(--dwf-text-subtle);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dwf-metric-value{font-family:ui-monospace,Consolas,monospace;font-size:16px}.dwf-metric-value small{font-size:10px;margin-left:3px;color:var(--dwf-text-subtle)}.dwf-board{display:flex;gap:8px;overflow:auto;padding-bottom:4px}.dwf-board-column{min-width:150px;flex:1;background:var(--dwf-panel);border:1px solid var(--dwf-border);border-radius:7px;padding:7px}.dwf-board-head{display:flex;justify-content:space-between;font-size:11px;color:var(--dwf-text-subtle);margin-bottom:5px}.dwf-board-card{border:1px solid var(--dwf-border);border-radius:6px;padding:6px;margin-bottom:5px;background:var(--dwf-bg);font-size:12px}.dwf-board-card dl{margin:4px 0 0}.dwf-board-card dl div{display:flex;justify-content:space-between;gap:6px;font-size:10px}.dwf-board-card dt{color:var(--dwf-text-subtle)}.dwf-board-card dd{margin:0;font-family:ui-monospace,Consolas,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dwf-markdown p{margin:4px 0}.dwf-markdown h3,.dwf-markdown h4,.dwf-markdown h5{margin:8px 0 4px}.dwf-markdown ul{margin:4px 0;padding-left:18px}.dwf-markdown blockquote{border-left:3px solid var(--dwf-border);margin:6px 0;padding-left:8px;color:var(--dwf-text-subtle)}.dwf-markdown code{font-family:ui-monospace,Consolas,monospace;font-size:11px;background:var(--dwf-panel);padding:0 3px;border-radius:3px}
.dwf-artifact-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-bottom:6px;color:var(--dwf-text)}.dwf-artifact-body{margin-top:8px;padding-top:8px;border-top:1px solid var(--dwf-border);overflow-wrap:anywhere;color:var(--dwf-text)}.dwf-artifact-version{flex-direction:row;align-items:center;gap:4px}.dwf-artifact-version .dwf-select{width:auto;min-width:58px}.dwf-primary{color:var(--dwf-accent);border-color:var(--dwf-accent)}.dwf-kvtable{border-collapse:collapse;width:100%;font-size:12px}.dwf-kvtable th,.dwf-kvtable td{border-bottom:1px solid var(--dwf-border);padding:4px 6px;text-align:left;vertical-align:top}.dwf-kvtable th{width:32%;color:var(--dwf-text-subtle);font-weight:550}.dwf-kvtable pre{max-height:180px;margin:0}.dwf-result-preview{max-height:180px}.dwf-terminal{margin:8px 0 14px;padding:10px 12px;border:1px solid var(--dwf-border);border-radius:7px}.dwf-terminal[data-kind=error]{border-color:color-mix(in srgb,var(--dwf-danger) 40%,var(--dwf-border))}.dwf-error-code{margin-left:8px;font-size:10px;color:var(--dwf-text-subtle)}.dwf-link{border:0;background:transparent;padding:0;color:var(--dwf-accent);text-decoration:underline;cursor:pointer}.dwf-phase{margin-top:10px}.dwf-phase-title{font-size:12px;margin:8px 0 4px;color:var(--dwf-text-subtle)}.dwf-step summary{cursor:pointer}.dwf-event summary{cursor:pointer}.dwf-field-error{color:var(--dwf-danger);font-size:11px}.dwf-invalid-row{display:flex;flex-direction:column;gap:2px;margin-top:5px;font-size:11px}.dwf-invalid-row code{overflow-wrap:anywhere}.dwf-delete-confirm{border-color:color-mix(in srgb,var(--dwf-danger) 40%,var(--dwf-border))}.dwf-args-form{display:flex;flex-direction:column;gap:9px;max-width:460px}
@media(max-width:760px){.dwf-head{padding:14px}.dwf-tabs{padding-inline:14px}.dwf-body{grid-template-columns:1fr;grid-template-rows:minmax(120px,30%) minmax(0,1fr)}.dwf-list{border-right:0;border-bottom:1px solid var(--dwf-border)}.dwf-detail{padding:14px}.dwf-session{max-width:150px}.dwf-board{flex-direction:column}.dwf-question-actions{flex-wrap:wrap}}
@media(max-width:520px){.dwf-head{flex-wrap:wrap;gap:8px;align-items:flex-end}.dwf-brand{flex:1 1 100%}.dwf-spacer{display:none}.dwf-session{max-width:none;min-width:0;flex:1 1 calc(100% - 42px)}.dwf-session .dwf-select{width:100%}.dwf-tabs{overflow-x:auto}.dwf-titleline{flex-wrap:wrap}.dwf-kv,.dwf-row-meta,.dwf-terminal,.dwf-message{overflow-wrap:anywhere}.dwf-actions{flex-wrap:wrap}.dwf-artifact-version{flex-wrap:wrap}.dwf-artifact-version .dwf-select{min-width:100%}}
@media(max-width:520px){.dwf-titleline h2{font-size:15px}.dwf-detail{padding:12px}.dwf-approval-model,.dwf-approval-concurrency{flex-wrap:wrap}.dwf-approval-save-path{flex-direction:column;gap:2px}.dwf-chat-run-head{flex-wrap:wrap}.dwf-chat-card{margin:6px 8px}.dwf-station{font-size:11px}}
.dwf-turncard-list{display:flex;flex-direction:column;gap:8px;margin:6px 0}
.dwf-settings{position:relative;width:100%;max-width:760px;display:flex;flex-direction:column;gap:14px;color:var(--dwf-text,var(--dsw-alias-label-primary))}
.dwf-settings-host{height:auto;overflow:visible;background:transparent;padding-bottom:120px}
.dwf-settings-saved-toast{position:fixed;right:24px;bottom:20px;z-index:50;padding:6px 10px;border-radius:9999px;border:.5px solid var(--dwf-border,var(--dsw-alias-border-l2));background:var(--dsw-alias-bg-layer-2,var(--dwf-card-bg));box-shadow:var(--dsw-elevation-prominent,0 8px 20px rgba(0,0,0,.22))}
.dwf-settings-card{border:.5px solid var(--dwf-border,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-xl,12px);background:var(--dwf-card-bg,var(--dsw-alias-bg-layer-1));display:flex;flex-direction:column;overflow:visible}
.dwf-settings-row{display:grid;grid-template-columns:minmax(0,1fr) 260px;align-items:center;gap:20px;padding:14px 16px;border-top:.5px solid var(--dwf-border,var(--dsw-alias-border-l2))}
.dwf-settings-row:first-child{border-top:0}
.dwf-settings-row-copy{min-width:0}
.dwf-settings-row-label{font-size:14px;font-weight:500;line-height:20px;color:var(--dwf-text,var(--dsw-alias-label-primary))}
.dwf-settings-row-desc{margin:4px 0 0;font-size:12px;line-height:18px;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary))}
.dwf-settings-row-control{display:flex;align-items:center;justify-content:flex-end;gap:8px;min-width:0;width:100%}
.dwf-select-rich{position:relative;width:100%;max-width:260px}
.dwf-select-trigger{width:100%;min-height:36px;padding:6px 10px;border:.5px solid var(--dwf-border,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-md,8px);background:var(--dwf-bg,var(--dsw-alias-bg-base));color:var(--dwf-text,var(--dsw-alias-label-primary));display:flex;align-items:center;justify-content:space-between;gap:8px;text-align:left;transition:border-color .15s,background .15s}
.dwf-select-trigger:hover:not(:disabled){background:var(--dwf-surface-hover,var(--dsw-alias-interactive-bg-hover));border-color:var(--dsw-alias-border-l3,var(--dwf-border))}
.dwf-select-trigger[aria-expanded=true]{border-color:var(--dwf-accent,var(--dsw-alias-state-business-primary))}
.dwf-select-trigger-main{display:inline-flex;align-items:center;gap:7px;min-width:0;flex:1}
.dwf-select-trigger-icon{flex:none;display:inline-flex;align-items:center;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary))}
.dwf-select-trigger-label{font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dwf-select-chevron{flex:none;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary));transition:transform .15s}
.dwf-select-trigger[aria-expanded=true] .dwf-select-chevron{transform:rotate(180deg)}
.dwf-select-popover{position:absolute;top:calc(100% + 4px);right:0;width:260px;max-width:min(300px,calc(100vw - 48px));z-index:30;padding:4px;border:.5px solid var(--dwf-border,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-lg,10px);background:var(--dsw-alias-bg-layer-2,var(--dwf-card-bg));box-shadow:var(--dsw-elevation-prominent,0 10px 28px rgba(0,0,0,.28));display:flex;flex-direction:column;gap:2px}
.dwf-select-popover[hidden]{display:none}
.dwf-select-option{width:100%;border:0;border-radius:var(--dsw-radius-md,7px);background:transparent;padding:8px 9px;display:flex;align-items:flex-start;gap:8px;text-align:left;transition:background .12s}
.dwf-select-option:hover:not(:disabled){background:var(--dwf-surface-hover,var(--dsw-alias-interactive-bg-hover))}
.dwf-select-option.is-active{background:color-mix(in srgb,var(--dwf-accent,var(--dsw-alias-state-business-primary)) 10%,transparent)}
.dwf-select-option-icon{flex:none;margin-top:2px;display:inline-flex;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary))}
.dwf-select-option.is-active .dwf-select-option-icon{color:var(--dwf-accent,var(--dsw-alias-state-business-primary))}
.dwf-select-option-body{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px}
.dwf-select-option-top{display:flex;align-items:center;gap:6px}
.dwf-select-option-title{font-size:13px;font-weight:500;line-height:18px;color:var(--dwf-text,var(--dsw-alias-label-primary))}
.dwf-select-option-desc{font-size:11.5px;line-height:16px;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary));white-space:normal}
.dwf-select-option-check{flex:none;margin-top:2px;color:var(--dwf-accent,var(--dsw-alias-state-business-primary));display:inline-flex}
.dwf-settings-default-tag{display:inline-flex;align-items:center;height:16px;padding:0 5px;border-radius:4px;font-size:10px;font-weight:500;background:var(--dwf-surface,var(--dsw-alias-fill-tsp-secondary));color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary))}
.dwf-settings-model-form{display:flex;flex-direction:column;gap:6px;width:100%;max-width:260px}
.dwf-settings-model-actions{display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap}
.dwf-settings-section-head{padding:14px 16px 10px;border-bottom:.5px solid var(--dwf-border,var(--dsw-alias-border-l2))}
.dwf-settings-section-head h3{margin:0;font-size:14px;font-weight:600;line-height:20px;color:var(--dwf-text,var(--dsw-alias-label-primary))}
.dwf-settings-section-head p{margin:4px 0 0;font-size:12px;line-height:18px;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary))}
.dwf-settings-block{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border-top:.5px solid var(--dwf-border,var(--dsw-alias-border-l2))}
.dwf-settings-block:first-child{border-top:0}
.dwf-settings-block-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dwf-settings-textarea{width:100%;box-sizing:border-box;min-height:72px;padding:8px 10px;border:.5px solid var(--dwf-border,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-md,8px);background:var(--dwf-bg,var(--dsw-alias-bg-base));color:var(--dwf-text,var(--dsw-alias-label-primary));font:inherit;font-size:12.5px;line-height:1.5;resize:vertical}
.dwf-settings-textarea:focus{outline:none;border-color:var(--dwf-accent)}
.dwf-settings-guide-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.dwf-settings-notes-list{display:flex;flex-direction:column;gap:8px}
.dwf-settings-note-item{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:var(--dsw-radius-md,8px);border:.5px solid var(--dwf-border,var(--dsw-alias-border-l2));background:var(--dwf-bg,var(--dsw-alias-bg-base))}
.dwf-settings-note-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.dwf-settings-note-title{display:flex;align-items:baseline;gap:6px;min-width:0;flex-wrap:wrap}
.dwf-settings-note-name{font-size:12.5px;font-weight:500;color:var(--dwf-text,var(--dsw-alias-label-primary))}
.dwf-settings-note-id{font-size:11px;color:var(--dwf-text-subtlest,var(--dsw-alias-label-tertiary));word-break:break-all}
.dwf-settings-note-provider-desc{font-size:11.5px;line-height:1.4;color:var(--dwf-text-subtle,var(--dsw-alias-label-secondary));margin:0}
.dwf-settings-note-input-row{display:flex;align-items:center;gap:6px}
.dwf-settings-note-input-row .dwf-input{flex:1 1 auto}
.dwf-settings-browse-toggle{align-self:flex-start;display:inline-flex;align-items:center;gap:6px}
.dwf-settings-browse-toggle svg{transition:transform .15s ease}
.dwf-settings-browse-toggle[aria-expanded='true'] svg{transform:rotate(180deg)}
.dwf-settings-catalog{display:flex;flex-direction:column;gap:10px;padding-top:4px}
.dwf-settings-catalog-search{padding:6px 10px}
.dwf-settings-catalog-group{display:flex;flex-direction:column;gap:6px}
.dwf-settings-catalog-group-title{font-size:11px;font-weight:600;color:var(--dwf-text-subtlest,var(--dsw-alias-label-tertiary));letter-spacing:.02em}
.dwf-settings-empty-hint{margin:0;font-size:12px;line-height:18px;color:var(--dwf-text-subtlest,var(--dsw-alias-label-tertiary))}
@media(max-width:640px){.dwf-settings-row{grid-template-columns:1fr;gap:10px}.dwf-settings-row-control{justify-content:flex-start}.dwf-select-rich,.dwf-settings-model-form{max-width:none}.dwf-select-popover{left:0;right:auto;width:100%}}
.dwf-run-config{align-items:flex-end;flex-wrap:wrap}
.dwf-run-config .dwf-label{min-width:150px;flex:1}
.dwf-actor-row{display:flex;flex-direction:column;gap:6px}
.dwf-actor-controls{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:0 4px 6px}
.dwf-actor-controls .dwf-input{flex:1;min-width:140px}
.dwf-actor-controls .dwf-select{width:auto;min-width:140px}
` + ZCODE_CSS;

export function apply(ctx: any) {
  ctx.effect(() => ctx.locale.register(NS, {
    de: flattenDictionary(de),
    en: flattenDictionary(en),
    es: flattenDictionary(es),
    fr: flattenDictionary(fr),
    ja: flattenDictionary(ja),
    pt: flattenDictionary(pt),
    ru: flattenDictionary(ru),
    zh: flattenDictionary(zh),
  }));
  const t = ctx.locale.bind(NS);
  ctx.effect(() => {
    const style = document.createElement('style');
    style.dataset.plugin = PANEL_ID;
    style.textContent = css;
    document.head.append(style);
    return () => style.remove();
  });
  ctx.effect(() => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: 'dsh-workflow-active-runs', order: 30, locale: NS,
    inject: (sessionId?: unknown) => ({ ctx, t, ...(typeof sessionId === 'string' && sessionId ? { sessionId } : {}) }),
  }, WorkflowTurnCard)));
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'dsh-workflow-dock', order: 5, locale: NS,
    inject: (sessionId?: unknown) => ({ ctx, t, ...(typeof sessionId === 'string' && sessionId ? { sessionId } : {}) }),
  }, WorkflowInputDock)));
  // dsh 的审批卡在 `conversation.approval.detail` 子槽里渲染详情；dsh-client-ui-chat 已在
  // priority 0 注册了 shell command 提取器。single 槽取 priority 最低的注册，所以用 -1 遮蔽，
  // 非工作流审批仍由 ApprovalDetail 自己渲染同一份 command。
  // 不再向 host 调用 subscribe：没有独立的 WorkflowCenter 审批面板后，approval/request 必须
  // 透传给 dsh 原生审批卡（conversation.composer -> ApprovalCard），由本子槽渲染富详情。
  ctx.effect(() => ctx.slots.inject('conversation.approval.detail', () => ctx.slots.register({
    name: 'conversation.approval.detail', id: 'dsh-workflow-approval-detail', priority: -1, locale: NS,
    inject: (sessionId?: unknown) => ({ ctx, t, ...(typeof sessionId === 'string' && sessionId ? { sessionId } : {}) }),
  }, ApprovalDetail)));
  ctx.effect(() => ctx.sidebarRightTabs.register({ id: TAB_ID, kind: TAB_KIND, priority: 'extension', title: () => t('run.title') }));
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NS, inject: () => ({ ctx, t }),
  }, WorkflowRunTab)));
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: TAB_ID, locale: NS, inject: () => ({ t }),
  }, WorkflowTabTitle)));
  ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'dsh-workflow', order: 25, label: () => t('settings.nav'), locale: NS,
    inject: () => ({ ctx, t }),
  }, WorkflowSettingsSection)));
  ctx.effect(() => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: 'dsh-workflow', locale: NS,
  }, ({ size }: any) => <Workflow size={size ?? 16} />)));
  registerWorkflowCommandFace(ctx, t);
}
