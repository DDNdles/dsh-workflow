import React, { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, CircleHelp, Minus, Plus, SlidersHorizontal, X } from 'lucide-react';
import { buildWorkflowTimeline } from '../../vendor/zcode/presentation/ui/components/workflow-timeline/timeline-model.js';
import { WorkflowModelSelect, loadModelCatalog, type ModelProviderGroup } from './model-select.js';
import { rpc as callRpc } from './rpc.js';
import { WorkflowTimeline } from './timeline.js';

type Translator = (key: string, params?: Record<string, unknown>) => string;
type Rpc = (endpoint: string, payload?: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;

export interface ApprovalCardProps {
  approval: any;
  ctx?: any;
  t: Translator;
  rpc: Rpc;
  onChanged?: () => void | Promise<void>;
  onError?: (message: string) => void;
  disabled?: boolean;
  defaultPermission?: string;
  /**
   * `detail` = 嵌在 dsh 原生审批卡（或原生预览）里的富详情：只暂存模型/并发调整，
   * 允许/拒绝仍由 dsh 的卡裁决。默认 `decision` 是完整审批卡。
   */
  variant?: 'decision' | 'detail';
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
  permission?: string;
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
  const initialPermission = typeof approval?.subagentPermission === 'string' ? approval.subagentPermission : 'inherit';
  const adjustment: Record<string, unknown> = {};
  if (canAdjustConcurrency && draft.concurrency !== initialConcurrency) adjustment.max_concurrency = draft.concurrency;
  if (canAdjustModel && draft.model.trim() && draft.model.trim() !== initialModel) adjustment.subagent_model = draft.model.trim();
  if (canAdjustModel && draft.permission && draft.permission !== initialPermission) adjustment.subagent_permission = draft.permission;
  return Object.keys(adjustment).length > 0 ? adjustment : undefined;
}

/**
 * Approval card: phases/holes/model/concurrency context, the timeline (zero-station
 * scripts show the script instead), and the four decisions. Errors stay inline —
 * the host message is the detail, never a browser alert.
 */
export function ApprovalCard({ approval, ctx, t, rpc, onChanged, onError, disabled = false, defaultPermission, variant }: ApprovalCardProps) {
  const detail = variant === 'detail' || approval?.native === true;
  const holes: any[] = approval.holes ?? [];
  const graph = approval.graph;
  const adjustable = approval.adjustable_settings ?? {};
  const canAdjustModel = adjustable.subagent_model === true;
  const canAdjustConcurrency = Number.isFinite(adjustable.concurrency_ceiling);
  const defaultConcurrency = Number(approval.defaultConcurrency ?? approval.maxConcurrency ?? 1) || 1;
  const initialConcurrency = Number(approval.maxConcurrency ?? defaultConcurrency) || 1;
  const initialModel = typeof approval.subagentModel === 'string' ? approval.subagentModel : '';
  const baselinePermission = typeof approval.subagentPermission === 'string'
    ? approval.subagentPermission
    : (typeof defaultPermission === 'string' && defaultPermission ? defaultPermission : 'inherit');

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
  const [adjusted, setAdjusted] = useState(false);
  const [concurrency, setConcurrency] = useState(initialConcurrency);
  const [model, setModel] = useState(initialModel);
  const [permission, setPermission] = useState(baselinePermission);
  const [modelGroups, setModelGroups] = useState<ModelProviderGroup[]>([]);

  useEffect(() => { setSourceOpen(!hasStations); }, [hasStations, approval.id]);
  useEffect(() => {
    setConcurrency(Number(approval.maxConcurrency ?? approval.defaultConcurrency ?? 1) || 1);
    setModel(typeof approval.subagentModel === 'string' ? approval.subagentModel : '');
    setPermission(baselinePermission);
    setFeedback('');
    setRefining(false);
    setError('');
    setAdjusted(false);
  }, [approval.id, baselinePermission]);
  useEffect(() => {
    if (!canAdjustModel) return;
    const controller = new AbortController();
    void loadModelCatalog((signal) => rpc('models', {}, signal), ctx, controller.signal)
      .then((groups) => {
        if (!controller.signal.aborted) setModelGroups(groups);
      })
      .catch(() => { /* optional model catalog */ });
    return () => controller.abort();
  }, [canAdjustModel, ctx, rpc]);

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
    setAdjusted(false);
    try {
      const adjustment = approvalAdjustment(approval, {
        concurrency,
        model,
        ...(permission !== baselinePermission ? { permission } : {}),
      });
      await rpc('approve', {
        id: approval.id,
        decision,
        ...(withFeedback ? { feedback: withFeedback } : {}),
        ...(adjustment ? { adjustment } : {}),
      });
      if (decision === 'adjust') setAdjusted(true);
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
  const pendingAdjustment = approvalAdjustment(approval, {
    concurrency,
    model,
    ...(permission !== baselinePermission ? { permission } : {}),
  });
  const adjustableNow = canAdjustModel || canAdjustConcurrency;
  // The native chat card constrains its body (max-height + scroll); the full measured
  // timeline belongs in the WorkflowCenter. The detail variant shows a compact phase/step
  // summary instead, so the adjustment controls stay reachable without scrolling.
  const phaseNames: string[] = (graph?.phases ?? []).map((phase: any) => phase?.name ?? phase?.id).filter((name: unknown): name is string => typeof name === 'string' && name.length > 0);
  const stepNames: string[] = (graph?.steps ?? []).map((step: any) => step?.label ?? step?.name ?? step?.id).filter((name: unknown): name is string => typeof name === 'string' && name.length > 0);

  return <section className="dwf-card dwf-approval" data-testid="approval-card" data-operation={approval.operation} data-variant={detail ? 'detail' : 'decision'}>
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
        ? <WorkflowModelSelect
            ariaLabel={t('approval.adjust.model')}
            className="dwf-approval-model-input"
            disabled={busy}
            effortLabel={t('run.reasoningEffort')}
            groups={modelGroups}
            inheritLabel={t('approval.defaultModel')}
            onChange={setModel}
            searchClearLabel={t('settings.model.searchClear')}
            searchEmptyLabel={t('settings.model.searchEmpty')}
            searchPlaceholder={t('settings.model.searchPlaceholder')}
            value={model}
          />
        : <code>{approval.subagentModel || t('approval.defaultModel')}</code>}
    </div>
    {canAdjustModel && <div className="dwf-approval-model" data-testid="approval-permission-control">
      <SlidersHorizontal size={14} />
      <span>{t('approval.adjust.permission')}:</span>
      <select
        className="dwf-select dwf-approval-model-input"
        aria-label={t('approval.adjust.permission')}
        value={permission}
        disabled={busy}
        onChange={event => setPermission(event.target.value)}
      >
        <option value="inherit">{t('settings.permission.inherit.label')}</option>
        <option value="read-only">{t('settings.permission.read-only.label')}</option>
        <option value="workspace-write">{t('settings.permission.workspace-write.label')}</option>
        <option value="danger-full-access">{t('settings.permission.danger-full-access.label')}</option>
      </select>
    </div>}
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

    {detail
      ? (phaseNames.length > 0 || stepNames.length > 0
        ? <div className="dwf-approval-graph" data-testid="approval-graph">
          {phaseNames.length > 0 && <div className="dwf-approval-phases">
            {phaseNames.map((name, index) => <span className="dwf-pill" key={`${name}:${index}`}>{name}</span>)}
          </div>}
          {stepNames.length > 0 && <div className="dwf-approval-steps">
            {stepNames.slice(0, 8).map((name, index) => <span className="dwf-pill" key={`${name}:${index}`}>{name}</span>)}
            {stepNames.length > 8 && <span className="dwf-pill">+{stepNames.length - 8}</span>}
          </div>}
        </div>
        : <div className="dwf-message" data-testid="approval-no-stations">{t('approval.noStations')}</div>)
      : hasStations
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

    {error && <div className="dwf-message" data-kind="error" data-testid="approval-error" role="alert">{error}</div>}

    {detail
      ? <div className="dwf-actions dwf-approval-actions">
        {adjustableNow && <button className="dwf-btn dwf-btn-primary" type="button" disabled={busy || disabled || pendingAdjustment === undefined} onClick={() => void decide('adjust')}><SlidersHorizontal size={14} />{t('approval.adjust.apply')}</button>}
        {adjusted && <span className="dwf-row-meta" data-testid="approval-adjusted" role="status" aria-live="polite">{t('approval.adjust.applied')}</span>}
        <span className="dwf-row-meta">{t('approval.nativeHint')}</span>
      </div>
      : <div className="dwf-actions dwf-approval-actions">
        <button className="dwf-btn dwf-btn-primary" type="button" disabled={busy || disabled} onClick={() => void decide('allow')}><Check size={14} />{t('approval.allow')}</button>
        {approval.allowAlways === 'session' && <button className="dwf-btn" type="button" disabled={busy || disabled} title={t('approval.allowSessionHint')} onClick={() => void decide('session')}>{t('approval.allowSession')}</button>}
        {refining
          ? <button className="dwf-btn" type="button" disabled={busy || disabled || !feedback.trim()} onClick={() => void decide('deny', feedback.trim())}>{t('approval.sendRefine')}</button>
          : <button className="dwf-btn" type="button" disabled={busy || disabled} aria-expanded={refining} onClick={() => setRefining(true)}>{t('approval.refine')}</button>}
        <button className="dwf-btn dwf-btn-danger" type="button" disabled={busy || disabled} onClick={() => void decide('deny')}><X size={14} />{t('approval.deny')}</button>
      </div>}
    {!detail && approval.allowAlways === 'session' && <div className="dwf-row-meta">{t('approval.allowSessionHint')}</div>}
  </section>;
}

/** dsh ui-chat 的 command extractor: the shell command of the correlated Tool call, if any. */
function commandOf(call: any): string | undefined {
  if (call === undefined) return undefined;
  try {
    const args = JSON.parse(call.argsRaw);
    return typeof args.command === 'string' ? args.command : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `conversation.approval.detail` 子槽：dsh 原生审批卡里按 `callId` 展示插件的富载荷。
 *
 * dsh 的 `dsh-client-ui-chat` 在 priority 0 注册了同一子槽的 command 提取器；single 槽只渲染
 * priority 最低的注册，本插件用 -1 遮蔽它。非工作流审批（或预览还没登记时）继续渲染同一份
 * command，行为不变。工作流审批渲染 `ApprovalCard variant="detail"`：脚本/图/留白/模型/并发
 * 都可看可调，但允许/拒绝仍由原生卡的按钮裁决。
 */
export function ApprovalDetail(props: any) {
  const { ctx, t, sessionId, callId, useChat } = props;
  const [state, setState] = useState<{ loading: boolean; error: string; approval?: any }>({ loading: true, error: '' });

  useEffect(() => {
    if (!sessionId || !callId) { setState({ loading: false, error: '' }); return; }
    const controller = new AbortController();
    setState({ loading: true, error: '' });
    void callRpc(ctx, sessionId, 'approvalPreview', { callId }, controller.signal).then((approval: any) => {
      if (!controller.signal.aborted) setState({ loading: false, error: '', ...(approval ? { approval } : {}) });
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setState({ loading: false, error: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => controller.abort();
  }, [ctx, sessionId, callId]);

  // 非工作流审批仍要显示 dsh 原来的 command 详情；selector 与 ui-chat 的实现一致。
  const command = typeof useChat === 'function'
    ? useChat((snapshot: any) => {
      for (const node of snapshot?.nodes?.values?.() ?? []) {
        const root = node?.kind === 'tool-call' ? node.data?.root : undefined;
        if (root !== undefined && root.callId === callId && !('kind' in root) && root.phase === 'start') return commandOf(root);
      }
      return undefined;
    })
    : undefined;

  if (state.error) return <div className="dwf-message" data-kind="error" data-testid="approval-detail-error" role="alert">{state.error}</div>;
  if (!state.approval) {
    return command ? <div className="dwf-approval-command" data-testid="approval-command"><pre className="dwf-pre">{command}</pre></div> : null;
  }
  return <ApprovalCard
    approval={state.approval}
    ctx={ctx}
    t={t}
    rpc={(endpoint, payload, signal) => callRpc(ctx, sessionId, endpoint, payload, signal)}
    variant="detail"
  />;
}
