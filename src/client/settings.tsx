import React, { useEffect, useMemo, useState } from 'react';
import {
  Button,
  IconChevronDownOutlineRegular,
  IconCloseFillRegular,
  IconCloseOutlineRegular,
  IconSearchOutlineRegular,
  IconShieldOutlineRegular,
  IconWarningOutlineRegular,
  Input,
  Menu,
  PermissionIconFullAccessRegular,
  PermissionIconReadOnlyRegular,
  PermissionIconWorkspaceWriteRegular,
  Tag,
  Toast,
  type MenuItem,
} from '@deepseek-ai/dsh-client-ui-primitives';
import {
  IconApprovalAskRegular,
  IconApprovalAutoRegular,
  IconTriggerAutoRegular,
  IconTriggerCommandRegular,
  IconTriggerDisabledRegular,
} from './ui-kit/icons.js';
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
  const selected = options.find((opt) => opt.value === value) ?? options[0];

  const items: MenuItem[] = useMemo(
    () =>
      options.map((option) => ({
        id: option.value,
        icon: option.icon,
        disabled,
        label: (
          <span className="dwf-menu-option-copy" data-testid={option.testId}>
            <span className="dwf-menu-option-top">
              <span className="dwf-menu-option-title">{option.label}</span>
              {option.isDefault && defaultTag ? <Tag tone="neutral">{defaultTag}</Tag> : null}
            </span>
            <span className="dwf-menu-option-desc">{option.description}</span>
          </span>
        ),
      })),
    [defaultTag, disabled, options],
  );

  return (
    <Menu
      align="end"
      anchor={
        <button
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={ariaLabel}
          className="dwf-settings-selector"
          data-selected-value={selected?.value}
          disabled={disabled}
          onClick={() => setOpen((current) => !current)}
          type="button"
        >
          <span className="dwf-settings-selector-main">
            <span aria-hidden="true" className="dwf-settings-selector-icon">{selected?.icon}</span>
            <span className="dwf-settings-selector-label">{selected?.label}</span>
          </span>
          <IconChevronDownOutlineRegular className={`dwf-select-chevron ${open ? 'is-open' : ''}`.trim()} size={14} />
        </button>
      }
      className="dwf-settings-menu-root"
      items={items}
      listClassName="dwf-settings-menu"
      minWidthFromAnchor
      onClose={() => setOpen(false)}
      onSelect={(next) => {
        setOpen(false);
        if (next !== value) onChange(next as T);
      }}
      open={open}
      portal
      selectedId={value}
    />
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
  if (mode === 'alwaysOn') return <IconTriggerAutoRegular size={14} />;
  if (mode === 'onDemand') return <IconTriggerCommandRegular size={14} />;
  return <IconTriggerDisabledRegular size={14} />;
}

function approvalIcon(mode: WorkflowApprovalMode): React.ReactNode {
  return mode === 'ask' ? <IconApprovalAskRegular size={14} /> : <IconApprovalAutoRegular size={14} />;
}

