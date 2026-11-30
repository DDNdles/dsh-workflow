import fs from 'node:fs';
import path from 'node:path';

export type WorkflowTriggerMode = 'alwaysOn' | 'onDemand' | 'disabled';
export type WorkflowApprovalMode = 'ask' | 'alwaysAllow';
export type SubagentPermissionMode = 'inherit' | 'read-only' | 'workspace-write' | 'danger-full-access';

/** Sentinel value for `defaultSubagentModel` letting the main session LLM pick models autonomously. */
export const AUTO_SUBAGENT_MODEL = 'auto';

export function isAutoSubagentModel(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === AUTO_SUBAGENT_MODEL;
}

export function normalizeDefaultSubagentModel(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return isAutoSubagentModel(trimmed) ? AUTO_SUBAGENT_MODEL : trimmed;
}

export interface WorkflowPluginSettings {
  triggerMode: WorkflowTriggerMode;
  approvalMode: WorkflowApprovalMode;
  defaultSubagentPermission: SubagentPermissionMode;
  defaultSubagentModel: string;
  /** Optional free-form model routing guide (e.g. "Research: magpie/deepseek-v4.1-flash; Frontend: claude-opus-5.5"). */
  subagentModelGuide: string;
  /** Optional per-model custom usage descriptions keyed by `providerId/modelId` (or model id). */
  subagentModelNotes: Record<string, string>;
}

export type WorkflowPluginSettingsPatch = Partial<WorkflowPluginSettings>;

export const DEFAULT_WORKFLOW_SETTINGS: WorkflowPluginSettings = {
  triggerMode: 'alwaysOn',
  approvalMode: 'ask',
  defaultSubagentPermission: 'inherit',
  defaultSubagentModel: '',
  subagentModelGuide: '',
  subagentModelNotes: {},
};

const MAX_MODEL_GUIDE_CHARS = 4_000;
const MAX_MODEL_NOTE_CHARS = 500;
const MAX_MODEL_NOTES_COUNT = 200;

export function normalizeSubagentModelGuide(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, MAX_MODEL_GUIDE_CHARS);
}

export function normalizeSubagentModelNotes(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(value as Record<string, unknown>)) {
    if (count >= MAX_MODEL_NOTES_COUNT) break;
    if (typeof rawVal !== 'string') continue;
    const key = rawKey.trim();
    const note = rawVal.trim().slice(0, MAX_MODEL_NOTE_CHARS);
    if (!key || !note) continue;
    result[key] = note;
    count++;
  }
  return result;
}

const TRIGGER_MODES = new Set<WorkflowTriggerMode>(['alwaysOn', 'onDemand', 'disabled']);
const APPROVAL_MODES = new Set<WorkflowApprovalMode>(['ask', 'alwaysAllow']);
const SUBAGENT_PERMISSION_MODES = new Set<SubagentPermissionMode>([
  'inherit',
  'read-only',
  'workspace-write',
  'danger-full-access',
]);

export function normalizeTriggerMode(value: unknown): WorkflowTriggerMode | undefined {
  if (typeof value !== 'string') return undefined;
  return TRIGGER_MODES.has(value as WorkflowTriggerMode) ? (value as WorkflowTriggerMode) : undefined;
}

export function normalizeApprovalMode(value: unknown): WorkflowApprovalMode | undefined {
  if (typeof value !== 'string') return undefined;
  return APPROVAL_MODES.has(value as WorkflowApprovalMode) ? (value as WorkflowApprovalMode) : undefined;
}

export function normalizeSubagentPermissionMode(value: unknown): SubagentPermissionMode | undefined {
  if (typeof value !== 'string') return undefined;
  return SUBAGENT_PERMISSION_MODES.has(value as SubagentPermissionMode)
    ? (value as SubagentPermissionMode)
    : undefined;
}

export function normalizeWorkflowSettings(raw: unknown): WorkflowPluginSettings {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    triggerMode: normalizeTriggerMode(input.triggerMode) ?? DEFAULT_WORKFLOW_SETTINGS.triggerMode,
    approvalMode: normalizeApprovalMode(input.approvalMode) ?? DEFAULT_WORKFLOW_SETTINGS.approvalMode,
    defaultSubagentPermission:
      normalizeSubagentPermissionMode(input.defaultSubagentPermission)
      ?? DEFAULT_WORKFLOW_SETTINGS.defaultSubagentPermission,
    defaultSubagentModel:
      typeof input.defaultSubagentModel === 'string'
        ? normalizeDefaultSubagentModel(input.defaultSubagentModel)
        : DEFAULT_WORKFLOW_SETTINGS.defaultSubagentModel,
    subagentModelGuide: normalizeSubagentModelGuide(input.subagentModelGuide),
    subagentModelNotes: normalizeSubagentModelNotes(input.subagentModelNotes),
  };
}

