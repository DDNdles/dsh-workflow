import fs from 'node:fs/promises';
import { beforeAll, describe, expect, expectTypeOf, it } from 'vitest';
import { ARTIFACT_CAPS, ARTIFACT_ID_PATTERN } from '@zcode/dynamic-workflow';
import {
  CREATE_WORKFLOW_PARAMETERS,
  AMEND_WORKFLOW_PARAMETERS,
  FILL_WORKFLOW_HOLE_PARAMETERS,
  EVAL_WORKFLOW_SNIPPET_PARAMETERS,
  SAVE_WORKFLOW_PARAMETERS,
  WORKFLOW_TOOL_BUDGETS,
  WORKFLOW_TOOL_NAMES,
  WORKFLOW_TOOL_OUTPUT_SCHEMAS,
  WORKFLOW_TOOL_PARAMETERS,
  GET_WORKFLOW_RUN_BUDGET_BYTES,
  WORKFLOW_MODEL_BUDGET_BYTES,
} from '../src/host/tool-contracts.js';
import {
  WORKFLOW_TOOL_OUTPUT_BUDGET,
  type ApprovalPortRequest,
  type ApprovalView,
  type GetWorkflowRunHole,
  type GetWorkflowRunOutput,
  type HostApprovalOutcome,
  type RunStatusName,
  type RunStopReasonName,
  type ServiceCallOptions,
  type UiRunNode,
  type UiSnapshot,
  type WorkflowApprovalBridge,
  type WorkflowServiceApi,
} from '../src/host/service-api.js';
import { WorkflowRpcService } from '../src/host/rpc.js';
import { transformSkillBody, FACADE_START_MARKER } from '../src/host/skill-body.js';
import { parseSkill } from '../src/host/skill.js';
import {
  WORKFLOW_DEFAULT_CONCURRENCY_FLOOR,
  WORKFLOW_DEFAULT_CONCURRENCY_MAX,
  WORKFLOW_RESERVED_PARALLELISM,
  normalizeRunConcurrency,
  resolveWorkflowDefaultConcurrency,
} from '../src/core/concurrency.js';
import { assertSupportedJsonSchema } from './helpers/fixtures.js';
import en from '../locale/en.json' with { type: 'json' };
import zh from '../locale/zh.json' with { type: 'json' };

type Json = Record<string, unknown>;

/** UI RPC 的命名端点（`call` 是兼容包装，不在契约列表里）。 */
const RPC_ENDPOINTS = [
  'list', 'get', 'wait', 'approve', 'create', 'runSaved', 'stop', 'resume', 'amend', 'fill',
  'answer', 'saved', 'savedGet', 'save', 'delete', 'models', 'artifact', 'transcript', 'reports',
  'approvalPreview', 'subscribe', 'unsubscribe', 'settings', 'updateSettings', 'configureRun', 'configureActor',
] as const;

/** ApprovalView 的字段全集（含 Save 的 path/overwrite/shadowing）。 */
const APPROVAL_FIELDS = [
  'id', 'createdAt', 'operation', 'name', 'script', 'graph', 'run', 'holes',
  'maxConcurrency', 'defaultConcurrency', 'subagentModel', 'modelBindings',
  'path', 'overwrite', 'shadowing', 'adjustable_settings', 'allowAlways',
];

/** UiSnapshot 在工具投影之外增加的 UI-only 字段。 */
const UI_SNAPSHOT_FIELDS = ['actors', 'nodes', 'events', 'questions', 'holes', 'meta', 'scriptHash', 'scriptText'];

/** 官方 GetWorkflowRunHole 的 strict 字段；prompt/draftPath/line 只属于 UiHole。 */
const HOLE_FIELDS = ['siteId', 'ordinal', 'name', 'type', 'state', 'since', 'filledAt', 'filledBy'];

const SNAPSHOT_URL = new URL('../specs/parity.json', import.meta.url);

/**
 * `PARITY_UPDATE=1` 时把新键合并进快照：先读现有 JSON 再 spread，`tools`/`toolFields`/
 * `artifactCaps` 等既有键原样保留。普通运行只读（check-parity 会核对文件哈希未变）。
 */
