import type { Compilation } from '../core/compile.js';
import type { ApprovalHoleView, ApprovalView, RunStatusName, RunStopReasonName } from './service-api.js';
import { normalizeSubagentPermissionMode, type SubagentPermissionMode } from './settings.js';

export type ApprovalOperation = 'create' | 'amend' | 'fill' | 'save' | 'eval' | 'resume' | 'retune' | 'answer';

export interface WorkflowRoute { provider: string; model: string; reasoningEffort?: string }

/** run 的宿主元数据（journal metadata 的形状）。 */
export interface WorkflowMeta {
  graph: unknown;
  /** 脚本逐字写下的模型名 → 结构化路由；驱动按名字查它。 */
  modelBindings: Record<string, Record<string, string>>;
  defaultRoute: WorkflowRoute;
  source?: string;
  createdAt: number;
  scriptPath?: string;
  /** 脚本正文行 → 脚本文件行的偏移（文件带 `/* zcode-workflow` 块时才非零）。 */
  scriptLineOffset?: number;
  subagentModel?: string;
  subagentPermission?: SubagentPermissionMode;
}

/** 一次 create/amend/fill 解析完成、等待审批与启动的执行事实。 */
export interface PreparedWorkflow {
  compilation: Compilation;
  args: Record<string, unknown>;
  meta: WorkflowMeta;
  name: string;
  max: number;
  defaultConcurrency: number;
  scriptPath?: string;
  holes: ApprovalHoleView[];
  /** 脚本点名的模型 → 规范串（`provider/model[$level]`）。 */
  modelBindings: Record<string, string>;
}

export interface ApprovalPolicyDecision {
  ask: boolean;
  /** 确认窗是否提供「本会话内始终允许」。Save 永远不给。 */
  allowAlways: 'session' | false;
}

export interface PredecessorFacts {
  parentSessionId?: string;
  stopReason?: RunStopReasonName;
  status?: RunStatusName;
  /** 这次修订会让子代理用上、前驱与会话都没用过的 provider（去重、字母序）。 */
  introducesProviders?: string[];
}

/**
 * 「这个前驱归本会话、且不是用户亲手停下、也不引入新 provider」——Amend/Fill 的免确认规则
 * （官方 `isAmendWorkflowOwnedPredecessor`）。三个条件缺一不可；引入新 provider 时照常问，
 * 因为全称模型名只证明写法明确，不证明用户点过名。
 */
export function isOwnedPredecessor(
  run: PredecessorFacts | undefined,
  parentSessionId: string,
  facts: { stopReason?: RunStopReasonName; introducesProviders?: string[] } = {},
): boolean {
  if (!run || run.parentSessionId !== parentSessionId) return false;
  const stopReason = facts.stopReason ?? run.stopReason;
  if (stopReason === 'user') return false;
  return (facts.introducesProviders?.length ?? 0) === 0;
}

/** 从规范串（`provider/model[$level]`）读出 provider。 */
function providerOf(canonical: string | undefined): string | undefined {
  if (!canonical) return undefined;
  const selection = canonical.split('$')[0] ?? '';
  const slash = selection.indexOf('/');
  return slash < 1 ? undefined : selection.slice(0, slash);
}

/**
 * 这次绑定表会引入哪些前驱没用过的 provider（去重、字母序）。两处（权限与确认窗）读同一份。
 */
export function introducesProviders(
  previousBindings: Record<string, string> | undefined,
  nextBindings: Record<string, string> | undefined,
): string[] {
  const before = new Set(Object.values(previousBindings ?? {}).map(providerOf).filter((value): value is string => value !== undefined));
  const introduced = new Set<string>();
  for (const canonical of Object.values(nextBindings ?? {})) {
    const provider = providerOf(canonical);
    if (provider !== undefined && !before.has(provider)) introduced.add(provider);
  }
  return [...introduced].sort();
}

/** 把一条结构化路由写成规范串。 */
export function canonicalRoute(route: WorkflowRoute | undefined): string | undefined {
  if (!route?.provider || !route.model) return undefined;
  return `${route.provider}/${route.model}${route.reasoningEffort ? `$${route.reasoningEffort}` : ''}`;
}

/**
 * Build the approval payload（官方 contract 16）：确认窗要回答的是「要不要花这笔钱跑这段
 * 代码」，所以脚本、图、留白、并发/模型与可调项全部在场；`allowAlways` 让 UI 知道该不该
 * 渲染「本会话内始终允许」（Save 恒 false）。
 *
 * 可调项按操作生成：create/amend 能改子代理模型与并发上限；save/fill/eval 只是「要不要做
 * 这件事」，`{subagent_model:false}` 明确告诉 UI 不要渲染那两个控件（不是布尔 false）。
 */
