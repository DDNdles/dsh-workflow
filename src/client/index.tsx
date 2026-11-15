import React, { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, Check, ChevronRight, CircleHelp, Code2, ExternalLink, FileText, GitBranch, Play, Plus, RefreshCw, Save, Send, Square, Trash2, Workflow, X } from 'lucide-react';
import { buildWorkflowTimeline } from '../../vendor/zcode/presentation/ui/components/workflow-timeline/timeline-model.js';
import en from '../../locale/en.json' with { type: 'json' };
import zh from '../../locale/zh.json' with { type: 'json' };
import { flattenDictionary } from './locale.js';

const NS = 'dsh-workflow';
const PANEL_ID = 'dsh-workflow';
const TAB_ID = 'dsh-workflow-run';
const TAB_KIND = 'dshWorkflowRun';

// Package-level dsh.client.inject loads modules; Cordis inject grants service access.
export const inject = ['connection', 'locale', 'slots', 'sidebarRight', 'sidebarRightTabs', 'uiWorkspace'];

const css = `
.dwf{height:100%;min-height:0;display:flex;flex-direction:column;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font-family:inherit;font-size:13px;line-height:1.45;overflow:hidden}
.dwf button,.dwf input,.dwf select,.dwf textarea{font:inherit;color:inherit}.dwf button{cursor:pointer}.dwf button:disabled{cursor:default;opacity:.48}
.dwf-head{display:flex;align-items:center;gap:12px;padding:18px 22px 14px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}.dwf-brand{display:flex;align-items:center;gap:10px;min-width:0}.dwf-brand-icon{width:32px;height:32px;display:grid;place-items:center;color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);border-radius:7px;flex:none}.dwf-brand h1{font-size:17px;line-height:22px;margin:0;font-weight:650}.dwf-subtitle{font-size:12px;color:var(--dsw-alias-label-secondary)}.dwf-spacer{flex:1}.dwf-session{max-width:260px;min-width:120px}.dwf-input,.dwf-select,.dwf-textarea{box-sizing:border-box;width:100%;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);padding:7px 9px;outline:none}.dwf-input:focus,.dwf-select:focus,.dwf-textarea:focus{border-color:var(--dsw-alias-brand-primary)}.dwf-select{max-width:100%}.dwf-tabs{display:flex;gap:4px;padding:10px 22px 0;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}.dwf-tab{background:transparent;border:0;border-bottom:2px solid transparent;padding:8px 10px;color:var(--dsw-alias-label-secondary)}.dwf-tab[aria-selected=true]{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-brand-primary)}
.dwf-body{display:grid;grid-template-columns:minmax(190px,26%) minmax(0,1fr);min-height:0;flex:1}.dwf-list{border-right:1px solid var(--dsw-alias-border-l1);overflow:auto;padding:12px}.dwf-detail{overflow:auto;min-width:0;padding:18px 22px 32px}.dwf-section-title{font-size:11px;color:var(--dsw-alias-label-secondary);text-transform:uppercase;padding:6px 8px;font-weight:650}.dwf-row{width:100%;display:flex;align-items:flex-start;gap:9px;text-align:left;padding:9px 9px;border:1px solid transparent;border-radius:6px;background:transparent}.dwf-row:hover{background:var(--dsw-alias-bg-layer-1)}.dwf-row[aria-current=true]{background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l1)}.dwf-row-main{min-width:0;flex:1}.dwf-row-title{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:550}.dwf-row-meta{display:block;color:var(--dsw-alias-label-secondary);font-size:11px;margin-top:2px;overflow-wrap:anywhere}.dwf-status{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:11px}.dwf-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-idle-primary)}.dwf-status[data-state=running] .dwf-dot{background:var(--dsw-alias-brand-primary)}.dwf-status[data-state=completed] .dwf-dot,.dwf-status[data-state=accepted] .dwf-dot{background:var(--dsw-alias-state-success-primary)}.dwf-status[data-state=failed] .dwf-dot,.dwf-status[data-state=error] .dwf-dot{background:var(--dsw-alias-state-error-primary)}.dwf-status[data-state=waiting] .dwf-dot,.dwf-status[data-state=stopped] .dwf-dot{background:var(--dsw-alias-state-warn-primary)}
.dwf-actions{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.dwf-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:30px;padding:5px 9px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:6px}.dwf-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}.dwf-btn-primary{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);border-color:transparent}.dwf-btn-danger{color:var(--dsw-alias-state-error-primary)}.dwf-btn-quiet{background:transparent}.dwf-icon-btn{width:30px;height:30px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:transparent;display:grid;place-items:center}.dwf-titleline{display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap}.dwf-titleline h2{font-size:16px;margin:0;font-weight:620;overflow-wrap:anywhere}.dwf-kv{display:flex;gap:14px;flex-wrap:wrap;color:var(--dsw-alias-label-secondary);font-size:12px;margin:10px 0 16px}.dwf-block{margin-top:18px}.dwf-block h3{font-size:12px;margin:0 0 8px;font-weight:650}.dwf-empty{height:100%;min-height:180px;display:grid;place-items:center;text-align:center;color:var(--dsw-alias-label-secondary);padding:24px}.dwf-empty strong{display:block;color:var(--dsw-alias-label-primary);font-size:14px;margin-bottom:4px}.dwf-message{padding:9px 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;color:var(--dsw-alias-label-secondary);margin:8px 0}.dwf-message[data-kind=error]{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 40%,var(--dsw-alias-border-l1))}.dwf-card{border:1px solid var(--dsw-alias-border-l1);border-radius:7px;padding:12px;margin:8px 0;background:var(--dsw-alias-bg-layer-1)}.dwf-card h3{margin:0 0 6px}.dwf-card p{margin:4px 0 10px;color:var(--dsw-alias-label-secondary)}.dwf-pre{white-space:pre-wrap;overflow:auto;max-height:360px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:10px;font:11px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}.dwf-textarea{min-height:150px;resize:vertical;font:12px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}.dwf-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px}.dwf-label{display:flex;flex-direction:column;gap:4px;color:var(--dsw-alias-label-secondary);font-size:11px}.dwf-question{border-left:3px solid var(--dsw-alias-state-warn-primary);padding:10px 12px;margin:9px 0;background:var(--dsw-alias-bg-layer-1)}
.dwf-timeline-scroll{overflow:auto;padding:12px 0 4px}.dwf-timeline{position:relative;min-height:176px}.dwf-station{position:absolute;width:160px;min-height:94px;box-sizing:border-box;padding:9px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1);z-index:1}.dwf-station[data-status=running]{border-color:var(--dsw-alias-brand-primary)}.dwf-station[data-status=completed]{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 50%,var(--dsw-alias-border-l1))}.dwf-station-title{display:flex;align-items:center;gap:7px;font-weight:600;min-width:0}.dwf-station-title span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dwf-pills{display:flex;gap:4px;flex-wrap:wrap;margin-top:8px}.dwf-pill{font-size:10px;border:1px solid var(--dsw-alias-border-l1);padding:2px 5px;border-radius:4px;color:var(--dsw-alias-label-secondary)}.dwf-svg{position:absolute;inset:0;overflow:visible;pointer-events:none}.dwf-approval{border-left:3px solid var(--dsw-alias-state-warn-primary)}.dwf-split{display:flex;align-items:center;justify-content:space-between;gap:10px}.dwf-artifact img{max-width:100%;max-height:460px;object-fit:contain}.dwf-wide{width:100%}.dwf-chat-card{margin:8px 12px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-left:3px solid var(--dsw-alias-brand-primary);border-radius:7px;background:var(--dsw-alias-bg-layer-1)}.dwf-chat-card button{border:0;background:transparent;padding:0;text-align:left}.dwf-chat-title{font-weight:600;display:flex;align-items:center;gap:7px}.dwf-chat-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:3px}
@media(max-width:760px){.dwf-head{padding:14px}.dwf-tabs{padding-inline:14px}.dwf-body{grid-template-columns:1fr;grid-template-rows:minmax(120px,30%) minmax(0,1fr)}.dwf-list{border-right:0;border-bottom:1px solid var(--dsw-alias-border-l1)}.dwf-detail{padding:14px}.dwf-session{max-width:150px}}
`;