async function updateSnapshot(): Promise<void> {
  if (process.env.PARITY_UPDATE !== '1') return;
  let current: Json = {};
  try {
    current = JSON.parse(await fs.readFile(SNAPSHOT_URL, 'utf8')) as Json;
  } catch (error: any) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const next = {
    ...current,
    approvalFields: APPROVAL_FIELDS,
    uiSnapshotFields: UI_SNAPSHOT_FIELDS,
    holeFields: HOLE_FIELDS,
    rpcEndpoints: [...RPC_ENDPOINTS],
  };
  await fs.writeFile(SNAPSHOT_URL, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
}

beforeAll(updateSnapshot);

const asRecord = (value: unknown, label: string): Json => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Json;
};

const propertiesOf = (schema: unknown, label: string): Json =>
  asRecord(asRecord(schema, label).properties, `${label}.properties`);

const requiredOf = (schema: unknown, label: string): string[] => {
  const record = asRecord(schema, label);
  if (!Object.hasOwn(record, 'required')) return [];
  const required = record.required;
  if (!Array.isArray(required) || required.some(entry => typeof entry !== 'string')) throw new Error(`${label}.required must be strings`);
  return required as string[];
};

function flattenKeys(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [prefix];
  const keys: string[] = [];
  for (const [key, child] of Object.entries(value as Json)) {
    keys.push(...flattenKeys(child, prefix === '' ? key : `${prefix}.${key}`));
  }
  return keys.sort();
}

