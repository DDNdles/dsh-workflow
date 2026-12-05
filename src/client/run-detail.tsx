import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  Code2,
  ExternalLink,
  FileText,
  List,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Square,
} from 'lucide-react';
import { ActorTranscript } from './transcript.js';
import { ArtifactView, MarkdownText } from './artifacts.js';
import {
  WorkflowArtifactIndex,
  WorkflowArtifactRow,
  WorkflowArtifactTile,
  WorkflowArtifactTilePreview,
  artifactDisplayTitle,
  extractArtifactMetaFromSnapshot,
  resolvePrimaryArtifact,
  type ArtifactSummaryItem,
} from './artifacts-ui.js';
import { HoleList } from './holes.js';
import { WorkflowModelSelect, loadModelCatalog, type ModelProviderGroup } from './model-select.js';
import { QuestionList } from './questions.js';
import { WorkflowRunPhaseList } from './spine.js';
import { WorkflowStatusDot, WorkflowTimeline, formatDuration, statusLabel } from './timeline.js';
import { WorkflowWhaleAvatar } from './whale-avatar.js';
import { activateTabKey } from './a11y.js';

type Translator = (key: string, params?: Record<string, unknown>) => string;
type Rpc = (endpoint: string, payload?: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;

export interface RunAccess {
  stop?: boolean;
  resume?: boolean;
  answer?: boolean;
  fill?: boolean;
  configure?: boolean;
}

export interface RunDetailProps {
  ctx?: any;
  run: any;
  snapshot: any;
  refreshKey?: number;
  t: Translator;
  rpc: Rpc;
  readRpc?: Rpc;
  onChanged?: () => void | Promise<void>;
  onOpenRun?: (runId: string) => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenActorTab?: (childSessionId: string, label: string) => void;
  onOpenArtifact?: (artifactId: string, version: number) => void;
  access?: RunAccess;
  initialSection?: RunSection;
  loadError?: string;
  loadErrorCode?: string;
  ownerSessionId?: string;
}

const SECTIONS = ['timeline', 'actors', 'steps', 'events', 'artifacts', 'source'] as const;
export type RunSection = (typeof SECTIONS)[number];

export function nodeStatusLabel(node: any): string {
  if (!node) return 'pending';
  if (node.phase === 'settled') {
    if (node.outcome === 'failed') return 'errored';
    if (node.outcome === 'cancelled') return 'stopped';
    return 'completed';
  }
  if (node.phase === 'executing' || node.phase === 'repairing' || node.phase === 'nudged') return 'running';
  if (node.phase === 'waiting') return 'waiting';
  if (node.phase === 'queued' || node.phase === 'dispatched') return 'pending';
  return node.status ?? 'pending';
}

function failureOf(node: any): any {
  return node?.failure ?? node?.error;
}

function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? '';
  } catch {
    return String(value);
  }
}