type Translator = (key: string, params?: Record<string, unknown>) => string;

function rpc(ctx: any, sessionId: string, endpoint: string, payload: Record<string, unknown> = {}, signal?: AbortSignal) {
  return ctx.connection.rpc.call('/api', 'dshWorkflow/call', { args: { endpoint, payload: { sessionId, ...payload } } }, signal).then((response: any) => {
    if (!response?.ok) throw new Error(response?.error?.message ?? 'Workflow request failed');
    return response.value;
  });
}

function useWorkflowList(ctx: any, sessionId: string) {
  const [value, setValue] = useState<any>();
  const [error, setError] = useState('');
  const refresh = async (signal?: AbortSignal) => {
    if (!sessionId) return;
    try {
      const result = await rpc(ctx, sessionId, 'list', {}, signal);
      setValue(result);
      setError('');
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : String(cause));
      throw cause;
    }
  };
  useEffect(() => {
    if (!sessionId) { setValue(undefined); setError(''); return; }
    const controller = new AbortController();
    let cursor = 0;
    const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    void (async () => {
      while (!controller.signal.aborted) {
        try {
          const result = await rpc(ctx, sessionId, 'list', {}, controller.signal);
          setValue(result); setError(''); cursor = result.cursor ?? cursor;
          cursor = await rpc(ctx, sessionId, 'wait', { cursor }, controller.signal);
        } catch (cause) {
          if (controller.signal.aborted) break;
          setError(cause instanceof Error ? cause.message : String(cause));
          await pause(1800);
        }
      }
    })();
    return () => controller.abort();
  }, [ctx, sessionId]);
  return { value, error, refresh };
}