describe('model-facing tool contract parity', () => {
  it('exposes exactly the ten official workflow tools', () => {
    expect([...WORKFLOW_TOOL_NAMES].sort()).toEqual([
      'AmendWorkflow', 'CreateWorkflow', 'EvalWorkflowSnippet', 'FillWorkflowHole', 'GetWorkflowRun',
      'ListSavedWorkflows', 'ListWorkflowRuns', 'ResolveWorkflowQuestion', 'ResumeWorkflowRun', 'SaveWorkflow',
    ]);
    expect(Object.keys(WORKFLOW_TOOL_PARAMETERS).sort()).toEqual([...WORKFLOW_TOOL_NAMES].sort());
    expect(Object.keys(WORKFLOW_TOOL_OUTPUT_SCHEMAS).sort()).toEqual([...WORKFLOW_TOOL_NAMES].sort());
    // StopWorkflowRun / GetWorkflowRunRoster 只保留为 UI RPC，不在模型面。
    expect(WORKFLOW_TOOL_NAMES).not.toContain('StopWorkflowRun' as never);
    expect(WORKFLOW_TOOL_NAMES).not.toContain('GetWorkflowRunRoster' as never);
  });

  it('accepts every hand-written parameter and output schema in the dsh subset', () => {
    for (const name of WORKFLOW_TOOL_NAMES) {
      expect(() => assertSupportedJsonSchema(WORKFLOW_TOOL_PARAMETERS[name]), `${name} parameters`).not.toThrow();
      expect(() => assertSupportedJsonSchema(WORKFLOW_TOOL_OUTPUT_SCHEMAS[name]), `${name} output`).not.toThrow();
    }
  });

  it('keeps Fill on run_id + hole_id with exactly one of script|path', () => {
    const properties = propertiesOf(FILL_WORKFLOW_HOLE_PARAMETERS, 'Fill');
    expect(Object.keys(properties).sort()).toEqual(['hole_id', 'path', 'run_id', 'script']);
    expect(requiredOf(FILL_WORKFLOW_HOLE_PARAMETERS, 'Fill').sort()).toEqual(['hole_id', 'run_id']);
    expect(properties.hole_id).toMatchObject({ type: 'string' });
    expect(properties.script).toMatchObject({ type: 'string' });
    expect(properties.path).toMatchObject({ type: 'string' });
    const output = propertiesOf(WORKFLOW_TOOL_OUTPUT_SCHEMAS.FillWorkflowHole, 'Fill output');
    expect(requiredOf(output.fill, 'Fill output fill').sort()).toEqual(['name', 'siteId']);
    expect(propertiesOf(output.fill, 'Fill output fill')).toMatchObject({
      siteId: { type: 'string' },
      name: { type: 'string' },
      draftPath: { type: 'string' },
      line: { type: 'integer' },
    });
  });

  it('keeps Eval on code|path + timeoutMs with the official wall clock bounds', () => {
    const properties = propertiesOf(EVAL_WORKFLOW_SNIPPET_PARAMETERS, 'Eval');
    expect(Object.keys(properties).sort()).toEqual(['code', 'path', 'timeoutMs']);
    expect(requiredOf(EVAL_WORKFLOW_SNIPPET_PARAMETERS, 'Eval')).toEqual([]);
    expect(properties.timeoutMs).toMatchObject({ type: 'integer', default: 60_000 });
    const output = WORKFLOW_TOOL_OUTPUT_SCHEMAS.EvalWorkflowSnippet;
    expect(requiredOf(output, 'Eval output').sort()).toEqual(['diagnostics', 'durationMs', 'logs', 'ok', 'response']);
    const outputProperties = propertiesOf(output, 'Eval output');
    expect(outputProperties.logs).toMatchObject({ type: 'array', items: { type: 'string' } });
    expect(outputProperties.diagnostics).toMatchObject({ type: 'array' });
  });

  it('keeps Save on script|script_path with a required scope and no model overwrite knob', () => {
    const properties = propertiesOf(SAVE_WORKFLOW_PARAMETERS, 'Save');
    expect(Object.keys(properties).sort()).toEqual([
      'args', 'description', 'name', 'run_id', 'scope', 'script', 'script_path', 'whenToUse',
    ]);
    expect(requiredOf(SAVE_WORKFLOW_PARAMETERS, 'Save').sort()).toEqual(['description', 'name', 'scope']);
    expect(properties).not.toHaveProperty('overwrite');
    expect(properties.scope).toMatchObject({ type: 'string', enum: ['project', 'global'] });
    const output = propertiesOf(WORKFLOW_TOOL_OUTPUT_SCHEMAS.SaveWorkflow, 'Save output');
    expect(Object.keys(output).sort()).toEqual([
      'diagnostics', 'name', 'ok', 'overwritten', 'path', 'response', 'scope', 'truncated',
    ]);
    expect(requiredOf(WORKFLOW_TOOL_OUTPUT_SCHEMAS.SaveWorkflow, 'Save output').sort()).toEqual([
      'diagnostics', 'name', 'ok', 'path', 'response', 'scope',
    ]);
  });

  it('keeps Create on exactly one of script|saved|path and Amend on script|path', () => {
    const create = propertiesOf(CREATE_WORKFLOW_PARAMETERS, 'Create');
    expect(Object.keys(create).sort()).toEqual([
      'args', 'max_concurrency', 'name', 'path', 'saved', 'script', 'subagent_model',
    ]);
    expect(requiredOf(CREATE_WORKFLOW_PARAMETERS, 'Create')).toEqual([]);
    expect(propertiesOf(create.saved, 'Create saved').name).toMatchObject({ type: 'string' });
    const amend = propertiesOf(AMEND_WORKFLOW_PARAMETERS, 'Amend');
    expect(Object.keys(amend).sort()).toEqual([
      'max_concurrency', 'name', 'path', 'run_id', 'script', 'subagent_model',
    ]);
    expect(requiredOf(AMEND_WORKFLOW_PARAMETERS, 'Amend')).toEqual(['run_id']);
    // 两个设置都是三态：省略 / null / 值。
    expect(amend.max_concurrency).toMatchObject({ oneOf: [{ type: 'integer' }, { type: 'null' }] });
    expect(amend.subagent_model).toMatchObject({ oneOf: [{ type: 'string' }, { type: 'null' }] });
  });

  it('matches the contract enums on run status, stop reason and artifact kind', () => {
    const list = WORKFLOW_TOOL_OUTPUT_SCHEMAS.ListWorkflowRuns;
    const row = propertiesOf(asRecord(propertiesOf(list, 'List').runs, 'List runs').items, 'List row');
    expect(row.status).toMatchObject({ type: 'string', enum: ['completed', 'errored', 'pending', 'running', 'stopped'] });
    expect(row.stopReason).toMatchObject({ type: 'string', enum: ['user', 'model', 'provider', 'interrupted', 'superseded'] });
    expect(row.labelSource).toMatchObject({ type: 'string', enum: ['name', 'script'] });
    const get = propertiesOf(WORKFLOW_TOOL_OUTPUT_SCHEMAS.GetWorkflowRun, 'Get');
    const artifact = propertiesOf(asRecord(get.artifacts, 'Get artifacts').items, 'Get artifact');
    expect(artifact.kind).toMatchObject({ enum: ['file', 'markdown', 'chart', 'table', 'metrics', 'board'] });
    const hole = propertiesOf(asRecord(get.holes, 'Get holes').items, 'Get hole');
    expect(hole.state).toMatchObject({ enum: ['waiting', 'filled'] });
    const subagent = propertiesOf(asRecord(get.subagents, 'Get subagents').items, 'Get subagent');
    expect(subagent.state).toMatchObject({ enum: ['idle', 'executing', 'waiting', 'parked', 'done', 'failed', 'unfinished'] });
    const phase = propertiesOf(asRecord(get.phases, 'Get phases').items, 'Get phase');
    expect(phase.state).toMatchObject({ enum: ['done', 'current', 'ahead', 'unfinished'] });
  });

  it('keeps GetWorkflowRun required fields and the provider-stop sub-shape', () => {
    const get = WORKFLOW_TOOL_OUTPUT_SCHEMAS.GetWorkflowRun;
    expect(requiredOf(get, 'Get').sort()).toEqual([
      'actors', 'createdAt', 'generatedAt', 'health', 'label', 'labelSource', 'logTail',
      'ownedByThisSession', 'runId', 'status', 'subagents', 'summary', 'updatedAt', 'usage',
    ]);
    const usage = propertiesOf(asRecord(propertiesOf(get, 'Get').usage, 'Get usage'), 'Get usage');
    expect(requiredOf(asRecord(propertiesOf(get, 'Get').usage, 'Get usage'), 'Get usage').sort()).toEqual([
      'nodesCompleted', 'nodesFailed', 'nodesObserved', 'nodesRunning', 'spentTokens',
    ]);
    expect(Object.keys(usage).sort()).toEqual(['nodesCompleted', 'nodesFailed', 'nodesObserved', 'nodesRunning', 'spentTokens']);
    const error = propertiesOf(asRecord(propertiesOf(get, 'Get').error, 'Get error'), 'Get error');
    const providerStop = propertiesOf(error.providerStop, 'providerStop');
    expect(providerStop.kind).toMatchObject({ enum: ['auth', 'not_configured', 'model_unavailable', 'invalid_request', 'quota', 'other'] });
    for (const field of ['providerId', 'providerLabel', 'modelId', 'providerCode', 'subagent', 'subagentName', 'phase', 'rawMessage', 'resetAt']) {
      expect(providerStop, field).toHaveProperty(field);
    }
  });

  it('matches the artifact caps the World enforces', () => {
    expect(ARTIFACT_CAPS).toMatchObject({
      maxFileBytes: 20 * 1024 * 1024,
      maxMarkdownBytes: 256 * 1024,
      maxArtifactsPerRun: 32,
      maxTitleLength: 120,
      maxDescriptionLength: 500,
      maxIdLength: 64,
    });
    expect(ARTIFACT_ID_PATTERN.test('throughput-1')).toBe(true);
    expect(ARTIFACT_ID_PATTERN.test('has space')).toBe(false);
  });
});

