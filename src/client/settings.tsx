import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  CircleOff,
  Lock,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
  Zap,
} from 'lucide-react';
import { rpc } from './rpc.js';
import { WorkflowModelSelect, filterModelGroups, loadModelCatalog, type ModelProviderGroup } from './model-select.js';
import type {
  SubagentPermissionMode,
  WorkflowApprovalMode,
  WorkflowPluginSettings,
  WorkflowPluginSettingsPatch,
  WorkflowTriggerMode,
} from '../host/settings.js';

const AUTO_SUBAGENT_MODEL = 'auto';

type Translator = (key: string, params?: Record<string, unknown>) => string;

const DEFAULT_SETTINGS: WorkflowPluginSettings = {
  triggerMode: 'alwaysOn',
  approvalMode: 'ask',
  defaultSubagentPermission: 'inherit',
  defaultSubagentModel: '',
  subagentModelGuide: '',
  subagentModelNotes: {},
};

const TRIGGER_MODES: readonly WorkflowTriggerMode[] = ['alwaysOn', 'onDemand', 'disabled'];
const APPROVAL_MODES: readonly WorkflowApprovalMode[] = ['ask', 'alwaysAllow'];
const PERMISSION_MODES: readonly SubagentPermissionMode[] = [
  'inherit',
  'read-only',
  'workspace-write',
  'danger-full-access',
];

export interface WorkflowSettingsViewProps {
  ctx: any;
  t: Translator;
  initialSettings?: WorkflowPluginSettings;
  onUpdated?: (settings: WorkflowPluginSettings) => void | Promise<void>;
}

interface RichOption<T extends string> {
  value: T;
  label: string;
  description: string;
  icon: React.ReactNode;
  testId: string;
  isDefault?: boolean;
}