function useRunSnapshot(ctx: any, sessionId: string, runId: string, cursor: number) {
  const [value, setValue] = useState<any>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!sessionId || !runId) { setValue(undefined); return; }
    const controller = new AbortController();
    void rpc(ctx, sessionId, 'get', { runId }, controller.signal).then((result: any) => {
      setValue(result); setError('');
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => controller.abort();
  }, [ctx, sessionId, runId, cursor]);
  return { value, error };
}

function statusLabel(status: string, t: Translator) {
  const key = `status.${status}`;
  const label = t(key);
  return label === key ? status : label;
}

function Status({ value, t }: { value: string; t: Translator }) {
  return <span className="dwf-status" data-state={value}><i className="dwf-dot" />{statusLabel(value, t)}</span>;
}

function WorkflowTimeline({ graph, snapshot, t }: { graph: any; snapshot: any; t: Translator }) {
  const model = useMemo(() => {
    try {
      return buildWorkflowTimeline(graph, {
        ...snapshot,
        pendingQuestions: (snapshot.questions ?? []).filter((q: any) => q.status === 'waiting'),
      });
    } catch { return undefined; }
  }, [graph, snapshot]);
  if (!model?.stations?.length) return <pre className="dwf-pre">{JSON.stringify(graph, null, 2)}</pre>;
  const gap = 192;
  const layout = new Map<number, number>();
  for (const band of model.bands ?? []) band.tracks.forEach((track: any, trackIndex: number) => track.stations.forEach((station: number) => layout.set(station, trackIndex)));
  const positions = model.stations.map((station: any, index: number) => ({
    x: 8 + index * gap,
    y: 42 + ((layout.get(index) ?? 0) * 42),
  }));
  const width = Math.max(176, 16 + model.stations.length * gap);
  const height = Math.max(160, ...positions.map((p: any) => p.y + 118));
  const point = (index: number) => positions[index] ?? { x: 8 + index * gap, y: 42 };
  return <div className="dwf-timeline-scroll"><div className="dwf-timeline" style={{ width, height }}>
    <svg className="dwf-svg" width={width} height={height} aria-hidden="true">
      {(model.rails ?? []).map((rail: any, i: number) => {
        const a = point(rail.from), b = point(rail.to);
        return <line key={`r${i}`} x1={a.x + 80} y1={a.y + 47} x2={b.x + 80} y2={b.y + 47} stroke={rail.ink === 'march' ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)'} strokeWidth={rail.ink === 'march' ? 2.5 : 1.5} />;
      })}
      {(model.arcs ?? []).map((arc: any, i: number) => {
        const a = point(arc.from), b = point(arc.to), top = Math.min(a.y, b.y) - 18 - arc.lane * 13;
        return <path key={`a${i}`} d={`M ${a.x + 80} ${a.y + 5} C ${a.x + 80} ${top}, ${b.x + 80} ${top}, ${b.x + 80} ${b.y + 5}`} fill="none" stroke={arc.ink === 'march' ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)'} strokeWidth={arc.ink === 'march' ? 2 : 1.2} strokeDasharray={arc.ink === 'faint' ? '3 3' : undefined} />;
      })}
    </svg>
    {model.stations.map((station: any, index: number) => <div className="dwf-station" data-status={station.status ?? 'pending'} key={station.id} style={{ left: point(index).x, top: point(index).y }}>
      <div className="dwf-station-title"><Status value={station.status ?? 'pending'} t={t} /><span title={station.naming?.name ?? station.id}>{station.naming?.name ?? t('timeline.workflow')}</span></div>
      <div className="dwf-pills">{(station.pills ?? []).slice(0, 6).map((pill: any) => <span className="dwf-pill" key={pill.key} title={pill.lane?.name ?? pill.lane?.id}>{pill.runtimeName ?? pill.lane?.name ?? pill.lane?.id ?? pill.key}</span>)}{station.pills?.length > 6 && <span className="dwf-pill">+{station.pills.length - 6}</span>}</div>
    </div>)}
  </div></div>;
}