describe('skill projection parity', () => {
  it('rewrites .zcode paths to .dsh and keeps one facade', async () => {
    const source = await fs.readFile(new URL('../skills/dynamic-workflows/SKILL.md', import.meta.url), 'utf8');
    const parsed = parseSkill(source);
    const transformed = transformSkillBody(parsed.body);
    expect(transformed).not.toContain('.zcode/');
    expect(transformed).toContain('.dsh/workflow-drafts');
    expect(transformed).toContain('.dsh/workflows');
    expect(transformed.split(FACADE_START_MARKER).length - 1).toBe(1);
    // when_to_use 是上游 frontmatter 的键名（SKILL.md:4），必须保留给技能注册与工具描述；
    // 它在正文之外，注册时由 index.ts 以 `## When to use` 段前置，不在 transformSkillBody 里。
    expect(parsed.whenToUse).toContain('CreateWorkflow');
    expect(source).toContain(`when_to_use: "${parsed.whenToUse!}"`);
  });

  it('only appends a facade when the body does not already carry one', () => {
    const withMarker = `# body\n${FACADE_START_MARKER}\n...\n`;
    expect(transformSkillBody(withMarker)).toBe(withMarker);
    const bare = '# body\n';
    const projected = transformSkillBody(bare);
    expect(projected.split(FACADE_START_MARKER).length - 1).toBe(0);
    expect(projected).toContain('DSH host facade');
  });
});