export class WorkflowSettingsStore {
  readonly homeDir: string;
  readonly filePath: string | null;
  private loaded = false;
  private cache: WorkflowPluginSettings = { ...DEFAULT_WORKFLOW_SETTINGS, subagentModelNotes: {} };

  constructor(homeDir: string) {
    this.homeDir = homeDir;
    this.filePath = homeDir && homeDir !== ':memory:' ? path.join(homeDir, 'settings.json') : null;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.filePath) {
      this.cache = { ...DEFAULT_WORKFLOW_SETTINGS, subagentModelNotes: {} };
      return;
    }
    try {
      if (!fs.existsSync(this.filePath)) {
        this.cache = { ...DEFAULT_WORKFLOW_SETTINGS, subagentModelNotes: {} };
        return;
      }
      const rawText = fs.readFileSync(this.filePath, 'utf8');
      this.cache = normalizeWorkflowSettings(JSON.parse(rawText));
    } catch {
      this.cache = { ...DEFAULT_WORKFLOW_SETTINGS, subagentModelNotes: {} };
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const serialized = `${JSON.stringify(this.cache, null, 2)}\n`;
    const tmpPath = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    try {
      fs.writeFileSync(tmpPath, serialized, 'utf8');
      try {
        fs.renameSync(tmpPath, this.filePath);
      } catch {
        // Windows can reject atomic rename when destination locks transiently; fall back directly.
        fs.writeFileSync(this.filePath, serialized, 'utf8');
      }
    } finally {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Best-effort cleanup of temp file.
      }
    }
  }

  get(): WorkflowPluginSettings {
    this.ensureLoaded();
    return { ...this.cache, subagentModelNotes: { ...this.cache.subagentModelNotes } };
  }

  update(patch: WorkflowPluginSettingsPatch): WorkflowPluginSettings {
    this.ensureLoaded();
    const next: WorkflowPluginSettings = { ...this.cache, subagentModelNotes: { ...this.cache.subagentModelNotes } };
    if (patch.triggerMode !== undefined) {
      const mode = normalizeTriggerMode(patch.triggerMode);
      if (!mode) throw new Error(`Invalid triggerMode: ${String(patch.triggerMode)}`);
      next.triggerMode = mode;
    }
    if (patch.approvalMode !== undefined) {
      const mode = normalizeApprovalMode(patch.approvalMode);
      if (!mode) throw new Error(`Invalid approvalMode: ${String(patch.approvalMode)}`);
      next.approvalMode = mode;
    }
    if (patch.defaultSubagentPermission !== undefined) {
      const mode = normalizeSubagentPermissionMode(patch.defaultSubagentPermission);
      if (!mode) throw new Error(`Invalid defaultSubagentPermission: ${String(patch.defaultSubagentPermission)}`);
      next.defaultSubagentPermission = mode;
    }
    if (patch.defaultSubagentModel !== undefined) {
      if (typeof patch.defaultSubagentModel !== 'string') {
        throw new Error('defaultSubagentModel must be a string');
      }
      next.defaultSubagentModel = normalizeDefaultSubagentModel(patch.defaultSubagentModel);
    }
    if (patch.subagentModelGuide !== undefined) {
      if (typeof patch.subagentModelGuide !== 'string') {
        throw new Error('subagentModelGuide must be a string');
      }
      next.subagentModelGuide = normalizeSubagentModelGuide(patch.subagentModelGuide);
    }
    if (patch.subagentModelNotes !== undefined) {
      if (!patch.subagentModelNotes || typeof patch.subagentModelNotes !== 'object' || Array.isArray(patch.subagentModelNotes)) {
        throw new Error('subagentModelNotes must be an object');
      }
      next.subagentModelNotes = normalizeSubagentModelNotes(patch.subagentModelNotes);
    }
    this.cache = next;
    this.persist();
    return this.get();
  }
}

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

export interface SessionModelRoute {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

const SANDBOX_MODES = new Set<SandboxMode>(['read-only', 'workspace-write', 'danger-full-access']);

export function normalizeSandboxMode(value: unknown): SandboxMode | undefined {
  if (typeof value !== 'string') return undefined;
  return SANDBOX_MODES.has(value as SandboxMode) ? (value as SandboxMode) : undefined;
}

const PRESET_TO_SANDBOX: Record<string, SandboxMode> = {
  'read-only': 'read-only',
  auto: 'workspace-write',
  'danger-full-access': 'danger-full-access',
};

function lastSessionEvent(session: any, type: string): any {
  const events = session?.events;
  if (!Array.isArray(events)) return undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.type === type) return event;
  }
  return undefined;
}