function ApprovalCard({ ctx, sessionId, approval, t, onChanged }: any) {
  const [feedback, setFeedback] = useState('');
  const [sourceOpen, setSourceOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const decide = async (decision: string) => {
    setBusy(true);
    try { await rpc(ctx, sessionId, 'approve', { id: approval.id, decision, ...(feedback ? { feedback } : {}) }); await onChanged(); }
    catch (error) { alert(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  return <section className="dwf-card dwf-approval">
    <div className="dwf-split"><h3><CircleHelp size={15} /> {approval.name || t('approval.title')}</h3><span className="dwf-status" data-state="waiting"><i className="dwf-dot" />{t('approval.pending')}</span></div>
    <p>{t('approval.description')} · {t('run.parallelism')}: {approval.maxConcurrency}</p>
    <WorkflowTimeline graph={approval.graph} snapshot={{}} t={t} />
    <label className="dwf-label">{t('approval.feedback')}<input className="dwf-input" value={feedback} onChange={e => setFeedback(e.target.value)} /></label>
    <div className="dwf-actions" style={{ marginTop: 9 }}>
      <button className="dwf-btn dwf-btn-primary" disabled={busy} onClick={() => void decide('allow')}><Check size={14} />{t('approval.allow')}</button>
      <button className="dwf-btn" disabled={busy} onClick={() => void decide('session')}>{t('approval.allowSession')}</button>
      <button className="dwf-btn dwf-btn-danger" disabled={busy} onClick={() => void decide('deny')}><X size={14} />{t('approval.deny')}</button>
      <button className="dwf-btn dwf-btn-quiet" onClick={() => setSourceOpen(v => !v)}><Code2 size={14} />{sourceOpen ? t('source.hide') : t('source.show')}</button>
    </div>
    {sourceOpen && <pre className="dwf-pre">{approval.script}</pre>}
  </section>;
}

function ArtifactView({ ctx, sessionId, runId, node, t }: any) {
  const [record, setRecord] = useState<any>();
  const [error, setError] = useState('');
  const bytes = useMemo(() => record ? Uint8Array.from(atob(record.base64), (c: string) => c.charCodeAt(0)) : undefined, [record]);
  const url = useMemo(() => bytes ? URL.createObjectURL(new Blob([bytes], { type: record.contentType })) : undefined, [bytes, record?.contentType]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  useEffect(() => {
    const controller = new AbortController();
    void rpc(ctx, sessionId, 'artifact', { runId, id: node.result.id, version: node.result.version }, controller.signal).then(setRecord).catch((cause: any) => setError(cause.message));
    return () => controller.abort();
  }, [ctx, sessionId, runId, node]);
  if (error) return <div className="dwf-message" data-kind="error">{error}</div>;
  if (!record || !bytes || !url) return <div className="dwf-message">{t('loading')}</div>;
  if (record.contentType?.startsWith('image/')) return <div className="dwf-artifact"><img src={url} alt={record.title ?? node.name ?? t('artifact.title')} /><a href={url} download={record.title ?? `artifact-${record.id}`}>{t('artifact.open')}</a></div>;
  if (record.contentType?.startsWith('text/') || /json|csv/.test(record.contentType ?? '')) {
    const text = new TextDecoder().decode(bytes);
    return <><pre className="dwf-pre">{text.slice(0, 40000)}</pre><a href={url} download={record.title ?? `artifact-${record.id}`}>{t('artifact.download')}</a></>;
  }
  return <a href={url} download={record.title ?? `artifact-${record.id}`}>{t('artifact.download')} · {record.bytes} B</a>;
}

function RunDetail({ ctx, sessionId, run, snapshot, t, onChanged }: any) {
  const [section, setSection] = useState('timeline');
  const [question, setQuestion] = useState('');
  const [holeName, setHoleName] = useState('');
  const [holeBody, setHoleBody] = useState('');
  const [actorId, setActorId] = useState('');
  const [transcript, setTranscript] = useState<any>();
  const [busy, setBusy] = useState(false);
  if (!snapshot) return <div className="dwf-empty"><div><strong>{t('loading')}</strong>{run?.runId}</div></div>;
  const act = async (endpoint: string, payload: Record<string, unknown> = {}) => {
    setBusy(true);
    try { await rpc(ctx, sessionId, endpoint, { runId: run.runId, ...payload }); await onChanged(); }
    catch (error) { alert(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const openTranscript = async (id: string) => {
    setActorId(id); setTranscript(undefined);
    try { setTranscript(await rpc(ctx, sessionId, 'transcript', { runId: run.runId, actorId: id })); }
    catch (error) { alert(error instanceof Error ? error.message : String(error)); }
  };
  const nodes = snapshot.nodes ?? [];
  const artifacts = nodes.filter((node: any) => node.result?.id && Number.isFinite(node.result?.version));
  return <div>
    <div className="dwf-titleline"><h2>{run.name || t('run.title')}</h2><Status value={run.status} t={t} /><div className="dwf-spacer" />
      {run.status === 'running' && <button className="dwf-btn dwf-btn-danger" disabled={busy} onClick={() => void act('stop')}><Square size={13} />{t('run.stop')}</button>}
      {run.status === 'stopped' && <button className="dwf-btn dwf-btn-primary" disabled={busy} onClick={() => void act('resume')}><Play size={13} />{t('run.resume')}</button>}
      <button className="dwf-icon-btn" title={t('refresh')} onClick={() => void onChanged()}><RefreshCw size={14} /></button>
    </div>
    <div className="dwf-kv"><span>{run.runId}</span><span>{t('run.tokens')}: {run.spentTokens ?? 0}</span><span>{t('run.nodes')}: {nodes.length}</span><span>{t('run.created')}: {run.createdAt ? new Date(run.createdAt).toLocaleString() : '—'}</span></div>
    <div className="dwf-actions">{['timeline','actors','steps','events','source'].map(key => <button key={key} className="dwf-btn" aria-pressed={section === key} onClick={() => setSection(key)}>{t(`view.${key}`)}</button>)}</div>
    {section === 'timeline' && <div className="dwf-block"><WorkflowTimeline graph={snapshot.meta?.graph} snapshot={snapshot} t={t} /></div>}
    {section === 'actors' && <div className="dwf-block"><h3>{t('actors.title')}</h3>{(snapshot.actors ?? []).length ? (snapshot.actors ?? []).map((actor: any) => <div className="dwf-row" key={actor.sessionId ?? `${actor.siteId}@${actor.ordinal}`}>
      <GitBranch size={15} /><span className="dwf-row-main"><span className="dwf-row-title">{actor.name || actor.persona?.name || actor.sessionId}</span><span className="dwf-row-meta">{actor.siteId}@{actor.ordinal} · {actor.sessionId}</span></span>
      <button className="dwf-btn" onClick={() => void openTranscript(actor.sessionId)}>{t('actors.transcript')}</button>
      {actor.sessionId && <button className="dwf-icon-btn" title={t('actors.open')} onClick={() => ctx.uiWorkspace.openSession(actor.sessionId)}><ExternalLink size={14} /></button>}
    </div>) : <div className="dwf-message">{t('actors.empty')}</div>}{transcript && actorId && <><h3>{t('actors.transcript')}</h3><pre className="dwf-pre">{JSON.stringify(transcript.events, null, 2)}</pre></>}</div>}
    {section === 'steps' && <div className="dwf-block"><h3>{t('steps.title')}</h3>{nodes.length ? nodes.map((node: any, i: number) => <details className="dwf-card" key={`${node.kind}-${node.siteId}-${node.ordinal ?? i}`}><summary className="dwf-split"><span>{node.name ?? node.kind ?? node.siteId}</span><Status value={node.status ?? 'pending'} t={t} /></summary><div className="dwf-kv"><span>{node.siteId} #{node.ordinal}</span><span>{node.phaseName ?? ''}</span><span>{node.stats?.tokens ?? 0} {t('run.tokens')}</span></div>{node.failure && <pre className="dwf-pre">{JSON.stringify(node.failure, null, 2)}</pre>}{node.result && <pre className="dwf-pre">{JSON.stringify(node.result, null, 2)}</pre>}</details>) : <div className="dwf-message">{t('steps.empty')}</div>}</div>}
    {section === 'events' && <div className="dwf-block"><h3>{t('events.title')}</h3>{(snapshot.events ?? []).slice(-300).reverse().map((event: any, i: number) => <details className="dwf-card" key={`${event.seq ?? i}-${event.type}`}><summary className="dwf-split"><span>{event.type}</span><time>{event.time ? new Date(event.time).toLocaleTimeString() : ''}</time></summary><pre className="dwf-pre">{JSON.stringify(event, null, 2)}</pre></details>)}</div>}
    {section === 'source' && <div className="dwf-block"><h3>{t('source.title')}</h3><pre className="dwf-pre">{snapshot.scriptText ?? t('source.unavailable')}</pre></div>}
    <div className="dwf-block"><h3>{t('questions.title')}</h3>{(snapshot.questions ?? []).filter((item: any) => item.status === 'waiting').map((item: any) => <div className="dwf-question" key={item.id}><strong>{item.question}</strong><div className="dwf-actions" style={{ marginTop: 8 }}><input className="dwf-input" aria-label={t('questions.answer')} value={question} onChange={e => setQuestion(e.target.value)} /><button className="dwf-btn dwf-btn-primary" onClick={() => { void act('answer', { id: item.id, answer: question }).then(() => setQuestion('')); }}><Send size={13} />{t('questions.send')}</button></div></div>)}</div>
    {(snapshot.holes ?? []).length > 0 && <div className="dwf-block"><h3>{t('holes.title')}</h3><div className="dwf-grid"><label className="dwf-label">{t('holes.name')}<select className="dwf-select" value={holeName || snapshot.holes[0].name} onChange={e => setHoleName(e.target.value)}>{snapshot.holes.map((hole: any) => <option key={hole.name ?? hole.siteId} value={hole.name ?? hole.siteId}>{hole.name ?? hole.siteId} · {hole.type}</option>)}</select></label></div><textarea className="dwf-textarea" value={holeBody} onChange={e => setHoleBody(e.target.value)} aria-label={t('holes.body')} /><button className="dwf-btn dwf-btn-primary" disabled={!holeBody.trim()} onClick={() => void act('fill', { name: holeName || snapshot.holes[0].name || snapshot.holes[0].siteId, body: holeBody }).then(() => setHoleBody(''))}>{t('holes.fill')}</button></div>}
    {artifacts.length > 0 && <div className="dwf-block"><h3><FileText size={14} /> {t('artifact.title')}</h3>{artifacts.map((node: any) => <details className="dwf-card" key={`${node.result.id}:${node.result.version}`}><summary>{node.result.title ?? node.name ?? node.result.id} · v{node.result.version}</summary><ArtifactView ctx={ctx} sessionId={sessionId} runId={run.runId} node={node} t={t} /></details>)}</div>}
  </div>;
}

function WorkflowCenter(props: any) {
  const { ctx, t } = props;
  const sessions = props.useSessions((state: any) => state);
  const sessionRows = Object.values(sessions?.byId ?? {}) as any[];
  const current = sessionRows.find(row => (row.retainedBy?.mainView ?? 0) > 0)?.id ?? '';
  const [manualSession, setManualSession] = useState('');
  const sessionId = sessionRows.some(row => row.id === manualSession) ? manualSession : current;
  const [tab, setTab] = useState('runs');
  const [selectedRunId, setSelectedRunId] = useState('');
  const { value: data, error, refresh } = useWorkflowList(ctx, sessionId);
  const selectedRun = (data?.runs ?? []).find((run: any) => run.runId === selectedRunId) ?? data?.runs?.[0];
  useEffect(() => { if (selectedRun && selectedRun.runId !== selectedRunId) setSelectedRunId(selectedRun.runId); }, [selectedRun?.runId]);
  const snapshot = useRunSnapshot(ctx, sessionId, selectedRun?.runId ?? '', data?.cursor ?? 0);
  return <div className="dwf">
    <header className="dwf-head"><div className="dwf-brand"><span className="dwf-brand-icon"><Workflow size={18} /></span><div><h1>{t('title')}</h1><div className="dwf-subtitle">{t('subtitle')}</div></div></div><div className="dwf-spacer" />
      <label className="dwf-session"><span className="dwf-label">{t('session.select')}</span><select className="dwf-select" value={sessionId} onChange={e => { setManualSession(e.target.value); setSelectedRunId(''); }}><option value="">{t('session.none')}</option>{sessionRows.map(row => <option key={row.id} value={row.id}>{row.title || row.id.slice(0, 12)}</option>)}</select></label>
      <button className="dwf-icon-btn" title={t('refresh')} onClick={() => void refresh()} disabled={!sessionId}><RefreshCw size={15} /></button>
    </header>
    <nav className="dwf-tabs" aria-label={t('views')}><button className="dwf-tab" aria-selected={tab === 'runs'} onClick={() => setTab('runs')}>{t('view.runs')} {(data?.runs?.length ?? 0) > 0 && <small>{data.runs.length}</small>}</button><button className="dwf-tab" aria-selected={tab === 'saved'} onClick={() => setTab('saved')}>{t('view.saved')}</button></nav>
    {!sessionId ? <div className="dwf-empty"><div><strong>{t('session.noneTitle')}</strong>{t('session.noneBody')}<div className="dwf-actions" style={{ justifyContent: 'center', marginTop: 12 }}><select className="dwf-select" value={manualSession} onChange={e => setManualSession(e.target.value)}><option value="">{t('session.select')}</option>{sessionRows.map(row => <option key={row.id} value={row.id}>{row.title || row.id}</option>)}</select></div></div></div> : tab === 'runs' ? <div className="dwf-body">
      <aside className="dwf-list"><div className="dwf-section-title">{t('view.runs')}</div>
        {error && <div className="dwf-message" data-kind="error">{error}</div>}
        {(data?.approvals ?? []).map((approval: any) => <div key={approval.id} className="dwf-row" aria-current={false}><AlertTriangle size={15} color="var(--dsw-alias-state-warn-primary)" /><span className="dwf-row-main"><span className="dwf-row-title">{approval.name || t('approval.title')}</span><span className="dwf-row-meta">{t('approval.pending')}</span></span></div>)}
        {(data?.runs ?? []).length ? data.runs.map((run: any) => <button className="dwf-row" aria-current={selectedRun?.runId === run.runId} key={run.runId} onClick={() => setSelectedRunId(run.runId)}><Activity size={15} /><span className="dwf-row-main"><span className="dwf-row-title">{run.name || run.runId}</span><span className="dwf-row-meta"><Status value={run.status} t={t} /> · {run.runId}</span></span><ChevronRight size={14} /></button>) : !data ? <div className="dwf-message">{t('loading')}</div> : <div className="dwf-empty"><div><strong>{t('runs.empty')}</strong>{t('runs.emptyHint')}</div></div>}
      </aside>
      <section className="dwf-detail">
        {(data?.approvals ?? []).map((approval: any) => <ApprovalCard key={approval.id} ctx={ctx} sessionId={sessionId} approval={approval} t={t} onChanged={refresh} />)}
        {selectedRun ? <RunDetail ctx={ctx} sessionId={sessionId} run={selectedRun} snapshot={snapshot.value} t={t} onChanged={refresh} /> : <div className="dwf-empty"><div><strong>{t('runs.select')}</strong>{t('runs.selectHint')}</div></div>}
        {snapshot.error && <div className="dwf-message" data-kind="error">{snapshot.error}</div>}
      </section>
    </div> : <SavedPanel ctx={ctx} sessionId={sessionId} t={t} onRun={async () => { setTab('runs'); await refresh(); }} />}
  </div>;
}

function SavedPanel({ ctx, sessionId, t, onRun }: any) {
  const [items, setItems] = useState<any[]>([]);
  const [selected, setSelected] = useState<any>();
  const [definition, setDefinition] = useState<any>();
  const [argsText, setArgsText] = useState('{}');
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(''); const [description, setDescription] = useState(''); const [whenToUse, setWhenToUse] = useState(''); const [script, setScript] = useState(''); const [scope, setScope] = useState('project');
  const [argsSpecText, setArgsSpecText] = useState('{}');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const load = async () => { const rows = await rpc(ctx, sessionId, 'saved'); setItems(rows); if (selected && !rows.some((row: any) => row.name === selected.name && row.scope === selected.scope)) setSelected(undefined); };
  useEffect(() => { void load().catch(e => setError(e.message)); }, [ctx, sessionId]);
  useEffect(() => {
    if (!selected) { setDefinition(undefined); return; }
    const controller = new AbortController();
    void rpc(ctx, sessionId, 'savedGet', { name: selected.name, scope: selected.scope }, controller.signal).then((value: any) => { setDefinition(value); setArgsSpecText(JSON.stringify(value.meta?.args ?? {}, null, 2)); setArgsText(JSON.stringify(Object.fromEntries(Object.entries(value.meta?.args ?? {}).flatMap(([key, spec]: any) => spec.default === undefined ? [] : [[key, spec.default]])), null, 2)); }).catch((e: any) => setError(e.message));
    return () => controller.abort();
  }, [ctx, sessionId, selected?.name, selected?.scope]);
  const run = async () => {
    setBusy(true); setError('');
    try { await rpc(ctx, sessionId, 'runSaved', { name: selected.name, scope: selected.scope, args: JSON.parse(argsText) }); await onRun(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setError('');
    try {
      const args = JSON.parse(argsSpecText);
      await rpc(ctx, sessionId, 'save', { name, scope, meta: { description, ...(whenToUse ? { whenToUse } : {}), ...(Object.keys(args).length ? { args } : {}) }, script, overwrite: editing });
      setCreateOpen(false); setEditing(false); setName(''); setDescription(''); setWhenToUse(''); setScript(''); setArgsSpecText('{}'); setSelected({ name, scope }); await load();
    }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!selected || !window.confirm(t('saved.deleteConfirm'))) return;
    setBusy(true); try { await rpc(ctx, sessionId, 'delete', { name: selected.name, scope: selected.scope }); setSelected(undefined); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return <div className="dwf-body"><aside className="dwf-list"><div className="dwf-split"><div className="dwf-section-title">{t('saved.title')}</div><button className="dwf-icon-btn" title={t('saved.new')} onClick={() => { setName(''); setDescription(''); setWhenToUse(''); setScript(''); setScope('project'); setArgsSpecText('{}'); setEditing(false); setCreateOpen(true); }}><Plus size={15} /></button></div>
    {items.map((row: any) => <button className="dwf-row" aria-current={selected?.name === row.name && selected?.scope === row.scope} key={`${row.scope}:${row.name}`} onClick={() => setSelected(row)}><FileText size={15} /><span className="dwf-row-main"><span className="dwf-row-title">{row.name}</span><span className="dwf-row-meta">{row.scope}{row.hidden ? ` · ${t('saved.shadowed')}` : ''}</span></span></button>)}
    {items.length === 0 && <div className="dwf-message">{t('saved.empty')}</div>}
  </aside><section className="dwf-detail">
    {error && <div className="dwf-message" data-kind="error">{error}</div>}
    {createOpen ? <div><div className="dwf-titleline"><h2>{editing ? t('saved.edit') : t('saved.new')}</h2><div className="dwf-spacer" /><button className="dwf-icon-btn" onClick={() => { setCreateOpen(false); setEditing(false); }}><X size={15} /></button></div><div className="dwf-grid" style={{ marginTop: 12 }}><label className="dwf-label">{t('saved.name')}<input className="dwf-input" value={name} onChange={e => setName(e.target.value)} disabled={editing} /></label><label className="dwf-label">{t('saved.scope')}<select className="dwf-select" value={scope} onChange={e => setScope(e.target.value)} disabled={editing}><option value="project">project</option><option value="global">global</option></select></label><label className="dwf-label">{t('saved.description')}<input className="dwf-input" value={description} onChange={e => setDescription(e.target.value)} /></label></div><label className="dwf-label" style={{ marginTop: 10 }}>{t('saved.whenToUse')}<input className="dwf-input" value={whenToUse} onChange={e => setWhenToUse(e.target.value)} /></label><label className="dwf-label" style={{ marginTop: 10 }}>{t('saved.argSpec')}<textarea className="dwf-textarea" style={{ minHeight: 90 }} value={argsSpecText} onChange={e => setArgsSpecText(e.target.value)} aria-label={t('saved.argSpec')} /></label><textarea className="dwf-textarea" style={{ marginTop: 10, minHeight: 280 }} value={script} onChange={e => setScript(e.target.value)} aria-label={t('saved.script')} placeholder={'const analyst = agent("analyst");\nreturn await analyst.ask<{ summary: string }>("Analyze the task.");'} /><div className="dwf-actions" style={{ marginTop: 9 }}><button className="dwf-btn dwf-btn-primary" disabled={busy || !name || !description || !script} onClick={() => void save()}><Save size={14} />{editing ? t('saved.update') : t('saved.save')}</button></div></div>
    : definition ? <div><div className="dwf-titleline"><h2>{definition.name}</h2><span className="dwf-status"><i className="dwf-dot" />{definition.scope}</span><div className="dwf-spacer" /><button className="dwf-btn" disabled={busy} onClick={() => { setName(definition.name); setScope(definition.scope); setDescription(definition.meta?.description ?? ''); setWhenToUse(definition.meta?.whenToUse ?? ''); setScript(definition.script); setArgsSpecText(JSON.stringify(definition.meta?.args ?? {}, null, 2)); setEditing(true); setCreateOpen(true); }}><Code2 size={14} />{t('saved.edit')}</button><button className="dwf-btn dwf-btn-primary" disabled={busy} onClick={() => void run()}><Play size={14} />{t('saved.run')}</button><button className="dwf-btn dwf-btn-danger" disabled={busy} onClick={() => void remove()}><Trash2 size={14} />{t('saved.delete')}</button></div><p>{definition.meta?.description}</p>{definition.meta?.whenToUse && <div className="dwf-message">{definition.meta.whenToUse}</div>}<div className="dwf-block"><h3>{t('saved.arguments')}</h3><textarea className="dwf-textarea" value={argsText} onChange={e => setArgsText(e.target.value)} aria-label={t('saved.arguments')} placeholder="{}" /></div><div className="dwf-block"><h3>{t('source.title')}</h3><pre className="dwf-pre">{definition.script}</pre></div></div>
    : <div className="dwf-empty"><div><strong>{t('saved.select')}</strong>{t('saved.selectHint')}</div></div>}
  </section></div>;
}

function WorkflowRunTab(props: any) {
  const { tab } = props.useTabInfo();
  const params = tab.navigation?.params ?? {};
  const sessionId = params.sessionId ?? props.sessionId ?? '';
  const runId = params.runId ?? '';
  const { value: list, refresh } = useWorkflowList(props.ctx, sessionId);
  const run = list?.runs?.find((item: any) => item.runId === runId);
  const snapshot = useRunSnapshot(props.ctx, sessionId, runId, list?.cursor ?? 0);
  return <div className="dwf" style={{ padding: 14, boxSizing: 'border-box' }}>
    {(list?.approvals ?? []).map((approval: any) => <ApprovalCard key={approval.id} ctx={props.ctx} sessionId={sessionId} approval={approval} t={props.t} onChanged={refresh} />)}
    {run ? <RunDetail ctx={props.ctx} sessionId={sessionId} run={run} snapshot={snapshot.value} t={props.t} onChanged={refresh} /> : <div className="dwf-empty"><div><strong>{props.t('runs.select')}</strong>{props.t('source.unavailable')}</div></div>}
  </div>;
}

function WorkflowTabTitle(props: any) {
  const { tab } = props.useTabInfo();
  const params = tab.navigation?.params ?? {};
  return <span><Workflow size={15} style={{ verticalAlign: 'middle', marginRight: 5 }} />{params.runId ? `${props.t('run.title')} · ${String(params.runId).slice(-8)}` : props.t('run.title')}</span>;
}

function WorkflowTurnCard({ ctx, sessionId, t }: any) {
  const { value } = useWorkflowList(ctx, sessionId);
  const runs = (value?.runs ?? []).filter((run: any) => run.status === 'running' || run.status === 'waiting' || run.status === 'stopped').slice(0, 3);
  if (!runs.length) return null;
  return <div className="dwf-chat-card" aria-label={t('run.title')}><div className="dwf-chat-title"><Workflow size={14} />{t('chat.active')}</div>{runs.map((run: any) => <button key={run.runId} onClick={() => ctx.sidebarRight.openTab(TAB_KIND, { params: { sessionId, runId: run.runId } })}><span className="dwf-chat-meta">{run.name || run.runId} · {statusLabel(run.status, t)} · {run.spentTokens ?? 0} {t('run.tokens')}</span></button>)}</div>;
}

export function apply(ctx: any) {
  ctx.effect(() => ctx.locale.register(NS, { en: flattenDictionary(en), zh: flattenDictionary(zh) }));
  const t = ctx.locale.bind(NS);
  ctx.effect(() => {
    const style = document.createElement('style');
    style.dataset.plugin = PANEL_ID;
    style.textContent = css;
    document.head.append(style);
    return () => style.remove();
  });
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS, inject: () => ({ ctx, t }),
  }, WorkflowCenter)));
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 25, locale: NS, label: () => t('panel'),
  }, ({ size, active }: any) => <span title={t('panel')} style={{ width: size, height: size, display: 'grid', placeItems: 'center', color: active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)' }}><Workflow size={size * 0.72} /></span>)));
  ctx.effect(() => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: 'dsh-workflow-active-runs', order: 30, locale: NS,
    inject: (sessionId: string) => ({ ctx, sessionId, t }),
  }, WorkflowTurnCard)));
  ctx.effect(() => ctx.sidebarRightTabs.register({ id: TAB_ID, kind: TAB_KIND, priority: 'extension', title: () => t('run.title') }));
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NS, inject: () => ({ ctx, t }),
  }, WorkflowRunTab)));
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: TAB_ID, locale: NS, inject: () => ({ t }),
  }, WorkflowTabTitle)));
}