describe('locale parity', () => {
  it('keeps en and zh key sets identical', () => {
    expect(flattenKeys(zh)).toEqual(flattenKeys(en));
  });

  it('uses the contract status vocabulary', () => {
    const status = asRecord((en as Json).status, 'en.status');
    for (const name of ['pending', 'running', 'completed', 'errored', 'stopped']) expect(status, name).toHaveProperty(name);
    for (const removed of ['failed', 'error', 'accepted']) expect(status, removed).not.toHaveProperty(removed);
    expect(Object.keys(asRecord((zh as Json).status, 'zh.status')).sort()).toEqual(Object.keys(status).sort());
  });

  it('gives every stop reason a label in both locales', () => {
    const reasons = ['user', 'model', 'provider', 'interrupted', 'superseded'];
    for (const locale of [en, zh] as Json[]) {
      const stopReason = asRecord(asRecord(locale.run, 'run').stopReason, 'run.stopReason');
      expect(Object.keys(stopReason).sort()).toEqual([...reasons].sort());
    }
  });
});

describe('default concurrency and output budgets', () => {
  it('derives the official default from available parallelism', () => {
    expect(resolveWorkflowDefaultConcurrency(() => 8)).toBe(6);
    expect(resolveWorkflowDefaultConcurrency(() => 4)).toBe(4);
    expect(resolveWorkflowDefaultConcurrency(() => 32)).toBe(16);
    expect(WORKFLOW_DEFAULT_CONCURRENCY_FLOOR).toBe(4);
    expect(WORKFLOW_DEFAULT_CONCURRENCY_MAX).toBe(16);
    expect(WORKFLOW_RESERVED_PARALLELISM).toBe(2);
  });

  it('normalizes the amend three-state concurrency', () => {
    expect(normalizeRunConcurrency(undefined, 6)).toBeUndefined();
    expect(normalizeRunConcurrency(null, 6)).toBe(6);
    expect(normalizeRunConcurrency(3.9, 6)).toBe(3);
    expect(normalizeRunConcurrency(40, 6)).toBe(40);
    expect(normalizeRunConcurrency(0, 6)).toBe(1);
  });

  it('keeps per-tool budgets consistent between contracts and service-api', () => {
    expect(WORKFLOW_MODEL_BUDGET_BYTES).toBe(24_000);
    expect(GET_WORKFLOW_RUN_BUDGET_BYTES).toBe(400_000);
    expect(WORKFLOW_TOOL_OUTPUT_BUDGET).toEqual({ default: 24_000, get: 400_000 });
    for (const name of WORKFLOW_TOOL_NAMES) {
      const expected = name === 'GetWorkflowRun' ? GET_WORKFLOW_RUN_BUDGET_BYTES : WORKFLOW_MODEL_BUDGET_BYTES;
      expect(WORKFLOW_TOOL_BUDGETS[name], name).toBe(expected);
    }
  });
});

// ————————————————————————— 审批 / UI snapshot / 枚举的契约冻结 —————————————————————————

