import React, { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, CircleHelp, Minus, Plus, SlidersHorizontal, X } from 'lucide-react';
import { buildWorkflowTimeline } from '../../vendor/zcode/presentation/ui/components/workflow-timeline/timeline-model.js';
import { WorkflowTimeline } from './timeline.js';

type Translator = (key: string, params?: Record<string, unknown>) => string;
type Rpc = (endpoint: string, payload?: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;

export interface ApprovalCardProps {
  approval: any;
  t: Translator;
  rpc: Rpc;
  onChanged?: () => void | Promise<void>;
  onError?: (message: string) => void;
  disabled?: boolean;
}

function operationLabel(operation: unknown, t: Translator): string {
  if (typeof operation !== 'string' || !operation) return '';
  const key = `approval.operation.${operation}`;
  const label = t(key);
  return label === key ? operation : label;
}

function modelBindingLines(bindings: unknown): string[] {
  if (!bindings || typeof bindings !== 'object') return [];
  return Object.entries(bindings as Record<string, any>).map(([name, route]) => {
    if (typeof route === 'string') return `${name} → ${route}`;
    const provider = route?.provider ?? '';
    const model = route?.model ?? '';
    return `${name} → ${[provider, model].filter(Boolean).join('/') || '?'}`;
  });
}

export interface ApprovalDraft {
  concurrency: number;
  model: string;
}

/**
 * The `adjustment` a decision carries. Only fields the host marked adjustable are sent,
 * and only when the draft actually moved — save/fill/eval payloads carry
 * `{subagent_model:false}` (no ceiling), so their windows never emit an adjustment.
 */
export function approvalAdjustment(approval: any, draft: ApprovalDraft): Record<string, unknown> | undefined {
  const adjustable = approval?.adjustable_settings ?? {};
  const canAdjustModel = adjustable.subagent_model === true;
  const canAdjustConcurrency = Number.isFinite(adjustable.concurrency_ceiling);
  const initialConcurrency = Number(approval?.maxConcurrency ?? approval?.defaultConcurrency ?? 1) || 1;
  const initialModel = typeof approval?.subagentModel === 'string' ? approval.subagentModel : '';
  const adjustment: Record<string, unknown> = {};
  if (canAdjustConcurrency && draft.concurrency !== initialConcurrency) adjustment.max_concurrency = draft.concurrency;
  if (canAdjustModel && draft.model.trim() && draft.model.trim() !== initialModel) adjustment.subagent_model = draft.model.trim();
  return Object.keys(adjustment).length > 0 ? adjustment : undefined;
}

/**
 * Approval card: phases/holes/model/concurrency context, the timeline (zero-station
 * scripts show the script instead), and the four decisions. Errors stay inline —
 * the host message is the detail, never a browser alert.
 */
export function ApprovalCard({ approval, t, rpc, onChanged, onError, disabled = false }: ApprovalCardProps) {
  const holes: any[] = approval.holes ?? [];
  const graph = approval.graph;
  const adjustable = approval.adjustable_settings ?? {};
  const canAdjustModel = adjustable.subagent_model === true;
  const canAdjustConcurrency = Number.isFinite(adjustable.concurrency_ceiling);
  const defaultConcurrency = Number(approval.defaultConcurrency ?? approval.maxConcurrency ?? 1) || 1;
  const initialConcurrency = Number(approval.maxConcurrency ?? defaultConcurrency) || 1;
  const initialModel = typeof approval.subagentModel === 'string' ? approval.subagentModel : '';
  // 官方 SaveWorkflow 的 `shadowing` 是枚举，不是对象；未知值一律不渲染（fail closed）。
  const shadowing: 'hides_global' | 'hidden_by_project' | undefined =
    approval.shadowing === 'hides_global' || approval.shadowing === 'hidden_by_project'
      ? approval.shadowing
      : undefined;

  const hasStations = useMemo(() => {
    if (!graph || !Array.isArray(graph.steps) || graph.steps.length === 0) return false;
    try {
      const model = buildWorkflowTimeline(graph, { nodes: [], actors: [], pendingQuestions: [], holes: [] });
      return (model?.stations?.length ?? 0) > 0;
    } catch {
      return false;
    }
  }, [graph]);

  const [sourceOpen, setSourceOpen] = useState(!hasStations);
  const [feedback, setFeedback] = useState('');
  const [refining, setRefining] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [concurrency, setConcurrency] = useState(initialConcurrency);
  const [model, setModel] = useState(initialModel);

  useEffect(() => { setSourceOpen(!hasStations); }, [hasStations, approval.id]);
  useEffect(() => {
    setConcurrency(Number(approval.maxConcurrency ?? approval.defaultConcurrency ?? 1) || 1);
    setModel(typeof approval.subagentModel === 'string' ? approval.subagentModel : '');
    setFeedback('');
    setRefining(false);
    setError('');
  }, [approval.id]);

  const holeLabels = useMemo(() => new Map(holes.map((hole: any) => [hole.siteId, { name: hole.name, type: hole.type }])), [holes]);
  const timelineSnapshot = useMemo(() => ({ nodes: [], actors: [], events: [], pendingQuestions: [], holes }), [holes]);
  const waitingHoles = holes.filter((hole: any) => hole.state === 'waiting');
  const focusHoleId = approval.operation === 'fill'
    ? (waitingHoles.length === 1 ? waitingHoles[0].siteId : holes.length === 1 ? holes[0].siteId : undefined)
    : undefined;
  const bindings = modelBindingLines(approval.modelBindings);

  const fail = (cause: unknown) => {
    const message = cause instanceof Error ? cause.message : String(cause);
    setError(message);
    onError?.(message);
  };

  const decide = async (decision: string, withFeedback?: string) => {
    setBusy(true);
    setError('');
    try {
      const adjustment = approvalAdjustment(approval, { concurrency, model });
      await rpc('approve', {
        id: approval.id,
        decision,
        ...(withFeedback ? { feedback: withFeedback } : {}),
        ...(adjustment ? { adjustment } : {}),
      });
      await onChanged?.();
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  };

  const phases = approval.phases?.length ?? graph?.phases?.length ?? 0;
  const agents = graph?.participants?.length ?? graph?.steps?.length ?? 0;
  const op = operationLabel(approval.operation, t);

  return <section className="dwf-card dwf-approval" data-testid="approval-card" data-operation={approval.operation}>
    <div className="dwf-split">
      <h3><CircleHelp size={15} /> {approval.name || t('approval.title')}{op && <span className="dwf-pill">{op}</span>}</h3>
      <span className="dwf-status" data-state="waiting"><i className="dwf-dot" />{t('approval.pending')}</span>
    </div>
    <p className="dwf-approval-desc">{t('approval.description')}</p>
    <div className="dwf-kv">
      <span>{t('approval.phases', { count: phases })}</span>
      <span>{t('approval.agents', { count: agents })}</span>
      <span>{t('run.parallelism')}: {concurrency}</span>
    </div>

    {holes.length > 0 && <div className="dwf-approval-holes" data-testid="approval-holes">
      {holes.map((hole: any) => <span className="dwf-pill" data-state={hole.state} key={hole.siteId} title={hole.prompt ?? ''}>
        {hole.name ?? hole.siteId} · {t(`holes.state.${hole.state ?? 'open'}`)}
      </span>)}
    </div>}

    <div className="dwf-approval-model">
      <SlidersHorizontal size={14} />
      <span>{t('approval.adjust.model')}:</span>
      {canAdjustModel
        ? <input className="dwf-input dwf-approval-model-input" aria-label={t('approval.adjust.model')} value={model} placeholder={t('approval.defaultModel')} onChange={event => setModel(event.target.value)} disabled={busy} />
        : <code>{approval.subagentModel || t('approval.defaultModel')}</code>}
    </div>
    {bindings.length > 0 && <div className="dwf-approval-bindings">{bindings.map(line => <span className="dwf-pill" key={line}>{line}</span>)}</div>}

    {canAdjustConcurrency
      ? <div className="dwf-approval-concurrency" data-testid="approval-concurrency-control">
        <span>{t('approval.adjust.concurrency')}</span>
        <div className="dwf-stepper">
          <button type="button" className="dwf-icon-btn" aria-label={t('approval.adjust.decrease')} disabled={busy || concurrency <= 1} onClick={() => setConcurrency(value => Math.max(1, value - 1))}><Minus size={13} /></button>
          <span className="dwf-stepper-value" aria-live="polite">{concurrency}</span>
          <button type="button" className="dwf-icon-btn" aria-label={t('approval.adjust.increase')} disabled={busy} onClick={() => setConcurrency(value => Math.max(1, value + 1))}><Plus size={13} /></button>
        </div>
        <span className="dwf-row-meta">{t('approval.defaultConcurrency')}: {defaultConcurrency}</span>
      </div>
      : <div className="dwf-approval-concurrency" data-testid="approval-concurrency-readonly">
        <span>{t('approval.adjust.concurrency')}: <code>{initialConcurrency}</code></span>
      </div>}

    {approval.path && <div className="dwf-approval-save" data-testid="approval-save-target">
      <div className="dwf-approval-save-path">
        <span>{t('approval.save.path')}</span>
        <code>{approval.path}</code>
      </div>
      {approval.overwrite === true && <div className="dwf-message" data-kind="warning" data-testid="approval-save-overwrite">{t('approval.save.overwrite')}</div>}
      {shadowing && <div className="dwf-message" data-kind="warning" data-testid="approval-save-shadowing" data-shadowing={shadowing}>{t(shadowing === 'hides_global' ? 'approval.save.hidesGlobal' : 'approval.save.hiddenByProject')}</div>}
    </div>}

    {hasStations
      ? <WorkflowTimeline graph={graph} snapshot={timelineSnapshot} t={t} holeLabels={holeLabels} focusHoleId={focusHoleId} />
      : <div className="dwf-message" data-testid="approval-no-stations">{t('approval.noStations')}</div>}

    <button type="button" className="dwf-btn dwf-btn-quiet dwf-source-toggle" aria-expanded={sourceOpen} onClick={() => setSourceOpen(value => !value)}>
      {sourceOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{sourceOpen ? t('source.hide') : t('source.show')}
    </button>
    {sourceOpen && <pre className="dwf-pre" data-testid="approval-source">{approval.script}</pre>}

    {refining && <label className="dwf-label dwf-approval-refine">
      {t('approval.refinePrompt')}
      <textarea className="dwf-textarea" value={feedback} onChange={event => setFeedback(event.target.value)} placeholder={t('approval.refinePlaceholder')} aria-label={t('approval.refinePrompt')} />
    </label>}

    {error && <div className="dwf-message" data-kind="error" data-testid="approval-error">{error}</div>}

    <div className="dwf-actions dwf-approval-actions">
      <button className="dwf-btn dwf-btn-primary" type="button" disabled={busy || disabled} onClick={() => void decide('allow')}><Check size={14} />{t('approval.allow')}</button>
      {approval.allowAlways === 'session' && <button className="dwf-btn" type="button" disabled={busy || disabled} title={t('approval.allowSessionHint')} onClick={() => void decide('session')}>{t('approval.allowSession')}</button>}
      {refining
        ? <button className="dwf-btn" type="button" disabled={busy || disabled || !feedback.trim()} onClick={() => void decide('deny', feedback.trim())}>{t('approval.sendRefine')}</button>
        : <button className="dwf-btn" type="button" disabled={busy || disabled} aria-expanded={refining} onClick={() => setRefining(true)}>{t('approval.refine')}</button>}
      <button className="dwf-btn dwf-btn-danger" type="button" disabled={busy || disabled} onClick={() => void decide('deny')}><X size={14} />{t('approval.deny')}</button>
    </div>
    {approval.allowAlways === 'session' && <div className="dwf-row-meta">{t('approval.allowSessionHint')}</div>}
  </section>;
}