function RichSettingsSelect<T extends string>({
  ariaLabel,
  value,
  options,
  disabled,
  defaultTag,
  onChange,
}: {
  ariaLabel: string;
  value: T;
  options: readonly RichOption<T>[];
  disabled?: boolean;
  defaultTag?: string;
  onChange: (next: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selected = options.find((opt) => opt.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="dwf-select-rich" ref={rootRef}>
      <button
        type="button"
        className="dwf-select-trigger"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="dwf-select-trigger-main">
          <span className="dwf-select-trigger-icon" aria-hidden="true">{selected?.icon}</span>
          <span className="dwf-select-trigger-label">{selected?.label}</span>
        </span>
        <ChevronDown size={14} className="dwf-select-chevron" aria-hidden="true" />
      </button>
      <div
        className="dwf-select-popover"
        role="radiogroup"
        aria-label={ariaLabel}
        hidden={!open}
      >
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={active}
              data-testid={option.testId}
              data-active={active ? 'true' : 'false'}
              className={`dwf-select-option ${active ? 'is-active' : ''}`.trim()}
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                if (option.value !== value) onChange(option.value);
              }}
            >
              <span className="dwf-select-option-icon" aria-hidden="true">{option.icon}</span>
              <span className="dwf-select-option-body">
                <span className="dwf-select-option-top">
                  <span className="dwf-select-option-title">{option.label}</span>
                  {option.isDefault && defaultTag && (
                    <span className="dwf-settings-default-tag">{defaultTag}</span>
                  )}
                </span>
                <span className="dwf-select-option-desc">{option.description}</span>
              </span>
              {active && (
                <span className="dwf-select-option-check" aria-hidden="true">
                  <Check size={14} />
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SettingsRow({
  testId,
  label,
  description,
  control,
}: {
  testId: string;
  label: React.ReactNode;
  description?: React.ReactNode;
  control: React.ReactNode;
}) {
  return (
    <div className="dwf-settings-row" data-testid={testId}>
      <div className="dwf-settings-row-copy">
        <div className="dwf-settings-row-label">{label}</div>
        {description ? <p className="dwf-settings-row-desc">{description}</p> : null}
      </div>
      <div className="dwf-settings-row-control">{control}</div>
    </div>
  );
}

function triggerIcon(mode: WorkflowTriggerMode): React.ReactNode {
  if (mode === 'alwaysOn') return <Sparkles size={15} />;
  if (mode === 'onDemand') return <Terminal size={15} />;
  return <CircleOff size={15} />;
}

function approvalIcon(mode: WorkflowApprovalMode): React.ReactNode {
  return mode === 'ask' ? <ShieldCheck size={15} /> : <Zap size={15} />;
}

function permissionIcon(mode: SubagentPermissionMode): React.ReactNode {
  if (mode === 'read-only') return <Lock size={15} />;
  if (mode === 'danger-full-access') return <ShieldAlert size={15} />;
  if (mode === 'workspace-write') return <ShieldCheck size={15} />;
  return <Shield size={15} />;
}

export function WorkflowSettingsView({
  ctx,
  t,
  initialSettings,
  onUpdated,
}: WorkflowSettingsViewProps) {
  const normalizeClientSettings = (raw?: Partial<WorkflowPluginSettings>): WorkflowPluginSettings => ({
    ...DEFAULT_SETTINGS,
    ...(raw ?? {}),
    subagentModelGuide: typeof raw?.subagentModelGuide === 'string' ? raw.subagentModelGuide : '',
    subagentModelNotes: raw?.subagentModelNotes && typeof raw.subagentModelNotes === 'object'
      ? { ...raw.subagentModelNotes }
      : {},
  });
  const [settings, setSettings] = useState<WorkflowPluginSettings>(() => normalizeClientSettings(initialSettings));
  const [modelGroups, setModelGroups] = useState<ModelProviderGroup[]>([]);
  const [guideDraft, setGuideDraft] = useState(settings.subagentModelGuide);
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>(settings.subagentModelNotes);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [loading, setLoading] = useState(!initialSettings);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!savedNotice) return;
    const timer = setTimeout(() => setSavedNotice(false), 2500);
    return () => clearTimeout(timer);
  }, [savedNotice]);

  useEffect(() => {
    if (initialSettings) {
      const normalized = normalizeClientSettings(initialSettings);
      setSettings(normalized);
      setGuideDraft(normalized.subagentModelGuide);
      setNotesDraft(normalized.subagentModelNotes);
      setLoading(false);
    }
  }, [
    initialSettings?.triggerMode,
    initialSettings?.approvalMode,
    initialSettings?.defaultSubagentPermission,
    initialSettings?.defaultSubagentModel,
    initialSettings?.subagentModelGuide,
    initialSettings?.subagentModelNotes,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    void rpc(ctx, '', 'settings', {}, controller.signal)
      .then((loaded: WorkflowPluginSettings) => {
        if (controller.signal.aborted || !loaded) return;
        const normalized = normalizeClientSettings(loaded);
        setSettings(normalized);
        setGuideDraft(normalized.subagentModelGuide);
        setNotesDraft(normalized.subagentModelNotes);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : String(cause));
        setLoading(false);
      });
    void loadModelCatalog((signal) => rpc(ctx, '', 'models', {}, signal), ctx, controller.signal)
      .then((groups) => {
        if (!controller.signal.aborted) setModelGroups(groups);
      })
      .catch(() => { /* optional model catalog */ });
    return () => controller.abort();
  }, [ctx]);

  const applyPatch = async (patch: WorkflowPluginSettingsPatch) => {
    setSaving(true);
    setError('');
    setSavedNotice(false);
    const optimistic = normalizeClientSettings({ ...settings, ...patch });
    setSettings(optimistic);
    try {
      const nextRaw: WorkflowPluginSettings = await rpc(ctx, '', 'updateSettings', patch as Record<string, unknown>);
      const next = normalizeClientSettings(nextRaw);
      setSettings(next);
      if (patch.subagentModelGuide !== undefined) setGuideDraft(next.subagentModelGuide);
      if (patch.subagentModelNotes !== undefined) setNotesDraft(next.subagentModelNotes);
      setSavedNotice(true);
      await onUpdated?.(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      try {
        const refreshed = await rpc(ctx, '', 'settings', {});
        if (refreshed) {
          const normalized = normalizeClientSettings(refreshed);
          setSettings(normalized);
          setGuideDraft(normalized.subagentModelGuide);
          setNotesDraft(normalized.subagentModelNotes);
        }
      } catch { /* ignore */ }
    } finally {
      setSaving(false);
    }
  };

  const catalogByCanonical = useMemo(() => {
    const map = new Map<string, { groupName: string; name: string; id: string; description?: string }>();
    for (const group of modelGroups) {
      for (const model of group.models) {
        const canonical = `${group.id}/${model.id}`;
        map.set(canonical, {
          groupName: group.name,
          name: model.name,
          id: model.id,
          ...(model.description ? { description: model.description } : {}),
        });
      }
    }
    return map;
  }, [modelGroups]);

  const totalCatalogModels = catalogByCanonical.size;
  const catalogNoteSearch = useMemo(() => {
    const combined: Record<string, string> = {};
    for (const [key, val] of Object.entries(settings.subagentModelNotes)) {
      if (val) combined[key] = val;
    }
    for (const [key, val] of Object.entries(notesDraft)) {
      if (val) combined[key] = combined[key] ? `${combined[key]} ${val}` : val;
    }
    return combined;
  }, [notesDraft, settings.subagentModelNotes]);
  const filteredCatalogGroups = useMemo(
    () => filterModelGroups(modelGroups, catalogQuery, catalogNoteSearch),
    [modelGroups, catalogQuery, catalogNoteSearch],
  );
  const savedNoteEntries = useMemo(
    () => Object.entries(settings.subagentModelNotes).filter(([, note]) => note.trim() !== ''),
    [settings.subagentModelNotes],
  );
  const guideDirty = guideDraft.trim() !== settings.subagentModelGuide.trim();

  const saveModelNote = (canonical: string, rawNote: string) => {
    const trimmed = rawNote.trim();
    const prev = (settings.subagentModelNotes[canonical] ?? '').trim();
    if (trimmed === prev) return;
    const nextNotes: Record<string, string> = { ...settings.subagentModelNotes };
    if (trimmed) {
      nextNotes[canonical] = trimmed;
    } else {
      delete nextNotes[canonical];
    }
    void applyPatch({ subagentModelNotes: nextNotes });
  };

  const triggerOptions: RichOption<WorkflowTriggerMode>[] = TRIGGER_MODES.map((mode) => ({
    value: mode,
    label: t(`settings.trigger.${mode}.label`),
    description: t(`settings.trigger.${mode}.desc`),
    icon: triggerIcon(mode),
    testId: `trigger-mode-${mode}`,
    isDefault: mode === 'alwaysOn',
  }));

  const approvalOptions: RichOption<WorkflowApprovalMode>[] = APPROVAL_MODES.map((mode) => ({
    value: mode,
    label: t(`settings.approval.${mode}.label`),
    description: t(`settings.approval.${mode}.desc`),
    icon: approvalIcon(mode),
    testId: `approval-mode-${mode}`,
    isDefault: mode === 'ask',
  }));

  const permissionOptions: RichOption<SubagentPermissionMode>[] = PERMISSION_MODES.map((mode) => ({
    value: mode,
    label: t(`settings.permission.${mode}.label`),
    description: t(`settings.permission.${mode}.desc`),
    icon: permissionIcon(mode),
    testId: `permission-mode-${mode}`,
    isDefault: mode === 'inherit',
  }));

  return (
    <div className="dwf-settings" data-testid="workflow-settings-view">
      {savedNotice && (
        <span className="dwf-status dwf-settings-saved-toast" data-state="completed" data-testid="workflow-settings-saved" role="status" aria-live="polite">
          <Check size={13} />
          {t('settings.saved')}
        </span>
      )}

      {loading && <div className="dwf-message">{t('loading')}</div>}
      {error && <div className="dwf-message" data-kind="error" role="alert">{error}</div>}

      <section className="dwf-settings-card" aria-label={t('settings.title')}>
        <SettingsRow
          testId="workflow-setting-trigger"
          label={t('settings.trigger.title')}
          control={
            <RichSettingsSelect
              ariaLabel={t('settings.trigger.title')}
              value={settings.triggerMode}
              options={triggerOptions}
              disabled={saving}
              onChange={(mode) => void applyPatch({ triggerMode: mode })}
            />
          }
        />

        <SettingsRow
          testId="workflow-setting-approval"
          label={t('settings.approval.title')}
          control={
            <RichSettingsSelect
              ariaLabel={t('settings.approval.title')}
              value={settings.approvalMode}
              options={approvalOptions}
              disabled={saving}
              onChange={(mode) => void applyPatch({ approvalMode: mode })}
            />
          }
        />

        <SettingsRow
          testId="workflow-setting-permission"
          label={t('settings.permission.title')}
          control={
            <RichSettingsSelect
              ariaLabel={t('settings.permission.title')}
              value={settings.defaultSubagentPermission}
              options={permissionOptions}
              disabled={saving}
              onChange={(mode) => void applyPatch({ defaultSubagentPermission: mode })}
            />
          }
        />

        <SettingsRow
          testId="workflow-setting-model"
          label={t('settings.model.title')}
          control={
            <WorkflowModelSelect
              ariaLabel={t('settings.model.title')}
              autoOption={{
                value: AUTO_SUBAGENT_MODEL,
                label: t('settings.model.auto'),
                description: t('settings.model.autoDesc'),
              }}
              className="dwf-select-rich"
              disabled={saving}
              effortLabel={t('run.reasoningEffort')}
              groups={modelGroups}
              inheritLabel={t('settings.model.inherit')}
              onChange={(nextModel) => void applyPatch({ defaultSubagentModel: nextModel })}
              searchClearLabel={t('settings.model.searchClear')}
              searchEmptyLabel={t('settings.model.searchEmpty')}
              searchPlaceholder={t('settings.model.searchPlaceholder')}
              testId="workflow-setting-model-select"
              value={settings.defaultSubagentModel}
            />
          }
        />
      </section>

      <section className="dwf-settings-card" aria-label={t('settings.modelPrefs.title')} data-testid="workflow-setting-model-prefs">
        <div className="dwf-settings-section-head">
          <h3>{t('settings.modelPrefs.title')}</h3>
        </div>

        <div className="dwf-settings-block" data-testid="workflow-setting-model-guide">
          <div className="dwf-settings-row-copy">
            <div className="dwf-settings-row-label">{t('settings.modelPrefs.guideTitle')}</div>
          </div>
          <textarea
            aria-label={t('settings.modelPrefs.guideTitle')}
            className="dwf-settings-textarea"
            data-testid="workflow-setting-model-guide-input"
            disabled={saving}
            onChange={(event) => setGuideDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && guideDirty && !saving) {
                event.preventDefault();
                void applyPatch({ subagentModelGuide: guideDraft });
              }
            }}
            placeholder={t('settings.modelPrefs.guidePlaceholder')}
            rows={3}
            value={guideDraft}
          />
          <div className="dwf-settings-guide-actions">
            {(guideDraft.trim() !== '' || settings.subagentModelGuide !== '') && (
              <button
                className="dwf-outline-btn is-ghost"
                disabled={saving}
                onClick={() => {
                  setGuideDraft('');
                  if (settings.subagentModelGuide !== '') {
                    void applyPatch({ subagentModelGuide: '' });
                  }
                }}
                type="button"
              >
                {t('settings.modelPrefs.clear')}
              </button>
            )}
            <button
              className="dwf-outline-btn"
              data-testid="workflow-setting-model-guide-save"
              disabled={saving || !guideDirty}
              onClick={() => void applyPatch({ subagentModelGuide: guideDraft })}
              type="button"
            >
              {t('settings.modelPrefs.save')}
            </button>
          </div>
        </div>

        <div className="dwf-settings-block" data-testid="workflow-setting-model-notes">
          <div className="dwf-settings-block-head">
            <div className="dwf-settings-row-copy">
              <div className="dwf-settings-row-label">{t('settings.modelPrefs.notesTitle')}</div>
            </div>
            {savedNoteEntries.length > 0 && (
              <span className="dwf-settings-default-tag">
                {t('settings.modelPrefs.annotatedCount', { count: savedNoteEntries.length })}
              </span>
            )}
          </div>

          {savedNoteEntries.length > 0 ? (
            <div className="dwf-settings-notes-list">
              {savedNoteEntries.map(([canonical]) => {
                const info = catalogByCanonical.get(canonical);
                const draftVal = notesDraft[canonical] ?? settings.subagentModelNotes[canonical] ?? '';
                const dirty = draftVal.trim() !== (settings.subagentModelNotes[canonical] ?? '').trim();
                return (
                  <div className="dwf-settings-note-item" data-testid={`model-note-${canonical}`} key={canonical}>
                    <div className="dwf-settings-note-meta">
                      <div className="dwf-settings-note-title">
                        {info ? <span className="dwf-settings-note-name">{info.name}</span> : null}
                        <span className="dwf-settings-note-id dwf-mono">{canonical}</span>
                      </div>
                      <button
                        aria-label={t('settings.modelPrefs.remove')}
                        className="dwf-icon-btn"
                        disabled={saving}
                        onClick={() => {
                          setNotesDraft((prev) => {
                            const next = { ...prev };
                            delete next[canonical];
                            return next;
                          });
                          saveModelNote(canonical, '');
                        }}
                        title={t('settings.modelPrefs.remove')}
                        type="button"
                      >
                        <X size={13} />
                      </button>
                    </div>
                    <div className="dwf-settings-note-input-row">
                      <input
                        aria-label={canonical}
                        className="dwf-input"
                        disabled={saving}
                        onBlur={() => saveModelNote(canonical, draftVal)}
                        onChange={(event) => setNotesDraft((prev) => ({ ...prev, [canonical]: event.target.value }))}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && !saving) {
                            event.preventDefault();
                            saveModelNote(canonical, draftVal);
                          }
                        }}
                        placeholder={t('settings.modelPrefs.notePlaceholder')}
                        type="text"
                        value={draftVal}
                      />
                      {dirty ? (
                        <button
                          className="dwf-outline-btn"
                          disabled={saving}
                          onClick={() => saveModelNote(canonical, draftVal)}
                          type="button"
                        >
                          {t('settings.modelPrefs.save')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {totalCatalogModels > 0 ? (
            <>
              <button
                aria-expanded={browseOpen}
                className="dwf-outline-btn dwf-settings-browse-toggle"
                data-testid="workflow-setting-browse-models"
                onClick={() => {
                  setBrowseOpen((current) => {
                    if (current) setCatalogQuery('');
                    return !current;
                  });
                }}
                type="button"
              >
                <span>
                  {browseOpen
                    ? t('settings.modelPrefs.hideModels')
                    : t('settings.modelPrefs.browseModels')}
                </span>
                <ChevronDown aria-hidden="true" size={14} />
              </button>

              {browseOpen ? (
                <div className="dwf-settings-catalog" data-testid="workflow-setting-model-catalog">
                  <div className="dwf-model-search dwf-settings-catalog-search" data-testid="workflow-setting-catalog-search">
                    <Search aria-hidden="true" className="dwf-model-search-ic" size={14} />
                    <input
                      aria-label={t('settings.model.searchPlaceholder')}
                      className="dwf-model-search-input"
                      data-testid="workflow-setting-catalog-search-input"
                      onChange={(event) => setCatalogQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape' && catalogQuery) {
                          event.preventDefault();
                          setCatalogQuery('');
                        }
                      }}
                      placeholder={t('settings.model.searchPlaceholder')}
                      type="text"
                      value={catalogQuery}
                    />
                    {catalogQuery ? (
                      <button
                        aria-label={t('settings.model.searchClear')}
                        className="dwf-model-search-clear"
                        onClick={() => setCatalogQuery('')}
                        type="button"
                      >
                        <X size={13} />
                      </button>
                    ) : null}
                  </div>

                  {filteredCatalogGroups.length > 0 ? filteredCatalogGroups.map((group) => (
                    <div className="dwf-settings-catalog-group" key={group.id}>
                      <div className="dwf-settings-catalog-group-title">{group.name}</div>
                      {group.models.map((model) => {
                        const canonical = `${group.id}/${model.id}`;
                        const draftVal = notesDraft[canonical] ?? settings.subagentModelNotes[canonical] ?? '';
                        const dirty = draftVal.trim() !== (settings.subagentModelNotes[canonical] ?? '').trim();
                        return (
                          <div className="dwf-settings-note-item" key={canonical}>
                            <div className="dwf-settings-note-meta">
                              <div className="dwf-settings-note-title">
                                <span className="dwf-settings-note-name">{model.name}</span>
                                <span className="dwf-settings-note-id dwf-mono">{canonical}</span>
                              </div>
                            </div>
                            <div className="dwf-settings-note-input-row">
                              <input
                                aria-label={canonical}
                                className="dwf-input"
                                disabled={saving}
                                onBlur={() => saveModelNote(canonical, draftVal)}
                                onChange={(event) => setNotesDraft((prev) => ({ ...prev, [canonical]: event.target.value }))}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter' && !saving) {
                                    event.preventDefault();
                                    saveModelNote(canonical, draftVal);
                                  }
                                }}
                                placeholder={t('settings.modelPrefs.notePlaceholder')}
                                type="text"
                                value={draftVal}
                              />
                              {dirty ? (
                                <button
                                  className="dwf-outline-btn"
                                  disabled={saving}
                                  onClick={() => saveModelNote(canonical, draftVal)}
                                  type="button"
                                >
                                  {t('settings.modelPrefs.save')}
                                </button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )) : (
                    <p className="dwf-settings-empty-hint" data-testid="workflow-setting-catalog-empty">
                      {t('settings.model.searchEmpty')}
                    </p>
                  )}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}

/** Mounted in DSH Settings (`settings.section` slot). */
export function WorkflowSettingsSection({ ctx, t }: { ctx: any; t: Translator }) {
  return (
    <div className="dwf dwf-settings-host">
      <WorkflowSettingsView ctx={ctx} t={t} />
    </div>
  );
}