function ResultBody({ value, t }: { value: unknown; t: Translator }) {
  if (value === undefined) return <div className="dwf-message">{t('run.noResult')}</div>;
  let resolved: unknown = value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return <div className="dwf-message">{t('run.noResult')}</div>;
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed !== null && typeof parsed === 'object') resolved = parsed;
      } catch {
        // Keep plain non-JSON string as markdown text.
      }
    }
    if (typeof resolved === 'string') return <MarkdownText text={resolved} />;
  }
  if (Array.isArray(resolved)) return <pre className="dwf-pre">{formatJson(resolved)}</pre>;
  if (typeof resolved === 'object' && resolved !== null) {
    const rows = Object.entries(resolved as Record<string, unknown>);
    return (
      <table className="dwf-kvtable">
        <tbody>
          {rows.map(([key, cell]) => (
            <tr key={key}>
              <th>{key}</th>
              <td>
                {typeof cell === 'string'
                  ? (cell.includes('\n') ? <MarkdownText text={cell} /> : cell)
                  : typeof cell === 'number' || typeof cell === 'boolean'
                    ? String(cell)
                    : <pre className="dwf-pre">{formatJson(cell)}</pre>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return <div className="dwf-message">{String(resolved)}</div>;
}

function deriveArtifacts(snapshot: any): ArtifactSummaryItem[] {
  const metaMap = extractArtifactMetaFromSnapshot(snapshot);
  const byId = new Map<string, ArtifactSummaryItem>();

  for (const item of snapshot?.artifacts ?? []) {
    if (!item?.id) continue;
    const meta = metaMap.get(item.id);
    byId.set(item.id, {
      ...item,
      ...(item.description ? {} : meta?.description ? { description: meta.description } : {}),
      ...(item.spec !== undefined ? {} : meta?.spec !== undefined ? { spec: meta.spec } : {}),
    });
  }

  for (const node of snapshot?.nodes ?? []) {
    const res = node?.result;
    if (!res || typeof res.id !== 'string' || typeof res.kind !== 'string') continue;
    if (!byId.has(res.id)) {
      const meta = metaMap.get(res.id);
      byId.set(res.id, {
        id: res.id,
        kind: res.kind,
        ...(res.title ? { title: res.title } : {}),
        ...(res.description || meta?.description ? { description: res.description ?? meta?.description } : {}),
        ...(res.version ? { version: res.version } : { version: 1 }),
        ...(res.contentType ? { contentType: res.contentType } : {}),
        ...(res.bytes !== undefined ? { bytes: res.bytes } : {}),
        ...(res.sourcePath ? { sourcePath: res.sourcePath } : {}),
        ...(res.itemCount !== undefined ? { itemCount: res.itemCount } : {}),
        ...(res.primary === true ? { primary: true } : {}),
        ...(res.spec !== undefined ? { spec: res.spec } : meta?.spec !== undefined ? { spec: meta.spec } : {}),
      });
    }
  }

  return [...byId.values()].sort((a, b) => Number(b.primary === true) - Number(a.primary === true));
}

function statusDotTone(status: string): string {
  if (status === 'completed' || status === 'done') return 'is-done';
  if (status === 'running') return 'is-running';
  if (status === 'errored' || status === 'failed') return 'is-failed';
  if (status === 'waiting') return 'is-waiting';
  return 'is-pending';
}

function LiveActorTranscript({
  runId,
  actorId,
  refreshKey = 0,
  rpc,
  t,
}: {
  runId: string;
  actorId: string;
  refreshKey?: number;
  rpc: Rpc;
  t: Translator;
}) {
  const [state, setState] = useState<{ loading: boolean; error: string; transcript?: any }>({
    loading: true,
    error: '',
  });

  useEffect(() => {
    setState({ loading: true, error: '' });
  }, [runId, actorId]);

  useEffect(() => {
    const controller = new AbortController();
    void rpc('transcript', { runId, actorId }, controller.signal)
      .then((data: any) => {
        if (!controller.signal.aborted) {
          setState({ loading: false, error: '', transcript: data });
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setState((prev) => ({
            loading: false,
            error: cause instanceof Error ? cause.message : String(cause),
            ...(prev.transcript ? { transcript: prev.transcript } : {}),
          }));
        }
      });
    return () => controller.abort();
  }, [rpc, runId, actorId, refreshKey]);

  return (
    <ActorTranscript
      error={state.error}
      loading={state.loading && state.transcript === undefined}
      t={t}
      transcript={state.transcript}
    />
  );
}

export function RunDetail({
  ctx,
  run,
  snapshot,
  refreshKey = 0,
  t,
  rpc,
  readRpc,
  onChanged,
  onOpenRun,
  onOpenSession,
  onOpenActorTab,
  onOpenArtifact,
  access,
  initialSection = 'timeline',
  loadError,
  loadErrorCode,
  ownerSessionId,
}: RunDetailProps) {
  const assetRpc = readRpc ?? rpc;
  const [section, setSection] = useState<RunSection>(initialSection);
  const [inspectorOpen, setInspectorOpen] = useState(initialSection !== 'timeline');
  const [timelineMode, setTimelineMode] = useState<'spine' | 'horizontal'>('spine');
  const [artifactsExpanded, setArtifactsExpanded] = useState(true);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string>('');
  const [selectedActor, setSelectedActor] = useState<{ id: string; label: string } | null>(null);
  const [actorRefreshTick, setActorRefreshTick] = useState(0);
  const [snippets, setSnippets] = useState<Record<string, string>>({});
  const [actionError, setActionError] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const [configOpen, setConfigOpen] = useState(false);
  const [runPermissionDraft, setRunPermissionDraft] = useState<string>('inherit');
  const [runModelDraft, setRunModelDraft] = useState<string>('');
  const [runConcurrencyDraft, setRunConcurrencyDraft] = useState<string>('');
  const [actorDrafts, setActorDrafts] = useState<Record<string, { model: string; permission: string }>>({});
  const [modelGroups, setModelGroups] = useState<ModelProviderGroup[]>([]);

  useEffect(() => {
    setSection(initialSection);
    if (initialSection !== 'timeline') setInspectorOpen(true);
    setSelectedActor(null);
  }, [initialSection, run?.runId]);

  useEffect(() => {
    setRunPermissionDraft(snapshot?.meta?.subagentPermission ?? 'inherit');
    setRunModelDraft(snapshot?.subagentModel ?? '');
    setRunConcurrencyDraft(snapshot?.maxConcurrency !== undefined ? String(snapshot.maxConcurrency) : '');
  }, [run?.runId, snapshot?.meta?.subagentPermission, snapshot?.subagentModel, snapshot?.maxConcurrency]);

  useEffect(() => {
    if (!configOpen && section !== 'actors') return;
    const controller = new AbortController();
    void loadModelCatalog((signal) => rpc('models', {}, signal), ctx, controller.signal)
      .then((groups) => {
        if (!controller.signal.aborted) setModelGroups(groups);
      })
      .catch(() => { /* optional model catalog */ });
    return () => controller.abort();
  }, [configOpen, section, ctx, rpc]);

  const artifacts = useMemo(() => deriveArtifacts(snapshot), [snapshot]);
  const activeArtifact = useMemo(
    () => artifacts.find((item) => item.id === selectedArtifactId) ?? artifacts[0],
    [artifacts, selectedArtifactId],
  );

  const runId = run?.runId ?? snapshot?.runId ?? '';
  const title = run?.label ?? snapshot?.label ?? runId;
  const runStatus = snapshot?.status ?? run?.status ?? 'pending';
  const stopReason = snapshot?.stopReason ?? run?.stopReason;
  const resumedFrom = snapshot?.resumedFrom ?? run?.resumedFrom;
  const supersededBy = snapshot?.supersededBy ?? run?.supersededBy;
  const subagentModel = snapshot?.subagentModel ?? run?.subagentModel;
  const spentTokens = snapshot?.usage?.spentTokens ?? run?.spentTokens ?? 0;
  const nodesObserved = snapshot?.usage?.nodesObserved ?? snapshot?.nodes?.length ?? 0;
  const nodesSettled =
    snapshot?.usage !== undefined
      ? Number(snapshot.usage.nodesCompleted ?? 0) + Number(snapshot.usage.nodesFailed ?? 0)
      : (snapshot?.nodes ?? []).filter((n: any) => n.status === 'completed' || n.status === 'failed').length;
  const actors: any[] = snapshot?.actors ?? [];
  const waitingHolesCount = (snapshot?.holes ?? []).filter((h: any) => h.state === 'waiting').length;
  const waitingQuestions = useMemo(
    () => (snapshot?.questions ?? []).filter(
      (q: any) => q && q.live !== false && (q.status === undefined || q.status === 'waiting'),
    ),
    [snapshot?.questions],
  );
  const waitingQuestionsCount = waitingQuestions.length;

  const canStop = (runStatus === 'running' || runStatus === 'pending') && access?.stop !== false;
  const canResume =
    runStatus === 'stopped' &&
    !supersededBy &&
    stopReason !== 'superseded' &&
    access?.resume !== false;
  const canConfigure = access?.configure !== false;
  const effectiveSandbox = snapshot?.meta?.effectiveSandboxMode ?? 'workspace-write';

  const handleConfigureRun = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!runId || busyAction) return;
    setBusyAction('configureRun');
    setActionError('');
    try {
      const concurrencyNum = runConcurrencyDraft.trim() ? Number(runConcurrencyDraft) : undefined;
      await rpc('configureRun', {
        runId,
        subagentPermission: runPermissionDraft,
        subagentModel: runModelDraft.trim() || null,
        ...(concurrencyNum !== undefined && Number.isFinite(concurrencyNum) && concurrencyNum >= 1
          ? { maxConcurrency: concurrencyNum }
          : {}),
      });
      await onChanged?.();
      setConfigOpen(false);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyAction('');
    }
  };

  const handleConfigureActor = async (actorId: string, model: string, permission: string) => {
    if (!runId || busyAction) return;
    setBusyAction(`actor:${actorId}`);
    setActionError('');
    try {
      await rpc('configureActor', {
        runId,
        actorId,
        model: model.trim() || null,
        subagentPermission: permission || 'inherit',
      });
      await onChanged?.();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyAction('');
    }
  };

  const graph = snapshot?.meta?.graph;
  const resultError = snapshot?.error ?? run?.error;

  const runAction = async (kind: 'stop' | 'resume') => {
    if (!runId || busyAction) return;
    setBusyAction(kind);
    setActionError('');
    try {
      await rpc(kind, { runId });
      await onChanged?.();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyAction('');
    }
  };

  const handleOpenArtifact = (artifactId: string, version: number) => {
    setSelectedArtifactId(artifactId);
    setSelectedActor(null);
    setSection('artifacts');
    onOpenArtifact?.(artifactId, version);
  };

  const canOpenActor = typeof onOpenActorTab === 'function';

  const openActor = (actorId: string, label: string) => {
    if (!canOpenActor) return;
    const matched = actors.find(
      (actor) => `${actor.siteId}@${actor.ordinal}` === actorId || actor.sessionId === actorId,
    );
    const childSessionId = matched?.sessionId;
    if (childSessionId) {
      onOpenActorTab(childSessionId, label);
    }
  };

  const selectedActorMeta = useMemo(() => {
    if (!selectedActor) return undefined;
    const idx = actors.findIndex(
      (actor) => `${actor.siteId}@${actor.ordinal}` === selectedActor.id || actor.sessionId === selectedActor.id,
    );
    const actor = idx >= 0 ? actors[idx] : undefined;
    return { actor, index: idx >= 0 ? idx : 0 };
  }, [actors, selectedActor]);

  if (loadError && !snapshot) {
    const isClosed = loadErrorCode === 'workflow/session-closed';
    return (
      <div className="dwf-run-detail dwf-load-state" data-testid="run-load-state">
        <div className="dwf-run-load-title">
          {isClosed ? t('errors.sessionClosedTitle') : t('errors.title')}
        </div>
        <div className="dwf-error-banner">
          <span>
            {isClosed ? t('errors.sessionClosedBody') : loadError}
          </span>
        </div>
        <div className="dwf-inline-actions">
          {ownerSessionId && onOpenSession ? (
            <button
              className="dwf-outline-btn"
              onClick={() => onOpenSession(ownerSessionId)}
              type="button"
            >
              <ExternalLink size={13} />
              <span>{t('errors.openSession')}</span>
            </button>
          ) : null}
          {(!isClosed || onChanged) ? (
            <button className="dwf-outline-btn" onClick={() => void onChanged?.()} type="button">
              <RefreshCw size={13} />
              <span>{t('refresh')}</span>
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="dwf-run-detail dwf-loading" data-testid="run-loading">
        <div className="dwf-message">{t('run.loading')}</div>
      </div>
    );
  }

  const primaryArtifact = resolvePrimaryArtifact(artifacts);
  const restArtifacts = primaryArtifact
    ? artifacts.filter((item) => item.id !== primaryArtifact.id)
    : [];

  return (
    <div className="dwf-run-detail" data-run-id={runId} data-run-status={runStatus}>
      {/* ZCode-style Run Status Header */}
      <header className="dwf-run-header" data-testid="workflow-run-header">
        <div className="dwf-run-head-top">
          <div className="dwf-run-title" title={title}>
            {title}
          </div>
          <div className="dwf-run-actions">
            {canResume ? (
              <button
                aria-label={t('run.resume')}
                className="dwf-outline-btn"
                data-testid="workflow-run-resume"
                disabled={busyAction !== ''}
                onClick={() => void runAction('resume')}
                type="button"
              >
                <RotateCcw aria-hidden="true" size={13} />
                <span>{t('run.resume')}</span>
              </button>
            ) : null}

            <button
              aria-label={t('run.stop')}
              disabled={!canStop || busyAction !== ''}
              className="dwf-outline-btn"
              data-testid="workflow-run-stop"
              onClick={() => void runAction('stop')}
              title={canStop ? t('run.stop') : t('run.stopDisabled')}
              type="button"
            >
              <Square aria-hidden="true" className="dwf-stop-square" size={11} />
              <span>{t('run.stop')}</span>
            </button>

            <button
              aria-expanded={inspectorOpen}
              className={`dwf-icon-btn ${inspectorOpen ? 'is-active' : ''}`.trim()}
              data-testid="workflow-run-inspector-toggle"
              onClick={() => setInspectorOpen((prev) => !prev)}
              title={t('run.inspector')}
              type="button"
            >
              <Code2 size={14} />
            </button>
            {canConfigure ? (
              <button
                aria-expanded={configOpen}
                className={`dwf-icon-btn ${configOpen ? 'is-active' : ''}`.trim()}
                data-testid="workflow-run-config-toggle"
                onClick={() => setConfigOpen((prev) => !prev)}
                title={t('run.configure')}
                type="button"
              >
                <SlidersHorizontal size={14} />
              </button>
            ) : null}
          </div>
        </div>

        {/* Status row */}
        <div
          aria-live="polite"
          className="dwf-run-status-row"
          data-testid="run-status-live"
          role="status"
        >
          <span className="dwf-sr-only">
            {t('a11y.runStatus', { status: statusLabel(runStatus, t) })}
          </span>
          <WorkflowStatusDot size={14} tone={statusDotTone(runStatus)} />
          <span className={`dwf-status-word ${statusDotTone(runStatus)}`}>
            {statusLabel(runStatus, t)}
          </span>
          {stopReason ? (
            <span className="dwf-status-reason">
              · {t(`run.stopReason.${stopReason}`)}
            </span>
          ) : null}
          {waitingHolesCount > 0 ? (
            <span className="dwf-chip is-warn">{t('run.waitingHoles', { count: waitingHolesCount })}</span>
          ) : null}
          {waitingQuestionsCount > 0 ? (
            <span className="dwf-chip is-accent">
              {t('run.waitingQuestions', { count: waitingQuestionsCount })}
            </span>
          ) : null}
          {snapshot?.maxConcurrency !== undefined ? (
            <span className="dwf-chip is-muted">
              {t('run.concurrency', { cap: snapshot.maxConcurrency })}
            </span>
          ) : null}
          <span className="dwf-chip is-muted" data-testid="run-sandbox-badge">
            {t('run.sandbox', { mode: t(`settings.permission.${effectiveSandbox}.label`) })}
          </span>
          {snapshot?.possiblyInterrupted ? (
            <span className="dwf-chip is-warn">{t('run.possiblyInterrupted')}</span>
          ) : null}
        </div>

        {/* Lineage rows */}
        {resumedFrom ? (
          <div className="dwf-run-lineage">
            <span>{t('run.resumedFrom')}</span>
            {onOpenRun ? (
              <button
                className="dwf-run-lineage-link dwf-mono"
                onClick={() => onOpenRun(resumedFrom)}
                type="button"
              >
                <span>{resumedFrom}</span>
                <ArrowUpRight aria-hidden="true" size={12} />
              </button>
            ) : (
              <span className="dwf-mono">{resumedFrom}</span>
            )}
          </div>
        ) : null}

        {supersededBy ? (
          <div className="dwf-run-lineage">
            <span>{t('run.supersededBy')}</span>
            {onOpenRun ? (
              <button
                className="dwf-run-lineage-link dwf-mono"
                onClick={() => onOpenRun(supersededBy)}
                type="button"
              >
                <span>{supersededBy}</span>
                <ArrowUpRight aria-hidden="true" size={12} />
              </button>
            ) : (
              <span className="dwf-mono">{supersededBy}</span>
            )}
          </div>
        ) : null}

        {/* Summary row */}
        <div className="dwf-run-summary" data-testid="workflow-run-summary">
          <List aria-hidden="true" className="dwf-run-summary-ic" size={14} />
          <div className="dwf-run-summary-items dwf-num">
            {subagentModel ? (
              <span className="dwf-summary-item">
                {t('run.summary.subagentModel', { model: subagentModel })}
              </span>
            ) : null}
            {actors.length > 0 ? (
              <span className="dwf-summary-item">
                {t('run.summary.agents', { count: actors.length })}
              </span>
            ) : null}
            {nodesObserved > 0 ? (
              <span className="dwf-summary-item">
                {t('run.summary.steps', { settled: nodesSettled, observed: nodesObserved })}
              </span>
            ) : null}
            <span className="dwf-summary-item">
              {t('run.summary.tokens', { tokens: Number(spentTokens).toLocaleString() })}
            </span>
            {artifacts.length > 0 ? (
              <span className="dwf-summary-item">
                {t('run.summary.artifacts', { count: artifacts.length })}
              </span>
            ) : null}
          </div>
        </div>

        {configOpen && canConfigure ? (
          <form className="dwf-run-config-card" data-testid="workflow-run-config-panel" onSubmit={(e) => void handleConfigureRun(e)}>
            <div className="dwf-run-config-grid">
              <div className="dwf-run-config-field dwf-run-config-field-wide">
                <span className="dwf-run-config-label">{t('approval.adjust.model')}</span>
                <WorkflowModelSelect
                  ariaLabel={t('approval.adjust.model')}
                  disabled={busyAction === 'configureRun'}
                  effortLabel={t('run.reasoningEffort')}
                  groups={modelGroups}
                  inheritLabel={t('approval.defaultModel')}
                  onChange={setRunModelDraft}
                  searchClearLabel={t('settings.model.searchClear')}
                  searchEmptyLabel={t('settings.model.searchEmpty')}
                  searchPlaceholder={t('settings.model.searchPlaceholder')}
                  testId="workflow-run-model-select"
                  value={runModelDraft}
                />
              </div>

              <label className="dwf-run-config-field">
                <span className="dwf-run-config-label">{t('approval.adjust.permission')}</span>
                <select
                  aria-label={t('approval.adjust.permission')}
                  className="dwf-select dwf-run-config-control"
                  disabled={busyAction === 'configureRun'}
                  onChange={(e) => setRunPermissionDraft(e.target.value)}
                  value={runPermissionDraft}
                >
                  <option value="inherit">{t('settings.permission.inherit.label')}</option>
                  <option value="read-only">{t('settings.permission.read-only.label')}</option>
                  <option value="workspace-write">{t('settings.permission.workspace-write.label')}</option>
                  <option value="danger-full-access">{t('settings.permission.danger-full-access.label')}</option>
                </select>
              </label>

              <div className="dwf-run-config-field">
                <span className="dwf-run-config-label">{t('approval.adjust.concurrency')}</span>
                <div className="dwf-run-config-stepper">
                  <button
                    aria-label={t('approval.adjust.decrease')}
                    className="dwf-icon-btn"
                    disabled={busyAction === 'configureRun' || (Number(runConcurrencyDraft) || Number(snapshot?.maxConcurrency ?? 1)) <= 1}
                    onClick={() => {
                      const current = Number(runConcurrencyDraft) || Number(snapshot?.maxConcurrency ?? 1) || 1;
                      setRunConcurrencyDraft(String(Math.max(1, current - 1)));
                    }}
                    type="button"
                  >
                    <Minus size={13} />
                  </button>
                  <input
                    aria-label={t('approval.adjust.concurrency')}
                    className="dwf-input dwf-run-config-num dwf-num"
                    disabled={busyAction === 'configureRun'}
                    inputMode="numeric"
                    min={1}
                    onChange={(e) => setRunConcurrencyDraft(e.target.value)}
                    placeholder={String(snapshot?.maxConcurrency ?? '')}
                    type="number"
                    value={runConcurrencyDraft}
                  />
                  <button
                    aria-label={t('approval.adjust.increase')}
                    className="dwf-icon-btn"
                    disabled={busyAction === 'configureRun'}
                    onClick={() => {
                      const current = Number(runConcurrencyDraft) || Number(snapshot?.maxConcurrency ?? 1) || 1;
                      setRunConcurrencyDraft(String(current + 1));
                    }}
                    type="button"
                  >
                    <Plus size={13} />
                  </button>
                </div>
              </div>
            </div>

            <div className="dwf-run-config-actions">
              <button
                className="dwf-outline-btn is-ghost"
                onClick={() => setConfigOpen(false)}
                type="button"
              >
                {t('common.close')}
              </button>
              <button className="dwf-btn dwf-btn-primary dwf-run-config-apply" disabled={busyAction === 'configureRun'} type="submit">
                {t('settings.apply')}
              </button>
            </div>
          </form>
        ) : null}

        {actionError ? <div className="dwf-error-banner">{actionError}</div> : null}

        {/* Optional inspector tabs (hidden in default ZCode clean view unless toggled or deep-linked) */}
        {inspectorOpen ? (
          <div
            className="dwf-inspector-bar"
            onKeyDown={(e) => activateTabKey(e, SECTIONS, section, setSection)}
            role="tablist"
          >
            {SECTIONS.map((sec) => (
              <button
                aria-selected={section === sec}
                className={`dwf-inspector-tab ${section === sec ? 'is-active' : ''}`.trim()}
                key={sec}
                onClick={() => setSection(sec)}
                role="tab"
                type="button"
              >
                {t(`run.section.${sec}`)}
              </button>
            ))}
            {section === 'timeline' ? (
              <button
                className="dwf-inspector-mode-btn"
                onClick={() => setTimelineMode((m) => (m === 'spine' ? 'horizontal' : 'spine'))}
                type="button"
              >
                {timelineMode === 'spine' ? t('run.viewHorizontal') : t('run.viewSpine')}
              </button>
            ) : null}
          </div>
        ) : null}
      </header>

      {/* Main content area */}
      <div className="dwf-run-body">
        {section === 'timeline' && selectedActor ? (
          <section className="dwf-actor-chat-view" data-testid="workflow-actor-drawer">
            <div className="dwf-actor-chat-bar">
              <button
                className="dwf-back-link"
                onClick={() => setSelectedActor(null)}
                type="button"
              >
                <ArrowLeft size={14} />
                <span>{t('common.back')}</span>
              </button>
              <div className="dwf-actor-chat-identity">
                <WorkflowWhaleAvatar
                  avatarIndex={selectedActorMeta?.index ?? 0}
                  name={selectedActor.label}
                  size={18}
                />
                <span className="dwf-actor-chat-title" title={selectedActor.label}>
                  {selectedActor.label}
                </span>
                {selectedActorMeta?.actor?.resolvedModel ? (
                  <span className="dwf-chip is-muted dwf-mono">
                    {selectedActorMeta.actor.resolvedModel}
                  </span>
                ) : null}
              </div>
              <div className="dwf-actor-chat-actions">
                <button
                  aria-label={t('refresh')}
                  className="dwf-icon-btn"
                  onClick={() => setActorRefreshTick((n) => n + 1)}
                  title={t('refresh')}
                  type="button"
                >
                  <RefreshCw size={13} />
                </button>
                {onOpenActorTab && selectedActorMeta?.actor?.sessionId ? (
                  <button
                    aria-label={t('actors.open')}
                    className="dwf-icon-btn"
                    onClick={() => onOpenActorTab(selectedActorMeta.actor.sessionId, selectedActor.label)}
                    title={t('actors.open')}
                    type="button"
                  >
                    <ExternalLink size={13} />
                  </button>
                ) : null}
              </div>
            </div>
            <div className="dwf-actor-chat-body">
              <LiveActorTranscript
                actorId={selectedActor.id}
                refreshKey={(runStatus === 'running' ? refreshKey : 0) + actorRefreshTick}
                rpc={assetRpc}
                runId={runId}
                t={t}
              />
            </div>
          </section>
        ) : section === 'timeline' ? (
          <>
            {/* Result section (always separated cleanly from header & spine) */}
            {runStatus === 'completed' ? (
              <section className="dwf-result-section" data-testid="workflow-run-result">
                <div className="dwf-result-label">{t('run.resultTitle')}</div>
                {snapshot?.result !== undefined && snapshot?.result !== '' ? (
                  <div className="dwf-result-content">
                    <ResultBody t={t} value={snapshot.result} />
                  </div>
                ) : (
                  <p className="dwf-result-hint">{t('run.resultCompletedHint')}</p>
                )}
              </section>
            ) : runStatus === 'errored' ? (
              <section className="dwf-result-section is-error" data-testid="workflow-run-error">
                <div className="dwf-result-label is-error">
                  <span>{t('run.resultErrored')}</span>
                  {resultError?.code ? (
                    <span className="dwf-error-code dwf-mono">{resultError.code}</span>
                  ) : null}
                </div>
                <p className="dwf-result-error-msg">
                  {resultError?.message ?? resultError?.code ?? t('run.noError')}
                </p>
              </section>
            ) : runStatus === 'stopped' ? (
              <section className="dwf-result-section is-stopped" data-testid="workflow-run-stopped">
                <div className="dwf-result-label">
                  {t('run.resultStopped')}
                  {stopReason ? ` · ${t(`run.stopReason.${stopReason}`)}` : ''}
                </div>
                {resultError?.message ? (
                  <p className="dwf-result-error-msg">{resultError.message}</p>
                ) : null}
              </section>
            ) : null}

            {/* Phase Spine OR Horizontal Timeline view */}
            {timelineMode === 'horizontal' && graph ? (
              <div className="dwf-run-horizontal-tl">
                <WorkflowTimeline
                  graph={graph}
                  {...(canOpenActor
                    ? {
                        onOpenPill: (pill) => {
                          if (!pill.instance) return;
                          const aid = `${pill.instance.siteId}@${pill.instance.ordinal}`;
                          openActor(aid, pill.lane?.name ?? aid);
                        },
                      }
                    : {})}
                  snapshot={snapshot}
                  t={t}
                />
                {waitingQuestionsCount > 0 ? (
                  <div className="dwf-spine-orphan-box" data-testid="run-questions">
                    <QuestionList
                      disabled={access?.answer === false}
                      onAnswer={async (qid, answer) => {
                        await rpc('answer', { qid, answer });
                        await onChanged?.();
                      }}
                      questions={waitingQuestions}
                      t={t}
                    />
                  </div>
                ) : null}
                {waitingHolesCount > 0 ? (
                  <div className="dwf-spine-orphan-box" data-testid="run-holes">
                    <HoleList
                      disabled={access?.fill === false}
                      holes={snapshot.holes}
                      onFill={async (holeId, body) => {
                        await rpc('fill', { runId, holeId, script: body });
                        await onChanged?.();
                      }}
                      t={t}
                    />
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="dwf-run-spine-wrap">
                <WorkflowRunPhaseList
                  {...(access ? { access } : {})}
                  graph={graph}
                  onChanged={onChanged}
                  {...(canOpenActor ? { onSelectActor: openActor } : {})}
                  rpc={rpc}
                  runId={runId}
                  selectedActorId={selectedActor?.id}
                  snapshot={snapshot}
                  t={t}
                />
              </div>
            )}

            {/* Artifacts Section (ZCode bottom block) */}
            {artifacts.length > 0 ? (
              <section
                className="dwf-artifacts-sec"
                data-artifacts-open={artifactsExpanded ? 'true' : 'false'}
                data-testid="workflow-run-artifacts-section"
              >
                <button
                  aria-expanded={artifactsExpanded}
                  className="dwf-artifacts-toggle"
                  onClick={() => setArtifactsExpanded((prev) => !prev)}
                  type="button"
                >
                  <span className="dwf-artifacts-title">{t('run.section.artifacts')}</span>
                  <span className="dwf-artifacts-count dwf-num">{artifacts.length}</span>
                  {!artifactsExpanded && primaryArtifact ? (
                    <span className="dwf-artifacts-collapsed-name">
                      · {artifactDisplayTitle(primaryArtifact)}
                    </span>
                  ) : null}
                  <ChevronRight
                    aria-hidden="true"
                    className={`dwf-artifacts-chev ${artifactsExpanded ? 'is-open' : ''}`}
                    size={14}
                  />
                </button>

                {artifactsExpanded ? (
                  primaryArtifact ? (
                    <div className="dwf-artifacts-primary-body">
                      <WorkflowArtifactRow
                        artifact={primaryArtifact}
                        {...(snippets[primaryArtifact.id]
                          ? { description: primaryArtifact.description ?? snippets[primaryArtifact.id] }
                          : {})}
                        onOpen={handleOpenArtifact}
                        preview={
                          <WorkflowArtifactTilePreview
                            artifact={primaryArtifact}
                            onSnippet={(id, snip) =>
                              setSnippets((prev) => (prev[id] === snip ? prev : { ...prev, [id]: snip }))
                            }
                            rpc={assetRpc}
                            runId={runId}
                            snapshot={snapshot}
                          />
                        }
                        t={t}
                      />
                      <WorkflowArtifactIndex
                        artifacts={restArtifacts}
                        onOpen={handleOpenArtifact}
                        rule
                        t={t}
                      />
                    </div>
                  ) : (
                    <div className="dwf-artifacts-gallery">
                      {artifacts.map((artifact) => (
                        <WorkflowArtifactTile
                          artifact={artifact}
                          key={artifact.id}
                          onOpen={handleOpenArtifact}
                          preview={
                            <WorkflowArtifactTilePreview
                              artifact={artifact}
                              rpc={assetRpc}
                              runId={runId}
                              snapshot={snapshot}
                            />
                          }
                          t={t}
                        />
                      ))}
                    </div>
                  )
                ) : null}
              </section>
            ) : null}
          </>
        ) : section === 'artifacts' ? (
          <div className="dwf-subview">
            <div className="dwf-subview-bar">
              <button
                className="dwf-back-link"
                onClick={() => setSection('timeline')}
                type="button"
              >
                <ArrowLeft size={14} />
                <span>{t('common.back')}</span>
              </button>
              {artifacts.length > 1 ? (
                <div className="dwf-artifact-tabs">
                  {artifacts.map((item) => (
                    <button
                      className={`dwf-chip-tab ${activeArtifact?.id === item.id ? 'is-active' : ''}`.trim()}
                      key={item.id}
                      onClick={() => setSelectedArtifactId(item.id)}
                      type="button"
                    >
                      {artifactDisplayTitle(item)}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            {activeArtifact ? (
              <ArtifactView artifact={activeArtifact} rpc={assetRpc} runId={runId} snapshot={snapshot} t={t} />
            ) : (
              <div className="dwf-empty-subtle">{t('artifacts.empty')}</div>
            )}
          </div>
        ) : section === 'actors' ? (
          <div className="dwf-subview">
            <div className="dwf-subview-bar">
              <button className="dwf-back-link" onClick={() => setSection('timeline')} type="button">
                <ArrowLeft size={14} />
                <span>{t('common.back')}</span>
              </button>
              <span className="dwf-subview-label">{t('run.section.actors')}</span>
            </div>
            {actors.length === 0 ? (
              <div className="dwf-empty-subtle">{t('actors.empty')}</div>
            ) : (
              <div className="dwf-actor-list">
                {actors.map((actor, idx) => {
                  const aid = `${actor.siteId}@${actor.ordinal}`;
                  const label = actor.name ?? aid;
                  const draft = actorDrafts[aid] ?? {
                    model: actor.resolvedModel ?? '',
                    permission: actor.sandboxMode ?? 'inherit',
                  };
                  const actorSandbox = actor.effectiveSandboxMode ?? effectiveSandbox;
                  return (
                    <div className="dwf-actor-row" key={aid}>
                      <button
                        className={`dwf-actor-card ${selectedActor?.id === aid ? 'is-active' : ''}`.trim()}
                        disabled={!canOpenActor}
                        onClick={canOpenActor ? () => openActor(aid, label) : undefined}
                        type="button"
                      >
                        <WorkflowWhaleAvatar avatarIndex={idx} name={label} size={18} />
                        <span className="dwf-actor-card-name">{label}</span>
                        {actor.resolvedModel ? (
                          <span className="dwf-actor-card-model dwf-mono">{actor.resolvedModel}</span>
                        ) : null}
                        <span className="dwf-chip is-muted">
                          {t(`settings.permission.${actorSandbox}.label`)}
                        </span>
                      </button>
                      {canConfigure ? (
                        <form
                          className="dwf-actor-controls"
                          data-testid={`actor-config-${aid}`}
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleConfigureActor(aid, draft.model, draft.permission);
                          }}
                        >
                          <WorkflowModelSelect
                            ariaLabel={`${label} ${t('approval.adjust.model')}`}
                            className="dwf-actor-model-select"
                            disabled={busyAction === `actor:${aid}`}
                            effortLabel={t('run.reasoningEffort')}
                            groups={modelGroups}
                            inheritLabel={t('approval.defaultModel')}
                            onChange={(nextModel) => setActorDrafts((prev) => ({
                              ...prev,
                              [aid]: { ...draft, model: nextModel },
                            }))}
                            searchClearLabel={t('settings.model.searchClear')}
                            searchEmptyLabel={t('settings.model.searchEmpty')}
                            searchPlaceholder={t('settings.model.searchPlaceholder')}
                            value={draft.model}
                          />
                          <select
                            aria-label={`${label} ${t('approval.adjust.permission')}`}
                            className="dwf-select"
                            value={draft.permission}
                            onChange={(e) => setActorDrafts((prev) => ({
                              ...prev,
                              [aid]: { ...draft, permission: e.target.value },
                            }))}
                          >
                            <option value="inherit">{t('settings.permission.inherit.label')}</option>
                            <option value="read-only">{t('settings.permission.read-only.label')}</option>
                            <option value="workspace-write">{t('settings.permission.workspace-write.label')}</option>
                            <option value="danger-full-access">{t('settings.permission.danger-full-access.label')}</option>
                          </select>
                          <button
                            className="dwf-outline-btn"
                            disabled={busyAction === `actor:${aid}`}
                            type="submit"
                          >
                            {t('settings.apply')}
                          </button>
                        </form>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
            {selectedActor ? (
              <LiveActorTranscript
                actorId={selectedActor.id}
                refreshKey={(runStatus === 'running' ? refreshKey : 0) + actorRefreshTick}
                rpc={assetRpc}
                runId={runId}
                t={t}
              />
            ) : null}
          </div>
        ) : section === 'steps' ? (
          <div className="dwf-subview">
            <div className="dwf-subview-bar">
              <button className="dwf-back-link" onClick={() => setSection('timeline')} type="button">
                <ArrowLeft size={14} />
                <span>{t('common.back')}</span>
              </button>
              <span className="dwf-subview-label">{t('run.section.steps')}</span>
            </div>
            {(snapshot.nodes ?? []).length === 0 ? (
              <div className="dwf-empty-subtle">{t('steps.empty')}</div>
            ) : (
              <div className="dwf-steps-list">
                {(() => {
                  const groups = new Map<string, any[]>();
                  for (const node of snapshot.nodes ?? []) {
                    const phaseName = node.phaseName ?? t('steps.unphased');
                    const list = groups.get(phaseName) ?? [];
                    list.push(node);
                    groups.set(phaseName, list);
                  }
                  return [...groups.entries()].map(([phaseName, items]) => (
                    <div className="dwf-phase" key={phaseName}>
                      <h4 className="dwf-phase-title">{phaseName}</h4>
                      {items.map((node: any, idx: number) => {
                        const st = nodeStatusLabel(node);
                        const err = failureOf(node);
                        const defaultOpen = st === 'running' || st === 'errored';
                        return (
                          <details
                            className="dwf-step"
                            key={`${node.siteId}@${node.ordinal}-${idx}`}
                            open={defaultOpen}
                          >
                            <summary className="dwf-step-row">
                              <WorkflowStatusDot size={12} tone={statusDotTone(st)} />
                              <span className="dwf-step-name">{node.phaseName ?? node.kind ?? node.siteId}</span>
                              <span className="dwf-step-site dwf-mono">
                                {node.siteId}@{node.ordinal}
                              </span>
                              <span className="dwf-step-state">{statusLabel(st, t)}</span>
                              {node.stats?.durationMs !== undefined ? (
                                <span className="dwf-step-dur dwf-num">{formatDuration(node.stats.durationMs)}</span>
                              ) : null}
                            </summary>
                            {err?.message ? <div className="dwf-step-err">{err.message}</div> : null}
                            {node.result !== undefined ? <ResultBody t={t} value={node.result} /> : null}
                          </details>
                        );
                      })}
                    </div>
                  ));
                })()}
              </div>
            )}
          </div>
        ) : section === 'events' ? (
          <div className="dwf-subview">
            <div className="dwf-subview-bar">
              <button className="dwf-back-link" onClick={() => setSection('timeline')} type="button">
                <ArrowLeft size={14} />
                <span>{t('common.back')}</span>
              </button>
              <span className="dwf-subview-label">{t('run.section.events')}</span>
            </div>
            <div className="dwf-events-list">
              {(snapshot.events ?? []).slice(-120).map((stored: any) => (
                <div className="dwf-event-row" key={stored.sequence}>
                  <span className="dwf-event-seq dwf-num">#{stored.sequence}</span>
                  <span className="dwf-event-type dwf-mono">{stored.event?.type ?? 'event'}</span>
                  {stored.event?.phaseName ? (
                    <span className="dwf-event-meta">{stored.event.phaseName}</span>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="dwf-subview">
            <div className="dwf-subview-bar">
              <button className="dwf-back-link" onClick={() => setSection('timeline')} type="button">
                <ArrowLeft size={14} />
                <span>{t('common.back')}</span>
              </button>
              <span className="dwf-subview-label">{t('run.section.source')}</span>
              {snapshot.scriptPath ? (
                <span className="dwf-mono dwf-subview-path">{snapshot.scriptPath}</span>
              ) : null}
            </div>
            {snapshot.scriptText ? (
              <pre className="dwf-code-block">{snapshot.scriptText}</pre>
            ) : (
              <div className="dwf-empty-subtle">
                <FileText size={14} />
                <span>{t('run.noScript')}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
