import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  CircleOff,
  Lock,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Zap,
} from 'lucide-react';
import { rpc } from './rpc.js';
import { WorkflowModelSelect, loadModelCatalog, type ModelProviderGroup } from './model-select.js';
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
  const [settings, setSettings] = useState<WorkflowPluginSettings>(initialSettings ?? DEFAULT_SETTINGS);
  const [modelGroups, setModelGroups] = useState<ModelProviderGroup[]>([]);
  const [loading, setLoading] = useState(!initialSettings);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (initialSettings) {
      setSettings(initialSettings);
      setLoading(false);
    }
  }, [
    initialSettings?.triggerMode,
    initialSettings?.approvalMode,
    initialSettings?.defaultSubagentPermission,
    initialSettings?.defaultSubagentModel,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    void rpc(ctx, '', 'settings', {}, controller.signal)
      .then((loaded: WorkflowPluginSettings) => {
        if (controller.signal.aborted || !loaded) return;
        setSettings(loaded);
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
    const optimistic = { ...settings, ...patch };
    setSettings(optimistic);
    try {
      const next: WorkflowPluginSettings = await rpc(ctx, '', 'updateSettings', patch as Record<string, unknown>);
      setSettings(next);
      setSavedNotice(true);
      await onUpdated?.(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      try {
        const refreshed = await rpc(ctx, '', 'settings', {});
        if (refreshed) {
          setSettings(refreshed);
        }
      } catch { /* ignore */ }
    } finally {
      setSaving(false);
    }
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
      <div className="dwf-settings-head">
        <div>
          <h2>{t('settings.title')}</h2>
          <p className="dwf-settings-subtitle">{t('settings.subtitle')}</p>
        </div>
        {savedNotice && (
          <span className="dwf-status" data-state="completed" data-testid="workflow-settings-saved" role="status" aria-live="polite">
            <Check size={13} />
            {t('settings.saved')}
          </span>
        )}
      </div>

      {loading && <div className="dwf-message">{t('loading')}</div>}
      {error && <div className="dwf-message" data-kind="error" role="alert">{error}</div>}

      <section className="dwf-settings-card" aria-label={t('settings.title')}>
        <SettingsRow
          testId="workflow-setting-trigger"
          label={t('settings.trigger.title')}
          description={t('settings.trigger.description')}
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
          description={t('settings.approval.description')}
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
          description={t('settings.permission.description')}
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
          description={t('settings.model.description')}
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
              testId="workflow-setting-model-select"
              value={settings.defaultSubagentModel}
            />
          }
        />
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