function permissionIcon(mode: SubagentPermissionMode): React.ReactNode {
  if (mode === 'read-only') return <PermissionIconReadOnlyRegular size={14} />;
  if (mode === 'danger-full-access') return <PermissionIconFullAccessRegular size={14} />;
  if (mode === 'workspace-write') return <PermissionIconWorkspaceWriteRegular size={14} />;
  return <IconShieldOutlineRegular size={14} />;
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
  const [savedSeq, setSavedSeq] = useState(0);
  const [error, setError] = useState('');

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
    const optimistic = normalizeClientSettings({ ...settings, ...patch });
    setSettings(optimistic);
    try {
      const nextRaw: WorkflowPluginSettings = await rpc(ctx, '', 'updateSettings', patch as Record<string, unknown>);
      const next = normalizeClientSettings(nextRaw);
      setSettings(next);
      if (patch.subagentModelGuide !== undefined) setGuideDraft(next.subagentModelGuide);
      if (patch.subagentModelNotes !== undefined) setNotesDraft(next.subagentModelNotes);
      setSavedSeq((seq) => seq + 1);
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

  const triggerOptions: RichOption<WorkflowTriggerMode>[] = useMemo(
    () =>
      TRIGGER_MODES.map((mode) => ({
        value: mode,
        label: t(`settings.trigger.${mode}.label`),
        description: t(`settings.trigger.${mode}.desc`),
        icon: triggerIcon(mode),
        testId: `trigger-mode-${mode}`,
        isDefault: mode === 'alwaysOn',
      })),
    [t],
  );

  const approvalOptions: RichOption<WorkflowApprovalMode>[] = useMemo(
    () =>
      APPROVAL_MODES.map((mode) => ({
        value: mode,
        label: t(`settings.approval.${mode}.label`),
        description: t(`settings.approval.${mode}.desc`),
        icon: approvalIcon(mode),
        testId: `approval-mode-${mode}`,
        isDefault: mode === 'ask',
      })),
    [t],
  );

  const permissionOptions: RichOption<SubagentPermissionMode>[] = useMemo(
    () =>
      PERMISSION_MODES.map((mode) => ({
        value: mode,
        label: t(`settings.permission.${mode}.label`),
        description: t(`settings.permission.${mode}.desc`),
        icon: permissionIcon(mode),
        testId: `permission-mode-${mode}`,
        isDefault: mode === 'inherit',
      })),
    [t],
  );

  return (
    <div className="dwf-settings" data-testid="workflow-settings-view">
      {savedSeq > 0 && typeof document !== 'undefined' ? (
        <Toast
          holdMs={2500}
          key={savedSeq}
          onDone={() => setSavedSeq(0)}
          text={t('settings.saved')}
          tone="success"
        />
      ) : null}

      {loading ? <p className="dwf-settings-status" role="status">{t('loading')}</p> : null}
      {error ? (
        <div className="dwf-settings-alert" role="alert">
          <IconWarningOutlineRegular size={14} />
          <span>{error}</span>
        </div>
      ) : null}

      <section className="dwf-settings-group" aria-label={t('settings.title')}>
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
              className="dwf-settings-model-select"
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

      <section className="dwf-settings-section" aria-label={t('settings.modelPrefs.title')} data-testid="workflow-setting-model-prefs">
        <h3 className="dwf-settings-section-title">{t('settings.modelPrefs.title')}</h3>

        <div className="dwf-settings-block" data-testid="workflow-setting-model-guide">
          <label className="dwf-settings-field-label" htmlFor="dwf-settings-model-guide-textarea">
            {t('settings.modelPrefs.guideTitle')}
          </label>
          <textarea
            aria-label={t('settings.modelPrefs.guideTitle')}
            className="dwf-settings-textarea"
            data-testid="workflow-setting-model-guide-input"
            disabled={saving}
            id="dwf-settings-model-guide-textarea"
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
            {(guideDraft.trim() !== '' || settings.subagentModelGuide !== '') ? (
              <Button
                disabled={saving}
                onClick={() => {
                  setGuideDraft('');
                  if (settings.subagentModelGuide !== '') {
                    void applyPatch({ subagentModelGuide: '' });
                  }
                }}
                size="sm"
                variant="ghost"
              >
                {t('settings.modelPrefs.clear')}
              </Button>
            ) : null}
            <Button
              data-testid="workflow-setting-model-guide-save"
              disabled={saving || !guideDirty}
              onClick={() => void applyPatch({ subagentModelGuide: guideDraft })}
              size="sm"
              variant="primary"
            >
              {t('settings.modelPrefs.save')}
            </Button>
          </div>
        </div>

        <div className="dwf-settings-block" data-testid="workflow-setting-model-notes">
          <div className="dwf-settings-block-head">
            <span className="dwf-settings-field-label">{t('settings.modelPrefs.notesTitle')}</span>
            {savedNoteEntries.length > 0 ? (
              <Tag tone="neutral">
                {t('settings.modelPrefs.annotatedCount', { count: savedNoteEntries.length })}
              </Tag>
            ) : null}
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
                      <Button
                        aria-label={t('settings.modelPrefs.remove')}
                        className="dwf-settings-note-remove"
                        disabled={saving}
                        icon={<IconCloseOutlineRegular size={14} />}
                        onClick={() => {
                          setNotesDraft((prev) => {
                            const next = { ...prev };
                            delete next[canonical];
                            return next;
                          });
                          saveModelNote(canonical, '');
                        }}
                        size="sm"
                        title={t('settings.modelPrefs.remove')}
                        variant="ghost"
                      />
                    </div>
                    <div className="dwf-settings-note-input-row">
                      <Input
                        aria-label={canonical}
                        className="dwf-settings-note-input"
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
                        <Button
                          disabled={saving}
                          onClick={() => saveModelNote(canonical, draftVal)}
                          size="sm"
                          variant="primary"
                        >
                          {t('settings.modelPrefs.save')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {totalCatalogModels > 0 ? (
            <>
              <Button
                aria-expanded={browseOpen}
                className="dwf-settings-browse-toggle"
                data-testid="workflow-setting-browse-models"
                onClick={() => {
                  setBrowseOpen((current) => {
                    if (current) setCatalogQuery('');
                    return !current;
                  });
                }}
                size="sm"
                variant="outline"
              >
                <span>
                  {browseOpen
                    ? t('settings.modelPrefs.hideModels')
                    : t('settings.modelPrefs.browseModels')}
                </span>
                <IconChevronDownOutlineRegular className={`dwf-select-chevron ${browseOpen ? 'is-open' : ''}`.trim()} size={14} />
              </Button>

              {browseOpen ? (
                <div className="dwf-settings-catalog" data-testid="workflow-setting-model-catalog">
                  <div className="dwf-settings-catalog-search" data-testid="workflow-setting-catalog-search">
                    <Input
                      aria-label={t('settings.model.searchPlaceholder')}
                      className={`dwf-settings-catalog-search-input ${catalogQuery ? 'has-query' : ''}`.trim()}
                      data-testid="workflow-setting-catalog-search-input"
                      icon={<IconSearchOutlineRegular size={14} />}
                      onChange={(event) => setCatalogQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape' && catalogQuery) {
                          event.preventDefault();
                          setCatalogQuery('');
                        }
                      }}
                      placeholder={t('settings.model.searchPlaceholder')}
                      role="searchbox"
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
                        <IconCloseFillRegular size={14} />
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
                              <Input
                                aria-label={canonical}
                                className="dwf-settings-note-input"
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
                                <Button
                                  disabled={saving}
                                  onClick={() => saveModelNote(canonical, draftVal)}
                                  size="sm"
                                  variant="primary"
                                >
                                  {t('settings.modelPrefs.save')}
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )) : (
                    <p className="dwf-settings-empty-hint" data-testid="workflow-setting-catalog-empty" role="status">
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
