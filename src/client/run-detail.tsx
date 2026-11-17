import React, { useEffect, useMemo, useState } from 'react';
import { ExternalLink, FileText, GitBranch, Play, RefreshCw, Square } from 'lucide-react';
import { ActorTranscript } from './transcript.js';
import { ArtifactView, MarkdownText } from './artifacts.js';
import { HoleList } from './holes.js';
import { QuestionList } from './questions.js';
import { WorkflowTimeline, statusLabel } from './timeline.js';
import { activateTabKey } from './a11y.js';

type Translator = (key: string, params?: Record<string, unknown>) => string;
type Rpc = (endpoint: string, payload?: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;

export interface RunAccess {
  stop?: boolean;
  resume?: boolean;
  answer?: boolean;
  fill?: boolean;
}

export interface RunDetailProps {
  run: any;
  snapshot: any;
  t: Translator;
  rpc: Rpc;
  onChanged?: () => void | Promise<void>;
  onOpenRun?: (runId: string) => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenArtifact?: (artifactId: string, version: number) => void;
  access?: RunAccess;
  /** Initial tab; tests and deep links open `source`/`artifacts` directly. */
  initialSection?: RunSection;
  /**
   * Snapshot load failure. `session-closed` means the run's owning conversation is not
   * open (common right after a Desktop restart restores the run tab), so the body shows
   * an actionable state instead of a permanent "Loading…".
   */
  loadError?: string;
  loadErrorCode?: string;
  /** The session that owns this run, offered in the "open conversation" action. */
  ownerSessionId?: string;
}

const SECTIONS = ['timeline', 'actors', 'steps', 'events', 'artifacts', 'source'] as const;
export type RunSection = typeof SECTIONS[number];

/** Node phase/outcome -> the five run-status words the UI already translates. */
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

/** String results are text/markdown; objects become a key/value table. */
function ResultBody({ value, t }: { value: unknown; t: Translator }) {
  if (value === undefined) return <div className="dwf-message">{t('run.noResult')}</div>;
  if (typeof value === 'string') return value.trim() ? <MarkdownText text={value} /> : <div className="dwf-message">{t('run.noResult')}</div>;
  if (Array.isArray(value)) return <pre className="dwf-pre">{formatJson(value)}</pre>;
  if (typeof value === 'object' && value !== null) {
    const rows = Object.entries(value as Record<string, unknown>);
    return <table className="dwf-kvtable"><tbody>{rows.map(([key, cell]) => <tr key={key}>
      <th>{key}</th>
      <td>{typeof cell === 'object' && cell !== null ? <pre className="dwf-pre">{formatJson(cell)}</pre> : String(cell)}</td>
    </tr>)}</tbody></table>;
  }
  return <pre className="dwf-pre">{String(value)}</pre>;
}

function deriveArtifacts(snapshot: any): any[] {
  if (Array.isArray(snapshot?.artifacts) && snapshot.artifacts.length > 0) return snapshot.artifacts;
  const byId = new Map<string, any>();
  for (const node of snapshot?.nodes ?? []) {
    const result = node?.result;
    if (!result?.id || !Number.isFinite(result.version)) continue;
    const previous = byId.get(result.id);
    if (!previous || result.version > previous.version) {
      byId.set(result.id, {
        id: result.id,
        kind: result.kind ?? 'file',
        title: result.title,
        version: result.version,
        contentType: result.contentType,
        bytes: result.bytes,
        sourcePath: result.sourcePath,
        itemCount: result.itemCount,
        primary: result.primary === true,
      });
    }
  }
  return [...byId.values()];
}

/**
 * Run detail: terminal state, usage, tabs (timeline / actors / steps / events /
 * artifacts / source), questions, holes. All failures stay in the component.
 */
export function RunDetail({ run, snapshot, t, rpc, onChanged, onOpenRun, onOpenSession, onOpenArtifact, access = {}, initialSection = 'timeline', loadError, loadErrorCode, ownerSessionId }: RunDetailProps) {
  const [section, setSection] = useState<RunSection>(initialSection);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [transcript, setTranscript] = useState<{ actorId: string; loading: boolean; error: string; data?: any } | undefined>(undefined);
  const [artifactFocus, setArtifactFocus] = useState<string | undefined>(undefined);

  useEffect(() => { setSection(initialSection); setError(''); setTranscript(undefined); setArtifactFocus(undefined); }, [run?.runId, initialSection]);

  const holeLabels = useMemo(
    () => new Map<string, { name?: string; type?: string }>(
      (snapshot?.holes ?? []).map((hole: any) => [String(hole.siteId), { name: hole.name, type: hole.type }] as [string, { name?: string; type?: string }]),
    ),
    [snapshot?.holes],
  );

  if (!snapshot) {
    const closed = loadErrorCode === 'workflow/session-closed';
    if (!loadError) return <div className="dwf-empty" data-testid="run-loading"><div><strong>{t('loading')}</strong>{run?.runId}</div></div>;
    return <div className="dwf-empty" data-testid="run-load-state">
      <div>
        <strong>{closed ? t('errors.sessionClosedTitle') : t('errors.title')}</strong>
        <div>{closed ? t('errors.sessionClosedBody') : loadError}</div>
        <div className="dwf-actions" style={{ justifyContent: 'center', marginTop: 12 }}>
          {closed && ownerSessionId && onOpenSession
            ? <button className="dwf-btn dwf-btn-primary" type="button" onClick={() => onOpenSession(ownerSessionId)}>{t('errors.openSession')}</button>
            : null}
          <button className="dwf-btn" type="button" onClick={() => void onChanged?.()}>{t('refresh')}</button>
        </div>
        <div className="dwf-row-meta" style={{ marginTop: 8 }}>{run?.runId}</div>
      </div>
    </div>;
  }

  const nodes: any[] = snapshot.nodes ?? [];
  const usage = snapshot.usage ?? {
    spentTokens: run?.spentTokens ?? 0,
    nodesObserved: nodes.length,
    nodesSettled: nodes.filter(node => node.phase === 'settled' || node.status === 'completed' || node.status === 'failed').length,
    nodesRunning: nodes.filter(node => nodeStatusLabel(node) === 'running').length,
    nodesFailed: nodes.filter(node => nodeStatusLabel(node) === 'errored').length,
  };
  const settledSteps = usage.nodesSettled ?? usage.nodesCompleted ?? 0;
  const artifacts = deriveArtifacts(snapshot);
  const result = snapshot.result ?? run?.result;
  const failure = snapshot.error ?? run?.failure;
  const stopReason = run?.stopReason ?? snapshot.stopReason;
  const createdAt = snapshot.meta?.createdAt ?? run?.createdAt;
  const stopped = run?.status === 'stopped';
  const resumable = stopped && stopReason !== 'superseded';
  const questions = Array.isArray(snapshot.questions) ? snapshot.questions : snapshot.pendingQuestions ?? [];
  // Each planned question carries its own `live`; the list-level flag stays true so one
  // stale row does not lock the inputs of the rows that are still answerable.
  const holes = snapshot.holes ?? [];

  const act = async (endpoint: string, payload: Record<string, unknown> = {}) => {
    setBusy(true);
    setError('');
    try {
      await rpc(endpoint, { runId: run.runId, ...payload });
      await onChanged?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const openTranscript = async (actor: any) => {
    const actorId = actor.sessionId;
    if (!actorId) return;
    setTranscript({ actorId, loading: true, error: '' });
    try {
      const data = await rpc('transcript', { runId: run.runId, actorId });
      setTranscript({ actorId, loading: false, error: '', data });
    } catch (cause) {
      setTranscript({ actorId, loading: false, error: cause instanceof Error ? cause.message : String(cause) });
    }
  };

  const openArtifact = (artifactId: string, version: number) => {
    if (onOpenArtifact) { onOpenArtifact(artifactId, version); return; }
    setSection('artifacts');
    setArtifactFocus(`${artifactId}:${version}`);
    if (typeof document !== 'undefined') document.getElementById(`dwf-artifact-${artifactId}-${version}`)?.scrollIntoView?.({ block: 'start' });
  };

  const groups: [string, any[]][] = [];
  const groupIndex = new Map<string, any[]>();
  for (const node of nodes) {
    const name = node.phaseName ?? t('steps.unphased');
    const list = groupIndex.get(name);
    if (list) list.push(node);
    else { const created = [node]; groupIndex.set(name, created); groups.push([name, created]); }
  }

  const stopReasonLabel = (reason: string | undefined): string | undefined => {
    if (!reason) return undefined;
    const key = `run.stopReason.${reason}`;
    const label = t(key);
    return label === key ? reason : label;
  };

  return <div className="dwf-run-detail" data-run-id={run.runId}>
    {/* The live region must stay a container: Chromium drops the node that carries
        `aria-live` when it collapses into a single text leaf, and the screen reader
        then sees LiveSetting=0. A nested <span> keeps the group and its text apart. */}
    <div className="dwf-sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="run-status-live"><span>{t('a11y.runStatus', { status: statusLabel(run.status, t) })}</span></div>
    <div className="dwf-titleline">
      <h2 title={run.name ?? run.label ?? run.runId}>{run.name ?? run.label ?? t('run.title')}</h2>
      <span className="dwf-status" data-state={run.status}><i className="dwf-dot" />{statusLabel(run.status, t)}</span>
      <div className="dwf-spacer" />
      {run.status === 'running' && <button className="dwf-btn dwf-btn-danger" type="button" aria-label={t('run.stop')} disabled={busy || access.stop === false} onClick={() => void act('stop')}><Square size={13} />{t('run.stop')}</button>}
      {resumable && <button className="dwf-btn dwf-btn-primary" type="button" aria-label={t('run.resume')} disabled={busy || access.resume === false} onClick={() => void act('resume')}><Play size={13} />{t('run.resume')}</button>}
      <button className="dwf-icon-btn" type="button" aria-label={t('refresh')} title={t('refresh')} onClick={() => void onChanged?.()}><RefreshCw size={14} /></button>
    </div>

    <div className="dwf-kv">
      <span>{run.runId}</span>
      <span>{t('run.usage', { tokens: usage.spentTokens ?? 0, steps: settledSteps, observed: usage.nodesObserved ?? nodes.length })}</span>
      {snapshot.maxConcurrency !== undefined && <span>{t('run.parallelism')}: {snapshot.maxConcurrency}</span>}
      {snapshot.subagentModel && <span>{t('approval.adjust.model')}: {snapshot.subagentModel}</span>}
      {snapshot.scriptPath && <span>{t('saved.path')}: <code>{snapshot.scriptPath}</code></span>}
      <span>{t('run.created')}: {createdAt ? new Date(createdAt).toLocaleString() : '—'}</span>
    </div>

    {(run.resumedFrom || run.supersededBy) && <div className="dwf-kv dwf-lineage">
      {run.resumedFrom && <span>{t('run.resumedFrom')}: {onOpenRun ? <button type="button" className="dwf-link" onClick={() => onOpenRun(run.resumedFrom)}>{run.resumedFrom}</button> : run.resumedFrom}</span>}
      {run.supersededBy && <span>{t('run.supersededBy')}: {onOpenRun ? <button type="button" className="dwf-link" onClick={() => onOpenRun(run.supersededBy)}>{run.supersededBy}</button> : run.supersededBy}</span>}
    </div>}

    {run.status === 'completed' && <div className="dwf-terminal" data-testid="run-result">
      <div className="dwf-section-title">{t('run.result')}</div>
      {result === undefined
        ? <div className="dwf-message">{t('run.resultHint')}</div>
        : typeof result === 'string'
          ? <MarkdownText text={result.slice(0, 4000)} />
          : <pre className="dwf-pre dwf-result-preview">{formatJson(result).slice(0, 4000)}</pre>}
    </div>}

    {(run.status === 'errored' || run.status === 'stopped') && <div className="dwf-terminal" data-kind="error" data-testid="run-error">
      <div className="dwf-section-title">{run.status === 'stopped' ? t('run.resultStopped') : t('run.resultErrored')}{stopReasonLabel(stopReason) ? ` · ${stopReasonLabel(stopReason)}` : ''}</div>
      {(failure || run.status === 'errored') && <div className="dwf-message" data-kind="error">
        {failure?.message ?? t('run.noError')}
        {failure?.code && <code className="dwf-error-code">{failure.code}</code>}
      </div>}
    </div>}

    {error && <div className="dwf-message" data-kind="error" data-testid="run-detail-error" role="alert">{error}</div>}

    <div className="dwf-run-tabs">
      <nav className="dwf-tabs" role="tablist" aria-label={t('run.views')} onKeyDown={event => activateTabKey(event, [...SECTIONS], section, setSection)}>
        {SECTIONS.map(key => <button
          key={key}
          className="dwf-tab"
          type="button"
          role="tab"
          id={`dwf-run-tab-${key}`}
          aria-selected={section === key}
          aria-controls="dwf-run-panel"
          tabIndex={section === key ? 0 : -1}
          onClick={() => setSection(key)}
        >{t(`view.${key}`)}{key === 'artifacts' && artifacts.length > 0 ? ` (${artifacts.length})` : ''}</button>)}
      </nav>
    </div>

    <section role="tabpanel" id="dwf-run-panel" aria-labelledby={`dwf-run-tab-${section}`} className="dwf-block">
      {section === 'timeline' && ((snapshot.meta?.graph?.steps?.length ?? 0) > 0
        ? <WorkflowTimeline graph={snapshot.meta?.graph} snapshot={snapshot} t={t} holeLabels={holeLabels} />
        : <div className="dwf-message">{t('timeline.unavailable')}</div>)}
      {section === 'actors' && <div>
        {(snapshot.actors ?? []).length ? (snapshot.actors ?? []).map((actor: any) => <div className="dwf-row" key={actor.sessionId ?? `${actor.siteId}@${actor.ordinal}`}>
          <GitBranch size={15} />
          <span className="dwf-row-main">
            <span className="dwf-row-title">{actor.name || actor.persona?.name || actor.sessionId || `${actor.siteId}@${actor.ordinal}`}</span>
            <span className="dwf-row-meta">{actor.siteId}@{actor.ordinal}{actor.sessionId ? ` · ${actor.sessionId}` : ''}{actor.resolvedModel ? ` · ${actor.resolvedModel}` : ''}</span>
          </span>
          <button className="dwf-btn" type="button" disabled={!actor.sessionId} onClick={() => void openTranscript(actor)}>{t('actors.transcript')}</button>
          {actor.sessionId && onOpenSession && <button className="dwf-icon-btn" type="button" aria-label={t('actors.open')} title={t('actors.open')} onClick={() => onOpenSession(actor.sessionId)}><ExternalLink size={14} /></button>}
        </div>) : <div className="dwf-message">{t('actors.empty')}</div>}
        {transcript && <div className="dwf-transcript-block">
          <h3>{t('actors.transcript')}</h3>
          <ActorTranscript transcript={transcript.data} loading={transcript.loading} error={transcript.error} t={t} />
        </div>}
      </div>}
      {section === 'steps' && <div>
        {nodes.length === 0 && <div className="dwf-message">{t('steps.empty')}</div>}
        {groups.map(([phaseName, phaseNodes]) => <section className="dwf-phase" key={phaseName}>
          <h3 className="dwf-phase-title">{phaseName}</h3>
          {phaseNodes.map((node: any) => {
            const status = nodeStatusLabel(node);
            const open = status === 'running' || status === 'errored';
            const nodeFailure = failureOf(node);
            const artifact = node.result?.id && Number.isFinite(node.result.version) ? node.result : undefined;
            return <details className="dwf-card dwf-step" key={`${node.kind}-${node.siteId}-${node.ordinal}`} open={open} data-status={status}>
              <summary className="dwf-split">
                <span>{node.name ?? node.label ?? node.kind ?? node.siteId}</span>
                <span className="dwf-status" data-state={status}><i className="dwf-dot" />{statusLabel(status, t)}</span>
              </summary>
              <div className="dwf-kv">
                <span>{node.siteId} #{node.ordinal}</span>
                {node.phaseName && <span>{node.phaseName}</span>}
                {node.stats?.tokens !== undefined && <span>{node.stats.tokens} {t('run.tokens')}</span>}
                {node.stats?.toolCalls !== undefined && <span>{node.stats.toolCalls} {t('run.tools')}</span>}
              </div>
              {nodeFailure && <div className="dwf-message" data-kind="error" data-testid="step-failure">
                <strong>{nodeFailure.message ?? t('run.noError')}</strong>
                {nodeFailure.code && <code className="dwf-error-code">{nodeFailure.code}</code>}
              </div>}
              {node.result !== undefined && <div className="dwf-step-result"><ResultBody value={node.result} t={t} /></div>}
              {artifact && <button className="dwf-btn" type="button" onClick={() => openArtifact(artifact.id, artifact.version)}><FileText size={13} />{t('steps.openArtifact')}</button>}
            </details>;
          })}
        </section>)}
      </div>}
      {section === 'events' && <div>
        {(snapshot.events ?? []).length === 0 && <div className="dwf-message">{t('events.empty')}</div>}
        {(snapshot.events ?? []).slice(-500).reverse().map((stored: any, index: number) => {
          const payload = stored?.event ?? stored;
          const type = payload?.type ?? t('events.unknown');
          const sequence = stored?.sequence;
          const time = stored?.timeCreated;
          return <details className="dwf-card dwf-event" key={`${sequence ?? index}:${type}`}>
            <summary className="dwf-split">
              <span><code>#{sequence ?? '—'}</code> {type}</span>
              <time>{typeof time === 'number' ? new Date(time).toLocaleTimeString() : ''}</time>
            </summary>
            <pre className="dwf-pre">{formatJson(payload)}</pre>
          </details>;
        })}
      </div>}
      {section === 'artifacts' && <div>
        {artifacts.length === 0 && <div className="dwf-message">{t('artifacts.empty')}</div>}
        {artifacts.map((artifact: any) => {
          const node = nodes.find((candidate: any) => candidate.result?.id === artifact.id && candidate.result?.version === artifact.version);
          return <div id={`dwf-artifact-${artifact.id}-${artifact.version}`} key={`${artifact.id}:${artifact.version}`} data-focused={artifactFocus === `${artifact.id}:${artifact.version}` ? 'true' : undefined}>
            <ArtifactView artifact={artifact} node={node} snapshot={snapshot} runId={run.runId} rpc={rpc} t={t} />
          </div>;
        })}
      </div>}
      {section === 'source' && <pre className="dwf-pre">{snapshot.scriptText ?? snapshot.script ?? (snapshot.scriptPath ? `${t('saved.path')}: ${snapshot.scriptPath}` : t('source.unavailable'))}</pre>}
    </section>

    {questions.length > 0 && <div className="dwf-block" data-testid="run-questions">
      <h3>{t('questions.title')}</h3>
      <QuestionList
        questions={questions}
        disabled={access.answer === false}
        t={t}
        onAnswer={async (qid, answer) => {
          await rpc('answer', { runId: run.runId, qid, answer });
          await onChanged?.();
        }}
      />
    </div>}

    {holes.length > 0 && <div className="dwf-block" data-testid="run-holes">
      <h3>{t('holes.title')}</h3>
      <HoleList
        holes={holes}
        disabled={access.fill === false}
        t={t}
        onFill={async (holeId, body) => {
          const result = await rpc('fill', { runId: run.runId, holeId, script: body });
          if (result && typeof result === 'object' && result.ok === false) {
            const diagnostics = Array.isArray(result.diagnostics)
              ? result.diagnostics.map((item: any) => `L${item.line}:C${item.column} ${item.message}`).join('\n')
              : '';
            throw new Error([result.response, diagnostics].filter(Boolean).join('\n') || t('errors.action'));
          }
          await onChanged?.();
        }}
      />
    </div>}
  </div>;
}