export function buildApprovalPayload(input: {
  id: string;
  createdAt: number;
  operation: string;
  name: string;
  script: string;
  graph?: unknown;
  run?: { runId: string; status?: RunStatusName; stopReason?: RunStopReasonName };
  holes?: ApprovalHoleView[];
  maxConcurrency: number;
  defaultConcurrency: number;
  subagentModel?: string;
  modelBindings?: Record<string, string>;
  allowAlways: 'session' | false;
  path?: string;
  overwrite?: boolean;
  shadowing?: ApprovalView['shadowing'];
}): ApprovalView {
  const adjustable = input.operation === 'create' || input.operation === 'amend'
    ? { subagent_model: true, concurrency_ceiling: input.defaultConcurrency }
    : { subagent_model: false };
  return {
    id: input.id,
    createdAt: input.createdAt,
    operation: input.operation,
    name: input.name,
    script: input.script,
    ...(input.graph === undefined ? {} : { graph: input.graph }),
    ...(input.run === undefined ? {} : { run: input.run }),
    holes: input.holes ?? [],
    maxConcurrency: input.maxConcurrency,
    defaultConcurrency: input.defaultConcurrency,
    ...(input.subagentModel === undefined ? {} : { subagentModel: input.subagentModel }),
    ...(input.modelBindings === undefined ? {} : { modelBindings: input.modelBindings }),
    adjustable_settings: adjustable,
    allowAlways: input.allowAlways,
    ...(input.path === undefined ? {} : { path: input.path }),
    ...(input.overwrite === undefined ? {} : { overwrite: input.overwrite }),
    ...(input.shadowing === undefined ? {} : { shadowing: input.shadowing }),
  };
}

/**
 * 每个操作要不要打断用户（官方 contract 15）：
 * - Create 必问；Save 必问且不许会话级放行；
 * - Amend/Fill 只对本会话、非用户停下、不引入新 provider 的前驱免问；
 * - Resume / retune / answer 不问；
 * - Eval 仅在编译干净且含 `world.run` 时问一次。
 */
export function needsApproval(
  operation: ApprovalOperation,
  input: unknown,
  run: PredecessorFacts | undefined,
  parentSessionId: string,
): ApprovalPolicyDecision {
  const facts = (input ?? {}) as { introducesProviders?: string[]; hasWorldRun?: boolean; compileOk?: boolean };
  switch (operation) {
    case 'create':
      return { ask: true, allowAlways: 'session' };
    case 'save':
      return { ask: true, allowAlways: false };
    case 'amend':
    case 'fill':
      return {
        ask: !isOwnedPredecessor(run, parentSessionId, {
          stopReason: run?.stopReason,
          introducesProviders: facts.introducesProviders,
        }),
        allowAlways: 'session',
      };
    case 'eval':
      return { ask: facts.compileOk === true && facts.hasWorldRun === true, allowAlways: false };
    case 'resume':
    case 'retune':
    case 'answer':
    default:
      return { ask: false, allowAlways: false };
  }
}

export interface WorkflowSettingsAdjustment {
  subagent_model?: string | null;
  max_concurrency?: number | null;
  subagent_permission?: SubagentPermissionMode | null;
}

/**
 * 确认窗里的调整：在 resolve 之前改写 prepared，此后 handler 看到的只有一份「将要生效」的值。
 * 三态与 AmendWorkflow 逐字同规：省略=不改、`null`=回默认、值=设定。
 */
export async function applyAdjustment(
  prepared: PreparedWorkflow,
  adjustment: WorkflowSettingsAdjustment,
  context: {
    resolveRoute(value: string | undefined): Promise<WorkflowRoute>;
    defaultConcurrency: number;
  },
): Promise<PreparedWorkflow> {
  const next: PreparedWorkflow = {
    ...prepared,
    meta: { ...prepared.meta, modelBindings: prepared.meta.modelBindings },
    defaultConcurrency: context.defaultConcurrency,
  };
  if (adjustment.max_concurrency !== undefined) {
    next.max = adjustment.max_concurrency === null
      ? context.defaultConcurrency
      : Math.max(1, Math.trunc(adjustment.max_concurrency));
  }
  if (adjustment.subagent_model !== undefined) {
    const route = await context.resolveRoute(adjustment.subagent_model === null ? undefined : adjustment.subagent_model);
    next.meta = { ...next.meta, defaultRoute: route };
    if (adjustment.subagent_model === null) delete next.meta.subagentModel;
    else next.meta.subagentModel = canonicalRoute(route);
  }
  if (adjustment.subagent_permission !== undefined) {
    if (adjustment.subagent_permission === null) {
      delete next.meta.subagentPermission;
    } else {
      const normalized = normalizeSubagentPermissionMode(adjustment.subagent_permission);
      if (!normalized) {
        throw new Error(`Invalid subagent_permission: ${String(adjustment.subagent_permission)}`);
      }
      next.meta = { ...next.meta, subagentPermission: normalized };
    }
  }
  return next;
}