describe('approval and UI projection parity', () => {
  it('freezes the ApprovalView fields, including the Save payload', () => {
    expectTypeOf<ApprovalView>().toHaveProperty('operation');
    expectTypeOf<ApprovalView>().toHaveProperty('allowAlways');
    expectTypeOf<ApprovalView>().toHaveProperty('adjustable_settings');
    expectTypeOf<ApprovalView>().toHaveProperty('path');
    expectTypeOf<ApprovalView>().toHaveProperty('overwrite');
    expectTypeOf<ApprovalView>().toHaveProperty('shadowing');
    expectTypeOf<ApprovalView['allowAlways']>().toEqualTypeOf<'session' | false>();
    expectTypeOf<ApprovalView['adjustable_settings']>().toEqualTypeOf<{
      subagent_model: boolean;
      concurrency_ceiling?: number;
    }>();
    expectTypeOf<ApprovalView['path']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<ApprovalView['overwrite']>().toEqualTypeOf<boolean | undefined>();
    // 官方的 `shadowing` 是枚举，不是对象：`hides_global` / `hidden_by_project`。
    expectTypeOf<ApprovalView['shadowing']>().toEqualTypeOf<'hides_global' | 'hidden_by_project' | undefined>();

    const sample: ApprovalView = {
      id: 'dwfapproval-1',
      createdAt: 1,
      operation: 'save',
      name: 'review',
      script: 'return 1;',
      graph: { phases: [] },
      run: { runId: 'dwfrun-1', status: 'running', stopReason: 'user' },
      holes: [{ siteId: 'hole#1', name: 'pick one', type: 'string', state: 'waiting', since: 1 }],
      maxConcurrency: 4,
      defaultConcurrency: 4,
      subagentModel: 'test/model',
      modelBindings: { '@default': 'test/model' },
      path: '.dsh/workflows/review.dwf.ts',
      overwrite: false,
      shadowing: 'hides_global',
      adjustable_settings: { subagent_model: false },
      allowAlways: false,
    };
    expect(Object.keys(sample).sort()).toEqual([...APPROVAL_FIELDS].sort());
    expect(sample.adjustable_settings).toEqual({ subagent_model: false });
  });

  it('keeps UiSnapshot holes UI-only and the tool Get strict', () => {
    expectTypeOf<UiSnapshot>().toHaveProperty('scriptText');
    expectTypeOf<UiSnapshot>().toHaveProperty('holes');
    expectTypeOf<UiSnapshot['scriptText']>().toEqualTypeOf<string | undefined>();
    const uiHole = null as unknown as NonNullable<UiSnapshot['holes']>[number];
    expectTypeOf(uiHole).toHaveProperty('prompt');
    expectTypeOf(uiHole).toHaveProperty('draftPath');
    expectTypeOf(uiHole).toHaveProperty('line');
    expectTypeOf<UiSnapshot['questions'][number]>().toMatchTypeOf<{
      qid: string;
      actorSiteId: string;
      actorOrdinal: number;
      live: boolean;
    }>();
    expectTypeOf<GetWorkflowRunOutput>().not.toHaveProperty('scriptText');
    expectTypeOf<GetWorkflowRunOutput>().not.toHaveProperty('approvals');
    expectTypeOf<keyof GetWorkflowRunHole>().toEqualTypeOf<
      'siteId' | 'ordinal' | 'name' | 'type' | 'state' | 'since' | 'filledAt' | 'filledBy'
    >();
  });

  it('freezes the four-value host approval outcome and the required bridge', () => {
    expectTypeOf<HostApprovalOutcome>().toEqualTypeOf<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>();
    expectTypeOf<ReturnType<WorkflowApprovalBridge['presentApprovalRequest']>>().toEqualTypeOf<Promise<HostApprovalOutcome>>();
    expectTypeOf<Parameters<WorkflowApprovalBridge['presentApprovalRequest']>[0]>().toEqualTypeOf<ApprovalPortRequest>();
    expectTypeOf<ReturnType<WorkflowApprovalBridge['hasPanelSubscribers']>>().toEqualTypeOf<boolean>();
    // 模型面的每个动作都接受 ServiceCallOptions（snippet 的第四参曾经漏过）。
    expectTypeOf<Parameters<WorkflowServiceApi['snippet']>[3]>().toEqualTypeOf<ServiceCallOptions | undefined>();
    expectTypeOf<Parameters<WorkflowServiceApi['fill']>[3]>().toEqualTypeOf<ServiceCallOptions | undefined>();
    expectTypeOf<Parameters<WorkflowServiceApi['create']>[3]>().toEqualTypeOf<ServiceCallOptions | undefined>();
    expectTypeOf<Parameters<WorkflowServiceApi['amend']>[3]>().toEqualTypeOf<ServiceCallOptions | undefined>();
    expectTypeOf<Parameters<WorkflowServiceApi['save']>[3]>().toEqualTypeOf<ServiceCallOptions | undefined>();
    expectTypeOf<Parameters<WorkflowServiceApi['resume']>[3]>().toEqualTypeOf<ServiceCallOptions | undefined>();
  });

  it('matches the run status, stop reason, node phase and outcome enums', () => {
    expectTypeOf<RunStatusName>().toEqualTypeOf<'pending' | 'running' | 'completed' | 'errored' | 'stopped'>();
    expectTypeOf<RunStopReasonName>().toEqualTypeOf<'user' | 'model' | 'provider' | 'interrupted' | 'superseded'>();
    expectTypeOf<UiRunNode['phase']>().toEqualTypeOf<
      'queued' | 'dispatched' | 'executing' | 'waiting' | 'repairing' | 'nudged' | 'settled'
    >();
    expectTypeOf<NonNullable<UiRunNode['outcome']>>().toEqualTypeOf<'ok' | 'failed' | 'cancelled'>();
    const list = WORKFLOW_TOOL_OUTPUT_SCHEMAS.ListWorkflowRuns;
    const row = propertiesOf(asRecord(propertiesOf(list, 'List').runs, 'List runs').items, 'List row');
    expect(Object.keys(row).sort()).toEqual([
      'createdAt', 'label', 'labelSource', 'ownedByThisSession', 'possiblyInterrupted',
      'resumedFrom', 'runId', 'spentTokens', 'status', 'stopReason', 'supersededBy', 'updatedAt',
    ]);
  });

  it('keeps GetWorkflowRun fields and strips the UI-only surface', () => {
    const get = propertiesOf(WORKFLOW_TOOL_OUTPUT_SCHEMAS.GetWorkflowRun, 'Get');
    for (const field of [
      'runId', 'label', 'labelSource', 'status', 'stopReason', 'resumedFrom', 'supersededBy',
      'ownedByThisSession', 'possiblyInterrupted', 'createdAt', 'updatedAt', 'summary',
      'generatedAt', 'usage', 'maxConcurrency', 'subagentModel', 'modelBindings', 'scriptPath', 'actors',
      'logTail', 'phases', 'subagents', 'health', 'result', 'error', 'pendingQuestions', 'holes', 'artifacts',
    ]) {
      expect(get, field).toHaveProperty(field);
    }
    expect(get).not.toHaveProperty('scriptText');
    expect(get).not.toHaveProperty('approvals');
    // 官方 GetWorkflowRunOutputSchema 由 WorkflowRunSummarySchema.extend 组成，顶层没有
    // spentTokens（它只在 usage 内）；本地投影也从不发这个字段。
    expect(get).not.toHaveProperty('spentTokens');
    const holeProperties = propertiesOf(asRecord(get.holes, 'Get holes').items, 'Get hole');
    expect(Object.keys(holeProperties).sort()).toEqual([...HOLE_FIELDS].sort());
  });

  it('exposes every UI RPC endpoint as its own Remote method', () => {
    const methods = Object.getOwnPropertyNames(WorkflowRpcService.prototype)
      .filter(name => name !== 'constructor' && name !== 'invoke')
      .sort();
    expect(methods).toEqual(['call', ...RPC_ENDPOINTS].sort());
  });
});

describe('checked-in contract snapshot', () => {
  it('merges the new keys without dropping the existing ones', async () => {
    const snapshot = JSON.parse(await fs.readFile(SNAPSHOT_URL, 'utf8')) as Json;
    expect(snapshot.approvalFields).toEqual(APPROVAL_FIELDS);
    expect(snapshot.uiSnapshotFields).toEqual(UI_SNAPSHOT_FIELDS);
    expect(snapshot.holeFields).toEqual(HOLE_FIELDS);
    // 既有键必须原样保留：--update 只合并，不重写整份快照。
    expect(snapshot.tools).toEqual([...WORKFLOW_TOOL_NAMES]);
    expect(asRecord(snapshot.toolFields, 'toolFields')).toHaveProperty('CreateWorkflow');
    expect(asRecord(snapshot.artifactCaps, 'artifactCaps')).toMatchObject({ maxFileBytes: 20 * 1024 * 1024 });
    expect(snapshot.rpcEndpoints).toEqual([...RPC_ENDPOINTS]);
    expect(snapshot.runStatuses).toEqual(['pending', 'running', 'completed', 'errored', 'stopped']);
    expect(snapshot.stopReasons).toEqual(['user', 'model', 'provider', 'interrupted', 'superseded']);
  });
});