export function resolveSessionSandboxMode(ctx: any, agentOrSession: any): SandboxMode {
  const session = agentOrSession?.session ?? agentOrSession;
  try {
    const override = normalizeSandboxMode(ctx?.sandboxPolicy?.overrideOf?.(session));
    if (override) return override;
  } catch { /* ignore unavailable sandboxPolicy */ }
  try {
    const current = normalizeSandboxMode(ctx?.sandbox?.current?.(session));
    if (current) return current;
  } catch { /* ignore */ }
  const modeEvent = lastSessionEvent(session, 'sandbox/mode');
  const fromEvent = normalizeSandboxMode(modeEvent?.data?.mode ?? modeEvent?.mode);
  if (fromEvent) return fromEvent;
  const presetEvent = lastSessionEvent(session, 'permission/preset');
  const presetName = presetEvent?.data?.preset ?? presetEvent?.preset;
  if (typeof presetName === 'string' && PRESET_TO_SANDBOX[presetName]) {
    return PRESET_TO_SANDBOX[presetName]!;
  }
  try {
    const resolved = normalizeSandboxMode(ctx?.sandboxPolicy?.resolve?.({ session })?.mode);
    if (resolved) return resolved;
  } catch { /* ignore */ }
  const optMode = normalizeSandboxMode(agentOrSession?.options?.sandboxMode);
  if (optMode) return optMode;
  return 'workspace-write';
}

export function resolveEffectiveSandboxMode(
  ctx: any,
  parent: any,
  ...overrides: (SubagentPermissionMode | undefined)[]
): SandboxMode {
  for (const candidate of overrides) {
    if (candidate && candidate !== 'inherit') {
      const mode = normalizeSandboxMode(candidate);
      if (mode) return mode;
    }
  }
  return resolveSessionSandboxMode(ctx, parent);
}

export function isSessionApprovalPolicyNever(ctx: any, agentOrSession: any): boolean {
  const session = agentOrSession?.session ?? agentOrSession;
  try {
    if (ctx?.approval?.effectivePolicy?.(session) === 'never') return true;
  } catch { /* ignore */ }
  let override: unknown;
  try {
    override = ctx?.approval?.overrideOf?.(session);
    if (override === 'never') return true;
  } catch { /* ignore */ }
  const policyEvent = lastSessionEvent(session, 'approval/policy');
  const eventPolicy = policyEvent?.data?.policy ?? policyEvent?.policy;
  if (eventPolicy === 'never') return true;
  if (override === undefined && eventPolicy === undefined && ctx?.approval?.config?.policy === 'never') return true;
  const presetEvent = lastSessionEvent(session, 'permission/preset');
  const preset = presetEvent?.data?.preset ?? presetEvent?.preset;
  if (preset === 'danger-full-access') return true;
  return false;
}

export function resolveSessionModelRoute(agentOrSession: any): SessionModelRoute {
  const current = typeof agentOrSession?.model?.current === 'function'
    ? agentOrSession.model.current()
    : undefined;
  if (current?.provider && current?.model) {
    return {
      provider: String(current.provider),
      model: String(current.model),
      ...(current.reasoningEffort ? { reasoningEffort: String(current.reasoningEffort) } : {}),
    };
  }
  const session = agentOrSession?.session ?? agentOrSession;
  const modelEvent = lastSessionEvent(session, 'model/selection');
  const sel = modelEvent?.data;
  if (sel?.provider && sel?.model) {
    return {
      provider: String(sel.provider),
      model: String(sel.model),
      ...(sel.reasoningEffort ? { reasoningEffort: String(sel.reasoningEffort) } : {}),
    };
  }
  const headerConfig = typeof session?.requestHeader === 'function'
    ? session.requestHeader()?.config
    : undefined;
  if (headerConfig?.provider && headerConfig?.model) {
    return {
      provider: String(headerConfig.provider),
      model: String(headerConfig.model),
      ...(headerConfig.reasoningEffort ? { reasoningEffort: String(headerConfig.reasoningEffort) } : {}),
    };
  }
  const opts = agentOrSession?.options;
  return {
    provider: opts?.provider ?? '',
    model: opts?.model ?? '',
    ...(opts?.reasoningEffort ? { reasoningEffort: String(opts.reasoningEffort) } : {}),
  };
}

