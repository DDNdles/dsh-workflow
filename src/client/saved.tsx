import React, { useEffect, useState } from 'react';
import { Code2, FileText, Play, Plus, Save, Trash2, X } from 'lucide-react';
import {
  argFieldErrorKey,
  argRowErrorKey,
  argsDeclarationToRows,
  buildArgFields,
  emptyArgRow,
  rowsToArgsDeclaration,
  setArgFieldValue,
  validateArgs,
  type WorkflowArgField,
  type WorkflowArgFieldError,
  type WorkflowArgRow,
  type WorkflowArgRowError,
  type WorkflowArgsDeclaration,
} from './args-form.js';
import { statusLabel } from './timeline.js';

type Translator = (key: string, params?: Record<string, unknown>) => string;
type Rpc = (endpoint: string, payload?: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;

export interface SavedPanelProps {
  ctx?: any;
  sessionId: string;
  t: Translator;
  rpc: Rpc;
  access?: { save?: boolean; run?: boolean; delete?: boolean };
  onRun?: () => void | Promise<void>;
}

export interface SavedWorkflowRow {
  name: string;
  scope: string;
  path?: string;
  description?: string;
  whenToUse?: string;
  args?: WorkflowArgsDeclaration;
  scriptHash?: string;
  invalid?: boolean;
  reason?: string;
}

const lastArgs = new Map<string, Record<string, unknown>>();

const ARG_TYPES: WorkflowArgRow['type'][] = ['string', 'number', 'boolean', 'json'];

export function __resetSavedState() { lastArgs.clear(); }

function scopeKey(scope: string, name: string) { return `${scope}:${name}`; }

/** Unreadable definition files: count plus each path and the parse/read reason. */
export function SavedInvalidList({ invalid, t }: { invalid: SavedWorkflowRow[]; t: Translator }) {
  if (invalid.length === 0) return null;
  return <div className="dwf-message" data-kind="warning" data-testid="saved-invalid">
    {t('saved.invalidCount', { count: invalid.length })}
    {invalid.map(row => <div className="dwf-invalid-row" key={`${row.path ?? row.name}:${row.reason ?? ''}`}>
      <code>{row.path ?? row.name}</code>
      <span>{row.reason ?? t('saved.invalidReason')}</span>
    </div>)}
  </div>;
}

/** Inline delete confirmation; the file path is the last thing read before the click. */
export function SavedDeleteConfirm({ target, busy, disabled, t, onConfirm, onCancel }: {
  target: SavedWorkflowRow;
  busy: boolean;
  disabled: boolean;
  t: Translator;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return <div className="dwf-card dwf-delete-confirm" data-testid="saved-delete-confirm">
    <strong>{t('saved.deleteConfirmTitle')}</strong>
    <p>{t('saved.deleteConfirmBody', { path: target.path ?? target.name })}</p>
    <div className="dwf-actions">
      <button className="dwf-btn dwf-btn-danger" type="button" disabled={busy || disabled} onClick={onConfirm}>{t('saved.delete')}</button>
      <button className="dwf-btn" type="button" onClick={onCancel}>{t('saved.cancel')}</button>
    </div>
  </div>;
}

function normalizeRow(row: any): SavedWorkflowRow {
  const meta = row?.meta ?? {};
  return {
    name: String(row?.name ?? ''),
    scope: String(row?.scope ?? 'project'),
    ...(row?.path ? { path: row.path } : {}),
    description: row?.description ?? meta.description ?? '',
    whenToUse: row?.whenToUse ?? meta.whenToUse,
    args: row?.args ?? meta.args,
    scriptHash: row?.scriptHash,
    ...(row?.invalid === true || row?.error !== undefined ? { invalid: true, reason: row?.reason ?? row?.error } : {}),
  };
}

function normalizePayload(response: any): { workflows: SavedWorkflowRow[]; invalid: SavedWorkflowRow[]; shadowed: Set<string> } {
  if (Array.isArray(response)) {
    const rows = response.map(normalizeRow);
    return { workflows: rows.filter(row => !row.invalid), invalid: rows.filter(row => row.invalid), shadowed: new Set() };
  }
  const workflows = (response?.workflows ?? []).map(normalizeRow);
  const invalid = (response?.invalid ?? []).map((row: any) => ({ ...normalizeRow(row), invalid: true, reason: row?.reason }));
  const shadowed = new Set<string>();
  for (const entry of response?.shadowed ?? []) {
    if (typeof entry === 'string') shadowed.add(entry);
    else if (entry) shadowed.add(scopeKey(entry.scope ?? 'global', entry.name));
  }
  return { workflows, invalid, shadowed };
}

function argsDeclarationOf(definition: any): WorkflowArgsDeclaration | undefined {
  return definition?.meta?.args ?? definition?.args;
}

/** Tool-style results (`{ok:false,diagnostics,response}`) are values, not RemoteErrors. */
function failureText(result: any, fallback: string): string | undefined {
  if (!result || typeof result !== 'object' || result.ok !== false) return undefined;
  const diagnostics = Array.isArray(result.diagnostics)
    ? result.diagnostics.map((item: any) => `L${item.line}:C${item.column} ${item.message}`).join('\n')
    : '';
  return [result.response, diagnostics].filter(Boolean).join('\n') || fallback;
}

/** SHA-256 hex of the script text — the same hash `compile()` stores on a run. */
async function scriptHashOf(definition: any): Promise<string | undefined> {
  if (typeof definition?.scriptHash === 'string') return definition.scriptHash;
  if (typeof definition?.script !== 'string') return undefined;
  const subtle = (globalThis as any).crypto?.subtle;
  if (!subtle) return undefined;
  try {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(definition.script));
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
}

/**
 * Saved definitions: grouped project/global rows, unreadable files with their path and
 * reason, shadowing explanation, typed argument forms with per-field errors and last
 * run prefill, inline delete confirmation and a run history filtered by script hash.
 */
export function SavedPanel({ sessionId, t, rpc, access = {}, onRun }: SavedPanelProps) {
  const [payload, setPayload] = useState<{ workflows: SavedWorkflowRow[]; invalid: SavedWorkflowRow[]; shadowed: Set<string> }>({ workflows: [], invalid: [], shadowed: new Set() });
  const [selected, setSelected] = useState<{ name: string; scope: string } | undefined>(undefined);
  const [definition, setDefinition] = useState<any>(undefined);
  const [definitionError, setDefinitionError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [argFields, setArgFields] = useState<WorkflowArgField[]>([]);
  const [argErrors, setArgErrors] = useState<Record<string, WorkflowArgFieldError>>({});
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [scope, setScope] = useState('project');
  const [description, setDescription] = useState('');
  const [whenToUse, setWhenToUse] = useState('');
  const [script, setScript] = useState('');
  const [argRows, setArgRows] = useState<WorkflowArgRow[]>([]);
  const [argRowErrors, setArgRowErrors] = useState<Record<string, WorkflowArgRowError>>({});
  const [argSeed, setArgSeed] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<SavedWorkflowRow | undefined>(undefined);
  const [history, setHistory] = useState<{ loading: boolean; error: string; runs: any[] }>({ loading: false, error: '', runs: [] });

  const load = async () => {
    const response = await rpc('saved');
    const next = normalizePayload(response);
    setPayload(next);
    if (selected && !next.workflows.some(row => row.name === selected.name && row.scope === selected.scope)) setSelected(undefined);
  };

  useEffect(() => {
    void load().catch(cause => setError(cause instanceof Error ? cause.message : String(cause)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    if (!selected) { setDefinition(undefined); setArgFields([]); setHistory({ loading: false, error: '', runs: [] }); return; }
    const controller = new AbortController();
    setDefinitionError('');
    setDefinition(undefined);
    setArgErrors({});
    setArgFields([]);
    setHistory({ loading: false, error: '', runs: [] });
    void rpc('savedGet', { name: selected.name, scope: selected.scope }, controller.signal).then((value: any) => {
      if (controller.signal.aborted) return;
      setDefinition(value);
      setArgFields(buildArgFields(argsDeclarationOf(value), lastArgs.get(scopeKey(selected.scope, selected.name))));
      setHistory({ loading: true, error: '', runs: [] });
      void scriptHashOf(value).then(hash => {
        if (controller.signal.aborted) return;
        void rpc('list', {}, controller.signal).then((list: any) => {
          if (controller.signal.aborted) return;
          const rows = list?.runs ?? list ?? [];
          const runs = hash
            ? rows.filter((run: any) => run.scriptHash === hash)
            : rows.filter((run: any) => run.labelSource === 'name' && run.label === (value?.name ?? selected?.name));
          setHistory({ loading: false, error: '', runs });
        }).catch((cause: unknown) => {
          if (!controller.signal.aborted) setHistory({ loading: false, error: cause instanceof Error ? cause.message : String(cause), runs: [] });
        });
      });
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setDefinitionError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => controller.abort();
    // rpc is a stable call surface for this session; depending on its inline identity
    // would refetch the definition on every list tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.name, selected?.scope]);

  const openEditor = (row?: SavedWorkflowRow, sourceScript?: string) => {
    setError('');
    setEditorOpen(true);
    setEditing(Boolean(row));
    setName(row?.name ?? '');
    setScope(row?.scope ?? 'project');
    setDescription(row?.description ?? '');
    setWhenToUse(row?.whenToUse ?? '');
    setScript(sourceScript ?? '');
    setArgRows(argsDeclarationToRows(row?.args));
    setArgRowErrors({});
  };

  const updateArgRow = (key: string, patch: Partial<WorkflowArgRow>) => {
    setArgRows(rows => rows.map(row => (row.key === key ? { ...row, ...patch } : row)));
    setArgRowErrors(current => {
      if (!Object.hasOwn(current, key)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const addArgRow = () => {
    const row = emptyArgRow(argSeed);
    setArgSeed(argSeed + 1);
    setArgRows(rows => [...rows, row]);
  };

  const removeArgRow = (key: string) => {
    setArgRows(rows => rows.filter(row => row.key !== key));
    setArgRowErrors(current => {
      if (!Object.hasOwn(current, key)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const save = async () => {
    const declaration = rowsToArgsDeclaration(argRows);
    setArgRowErrors(declaration.ok ? {} : declaration.errors);
    if (!declaration.ok) return;
    setBusy(true);
    setError('');
    try {
      const result = await rpc('save', {
        name,
        scope,
        description,
        ...(whenToUse ? { whenToUse } : {}),
        ...(declaration.args ? { args: declaration.args } : {}),
        script,
      });
      const failure = failureText(result, t('errors.action'));
      if (failure) throw new Error(failure);
      setEditorOpen(false);
      setEditing(false);
      setSelected({ name, scope });
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    if (!definition) return;
    const validation = validateArgs(argFields);
    setArgErrors(validation.ok ? {} : validation.errors);
    if (!validation.ok) return;
    setBusy(true);
    setError('');
    try {
      const result = await rpc('runSaved', { name: definition.name ?? selected?.name, scope: definition.scope ?? selected?.scope, args: validation.args });
      const failure = failureText(result, t('errors.action'));
      if (failure) throw new Error(failure);
      lastArgs.set(scopeKey(definition.scope ?? selected?.scope ?? 'project', definition.name ?? selected?.name ?? ''), validation.args);
      await onRun?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (row: SavedWorkflowRow) => {
    setBusy(true);
    setError('');
    try {
      await rpc('delete', { name: row.name, scope: row.scope });
      setDeleteTarget(undefined);
      if (selected?.name === row.name && selected?.scope === row.scope) setSelected(undefined);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const groups: [string, SavedWorkflowRow[]][] = [];
  for (const groupScope of ['project', 'global']) {
    const rows = payload.workflows.filter(row => row.scope === groupScope);
    if (rows.length > 0) groups.push([groupScope, rows]);
  }
  const other = payload.workflows.filter(row => row.scope !== 'project' && row.scope !== 'global');
  if (other.length > 0) groups.push(['other', other]);

  const isShadowed = (row: SavedWorkflowRow) => payload.shadowed.has(scopeKey(row.scope, row.name)) || payload.shadowed.has(row.name);

  return <div className="dwf-body">
    <aside className="dwf-list">
      <div className="dwf-split">
        <div className="dwf-section-title">{t('saved.title')}</div>
        <button className="dwf-icon-btn" type="button" aria-label={t('saved.new')} title={t('saved.new')} onClick={() => openEditor()}><Plus size={15} /></button>
      </div>
      <SavedInvalidList invalid={payload.invalid} t={t} />
      {payload.shadowed.size > 0 && <div className="dwf-message" data-testid="saved-shadowed-hint">{t('saved.shadowedHint')}</div>}
      {groups.map(([groupScope, rows]) => <div key={groupScope}>
        <div className="dwf-section-title">{groupScope === 'other' ? t('saved.groupOther') : t(`saved.group.${groupScope}`)}</div>
        {rows.map(row => <button
          className="dwf-row"
          type="button"
          aria-current={selected?.name === row.name && selected?.scope === row.scope}
          key={`${row.scope}:${row.name}`}
          onClick={() => setSelected({ name: row.name, scope: row.scope })}
          title={row.path ?? row.name}
        >
          <FileText size={15} />
          <span className="dwf-row-main">
            <span className="dwf-row-title">{row.name}</span>
            <span className="dwf-row-meta">{row.path ?? row.scope}{isShadowed(row) ? ` · ${t('saved.shadowed')}` : ''}</span>
          </span>
        </button>)}
      </div>)}
      {payload.workflows.length === 0 && payload.invalid.length === 0 && <div className="dwf-message">{t('saved.empty')}</div>}
    </aside>
    <section className="dwf-detail">
      {error && <div className="dwf-message" data-kind="error" data-testid="saved-error">{error}</div>}
      {definitionError && <div className="dwf-message" data-kind="error">{definitionError}</div>}
      {editorOpen ? <div>
        <div className="dwf-titleline">
          <h2>{editing ? t('saved.edit') : t('saved.new')}</h2>
          <div className="dwf-spacer" />
          <button className="dwf-icon-btn" type="button" aria-label={t('saved.cancel')} title={t('saved.cancel')} onClick={() => { setEditorOpen(false); setEditing(false); }}><X size={15} /></button>
        </div>
        <div className="dwf-grid" style={{ marginTop: 12 }}>
          <label className="dwf-label">{t('saved.name')}<input className="dwf-input" value={name} onChange={event => setName(event.target.value)} disabled={editing} /></label>
          <label className="dwf-label">{t('saved.scope')}<select className="dwf-select" value={scope} onChange={event => setScope(event.target.value)} disabled={editing}><option value="project">{t('saved.group.project')}</option><option value="global">{t('saved.group.global')}</option></select></label>
          <label className="dwf-label">{t('saved.description')}<input className="dwf-input" value={description} onChange={event => setDescription(event.target.value)} /></label>
        </div>
        <label className="dwf-label" style={{ marginTop: 10 }}>{t('saved.whenToUse')}<input className="dwf-input" value={whenToUse} onChange={event => setWhenToUse(event.target.value)} /></label>
        <div className="dwf-block" data-testid="saved-args-declaration">
          <div className="dwf-split">
            <h3>{t('saved.argsDeclaration')}</h3>
            <button className="dwf-btn dwf-btn-quiet" type="button" onClick={addArgRow}><Plus size={13} />{t('saved.addArg')}</button>
          </div>
          {argRows.length === 0
            ? <div className="dwf-message">{t('saved.noArgs')}</div>
            : <div className="dwf-args-form">
              {argRows.map(row => {
                const rowError = argRowErrors[row.key];
                return <div className="dwf-card" data-arg-row={row.key} key={row.key}>
                  <div className="dwf-grid">
                    <label className="dwf-label">{t('saved.argName')}<input className="dwf-input" value={row.name} onChange={event => updateArgRow(row.key, { name: event.target.value })} /></label>
                    <label className="dwf-label">{t('saved.argType')}<select className="dwf-select" value={row.type} onChange={event => updateArgRow(row.key, { type: event.target.value as WorkflowArgRow['type'] })}>{ARG_TYPES.map(type => <option key={type} value={type}>{type}</option>)}</select></label>
                    <label className="dwf-label">{t('saved.argDefault')}<input className="dwf-input" value={row.defaultText} onChange={event => updateArgRow(row.key, { defaultText: event.target.value })} /></label>
                  </div>
                  <label className="dwf-label" style={{ marginTop: 6 }}>{t('saved.argDescription')}<input className="dwf-input" value={row.description} onChange={event => updateArgRow(row.key, { description: event.target.value })} /></label>
                  <div className="dwf-actions" style={{ marginTop: 6 }}>
                    <label className="dwf-check"><input type="checkbox" checked={row.required} onChange={event => updateArgRow(row.key, { required: event.target.checked })} />{t('saved.argRequired')}</label>
                    <div className="dwf-spacer" />
                    <button className="dwf-btn dwf-btn-quiet" type="button" aria-label={t('saved.removeArg', { name: row.name || t('saved.argUnnamed') })} onClick={() => removeArgRow(row.key)}><Trash2 size={13} />{t('saved.delete')}</button>
                  </div>
                  {rowError && <div className="dwf-field-error" data-testid="arg-row-error">{t(argRowErrorKey(rowError))}</div>}
                </div>;
              })}
            </div>}
        </div>
        <label className="dwf-label" style={{ marginTop: 10 }}>{t('saved.script')}<textarea className="dwf-textarea" style={{ minHeight: 280 }} value={script} onChange={event => setScript(event.target.value)} aria-label={t('saved.script')} placeholder={'const analyst = agent("analyst");\nreturn await analyst.ask<{ summary: string }>("Analyze the task.");'} /></label>
        <div className="dwf-actions" style={{ marginTop: 9 }}>
          <button className="dwf-btn dwf-btn-primary" type="button" disabled={busy || access.save === false || !name || !description || !script} onClick={() => void save()}><Save size={14} />{editing ? t('saved.update') : t('saved.save')}</button>
        </div>
      </div>
        : definition ? <div>
          <div className="dwf-titleline">
            <h2>{definition.name ?? selected?.name}</h2>
            <span className="dwf-pill">{definition.scope ?? selected?.scope}</span>
            <div className="dwf-spacer" />
            <button className="dwf-btn" type="button" disabled={busy} onClick={() => openEditor({ ...normalizeRow(definition), name: definition.name ?? selected?.name ?? '', scope: definition.scope ?? selected?.scope ?? 'project' }, definition.script)}><Code2 size={14} />{t('saved.edit')}</button>
            <button className="dwf-btn dwf-btn-primary" type="button" disabled={busy || access.run === false} onClick={() => void run()}><Play size={14} />{t('saved.run')}</button>
            <button className="dwf-btn dwf-btn-danger" type="button" disabled={busy || access.delete === false} onClick={() => setDeleteTarget(normalizeRow(definition))}><Trash2 size={14} />{t('saved.delete')}</button>
          </div>
          <p>{definition.description ?? definition.meta?.description}</p>
          {(definition.whenToUse ?? definition.meta?.whenToUse) && <div className="dwf-message">{definition.whenToUse ?? definition.meta?.whenToUse}</div>}
          {definition.path && <div className="dwf-kv"><span>{t('saved.path')}: <code>{definition.path}</code></span></div>}
          {deleteTarget && <SavedDeleteConfirm
            target={deleteTarget}
            busy={busy}
            disabled={access.delete === false}
            t={t}
            onConfirm={() => void remove(deleteTarget)}
            onCancel={() => setDeleteTarget(undefined)}
          />}
          <div className="dwf-block">
            <h3>{t('saved.arguments')}</h3>
            {argFields.length === 0
              ? <div className="dwf-message">{t('saved.noArgs')}</div>
              : <div className="dwf-args-form">{argFields.map(field => {
                const fieldError = argErrors[field.name];
                return <label className="dwf-label" key={field.name} data-field={field.name}>
                  <span>{field.name}{field.required ? ' *' : ''}{field.type !== 'string' ? ` (${field.type})` : ''}</span>
                  {field.type === 'boolean'
                    ? <select className="dwf-select" value={field.value} onChange={event => setArgFields(fields => setArgFieldValue(fields, field.name, event.target.value))}><option value="true">true</option><option value="false">false</option></select>
                    : field.type === 'json'
                      ? <textarea className="dwf-textarea" style={{ minHeight: 70 }} value={field.value} onChange={event => setArgFields(fields => setArgFieldValue(fields, field.name, event.target.value))} />
                      : <input className="dwf-input" type={field.type === 'number' ? 'number' : 'text'} value={field.value} onChange={event => setArgFields(fields => setArgFieldValue(fields, field.name, event.target.value))} />}
                  {field.description && <span className="dwf-row-meta">{field.description}</span>}
                  {fieldError && <span className="dwf-field-error" data-testid="arg-error">{t(argFieldErrorKey(fieldError))}</span>}
                </label>;
              })}</div>}
          </div>
          <div className="dwf-block" data-testid="saved-history">
            <h3>{t('saved.history')}</h3>
            {history.loading && <div className="dwf-message">{t('loading')}</div>}
            {history.error && <div className="dwf-message" data-kind="error">{history.error}</div>}
            {!history.loading && !history.error && (history.runs.length === 0
              ? <div className="dwf-message">{t('saved.historyEmpty')}</div>
              : history.runs.map((item: any) => <div className="dwf-row" key={item.runId}>
                <span className="dwf-row-main">
                  <span className="dwf-row-title">{item.name ?? item.label ?? item.runId}</span>
                  <span className="dwf-row-meta">{statusLabel(item.status, t)} · {item.spentTokens ?? 0} {t('run.tokens')}</span>
                </span>
              </div>))}
          </div>
          <div className="dwf-block">
            <h3>{t('source.title')}</h3>
            <pre className="dwf-pre">{definition.script}</pre>
          </div>
        </div>
        : <div className="dwf-empty"><div><strong>{t('saved.select')}</strong>{t('saved.selectHint')}</div></div>}
    </section>
  </div>;
}
