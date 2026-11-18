import React, { useEffect, useState } from 'react';
import { Check, Shield, SlidersHorizontal } from 'lucide-react';
import { rpc } from './rpc.js';
import type {
  SubagentPermissionMode,
  WorkflowApprovalMode,
  WorkflowPluginSettings,
  WorkflowPluginSettingsPatch,
  WorkflowTriggerMode,
} from '../host/settings.js';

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

function modelOptionsFromProviders(providers: unknown): string[] {
  if (!Array.isArray(providers)) return [];
  const options: string[] = [];
  for (const provider of providers as any[]) {
    const providerId = typeof provider?.id === 'string' ? provider.id : '';
    const models = Array.isArray(provider?.models) ? provider.models : [];
    for (const model of models) {
      const modelId = typeof model?.id === 'string' ? model.id : '';
      if (providerId && modelId) options.push(`${providerId}/${modelId}`);
    }
  }
  return options;
}

export function WorkflowSettingsView({
  ctx,
  t,
  initialSettings,
  onUpdated,
}: WorkflowSettingsViewProps) {
  const [settings, setSettings] = useState<WorkflowPluginSettings>(initialSettings ?? DEFAULT_SETTINGS);
  const [modelDraft, setModelDraft] = useState(initialSettings?.defaultSubagentModel ?? '');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(!initialSettings);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (initialSettings) {
      setSettings(initialSettings);
      setModelDraft(initialSettings.defaultSubagentModel);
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
        setModelDraft(loaded.defaultSubagentModel ?? '');
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : String(cause));
        setLoading(false);
      });
    void rpc(ctx, '', 'models', {}, controller.signal)
      .then((providers: unknown) => {
        if (!controller.signal.aborted) setAvailableModels(modelOptionsFromProviders(providers));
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
      setModelDraft(next.defaultSubagentModel ?? '');
      setSavedNotice(true);
      await onUpdated?.(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      try {
        const refreshed = await rpc(ctx, '', 'settings', {});
        if (refreshed) {
          setSettings(refreshed);
          setModelDraft(refreshed.defaultSubagentModel ?? '');
        }
      } catch { /* ignore */ }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="dwf-settings" data-testid="workflow-settings-view">
      <div className="dwf-settings-head">
        <div>
          <h2><SlidersHorizontal size={16} /> {t('settings.title')}</h2>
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

      <section className="dwf-card dwf-settings-group" data-testid="workflow-setting-trigger">
        <h3>{t('settings.trigger.title')}</h3>
        <p className="dwf-settings-desc">{t('settings.trigger.description')}</p>
        <div className="dwf-settings-options" role="radiogroup" aria-label={t('settings.trigger.title')}>
          {TRIGGER_MODES.map((mode) => {
            const active = settings.triggerMode === mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`trigger-mode-${mode}`}
                data-active={active ? 'true' : 'false'}
                className={`dwf-settings-option ${active ? 'is-active' : ''}`.trim()}
                disabled={saving}
                onClick={() => void applyPatch({ triggerMode: mode })}
              >
                <span className="dwf-settings-option-title">{t(`settings.trigger.${mode}.label`)}</span>
                <span className="dwf-settings-option-desc">{t(`settings.trigger.${mode}.desc`)}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="dwf-card dwf-settings-group" data-testid="workflow-setting-approval">
        <h3>{t('settings.approval.title')}</h3>
        <p className="dwf-settings-desc">{t('settings.approval.description')}</p>
        <div className="dwf-settings-options" role="radiogroup" aria-label={t('settings.approval.title')}>
          {APPROVAL_MODES.map((mode) => {
            const active = settings.approvalMode === mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`approval-mode-${mode}`}
                data-active={active ? 'true' : 'false'}
                className={`dwf-settings-option ${active ? 'is-active' : ''}`.trim()}
                disabled={saving}
                onClick={() => void applyPatch({ approvalMode: mode })}
              >
                <span className="dwf-settings-option-title">{t(`settings.approval.${mode}.label`)}</span>
                <span className="dwf-settings-option-desc">{t(`settings.approval.${mode}.desc`)}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="dwf-card dwf-settings-group" data-testid="workflow-setting-permission">
        <h3><Shield size={14} /> {t('settings.permission.title')}</h3>
        <p className="dwf-settings-desc">{t('settings.permission.description')}</p>
        <div className="dwf-settings-options" role="radiogroup" aria-label={t('settings.permission.title')}>
          {PERMISSION_MODES.map((mode) => {
            const active = settings.defaultSubagentPermission === mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`permission-mode-${mode}`}
                data-active={active ? 'true' : 'false'}
                className={`dwf-settings-option ${active ? 'is-active' : ''}`.trim()}
                disabled={saving}
                onClick={() => void applyPatch({ defaultSubagentPermission: mode })}
              >
                <span className="dwf-settings-option-title">{t(`settings.permission.${mode}.label`)}</span>
                <span className="dwf-settings-option-desc">{t(`settings.permission.${mode}.desc`)}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="dwf-card dwf-settings-group" data-testid="workflow-setting-model">
        <h3>{t('settings.model.title')}</h3>
        <p className="dwf-settings-desc">{t('settings.model.description')}</p>
        <form
          className="dwf-settings-model-row"
          onSubmit={(event) => {
            event.preventDefault();
            void applyPatch({ defaultSubagentModel: modelDraft.trim() });
          }}
        >
          <input
            className="dwf-input"
            list="dwf-settings-model-list"
            aria-label={t('settings.model.title')}
            placeholder={t('settings.model.inherit')}
            value={modelDraft}
            disabled={saving}
            onChange={(event) => setModelDraft(event.target.value)}
          />
          <datalist id="dwf-settings-model-list">
            {availableModels.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
          <button
            className="dwf-btn dwf-btn-primary"
            type="submit"
            disabled={saving || modelDraft.trim() === settings.defaultSubagentModel}
          >
            {t('settings.apply')}
          </button>
          {settings.defaultSubagentModel !== '' && (
            <button
              className="dwf-btn"
              type="button"
              disabled={saving}
              onClick={() => {
                setModelDraft('');
                void applyPatch({ defaultSubagentModel: '' });
              }}
            >
              {t('settings.resetInherit')}
            </button>
          )}
        </form>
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
