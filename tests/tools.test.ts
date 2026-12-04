import fs from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { FACADE_DTS } from '@zcode/dynamic-workflow';
import { WORKFLOW_COMMAND_BODY, WORKFLOW_COMMAND_USAGE } from '../src/host/command.js';
import { parseSkill } from '../src/host/skill.js';
import { transformSkillBody } from '../src/host/skill-body.js';
import {
  GET_WORKFLOW_RUN_BUDGET_BYTES,
  LIST_MODELS_TOOL_DESCRIPTION,
  LIST_MODELS_TOOL_NAME,
  LIST_MODELS_TOOL_OUTPUT_SCHEMA,
  LIST_MODELS_TOOL_PARAMETERS,
  WORKFLOW_MODEL_BUDGET_BYTES,
  WORKFLOW_MODELS_TOOL_OUTPUT_SCHEMA,
  WORKFLOW_MODELS_TOOL_PARAMETERS,
  WORKFLOW_TOOL_BUDGETS,
  WORKFLOW_TOOL_DESCRIPTIONS,
  WORKFLOW_TOOL_NAMES,
  WORKFLOW_TOOL_OUTPUT_SCHEMAS,
  WORKFLOW_TOOL_PARAMETERS,
  applyListModelsBudget,
  applyToolBudget,
  formatListModelsOutput,
  formatToolOutput,
  truncateToBudget,
  type WorkflowToolName,
} from '../src/host/tool-contracts.js';

// dsh-tools 的 assertSupportedJsonSchema 复刻（lib/shared-DTdn5dXO.js:177-340）。它只接受
// type/oneOf/properties/required/additionalProperties/items/enum/const 与四个注解键；任何
// minimum/maxLength/format 都会让注册在真实宿主上失败，因此这里必须逐条挡住。
const CONSTRAINT_KEYS = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const']);
const ANNOTATION_KEYS = new Set(['description', 'title', 'default', 'examples']);
const SCHEMA_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const ONE_OF_SIBLINGS = ['properties', 'required', 'additionalProperties', 'items', 'enum', 'const'];

function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertSupportedJsonSchema(schema: unknown, path = 'schema', violations: string[] = []): void {
  const tasks: Array<{ node: unknown; path: string }> = [{ node: schema, path }];
  while (tasks.length > 0) {
    const task = tasks.pop()!;
    const node = task.node;
    if (!isRecord(node)) {
      violations.push(`${task.path} must be a schema object`);
      continue;
    }
    for (const key of Object.keys(node)) {
      if (CONSTRAINT_KEYS.has(key)) continue;
      if (ANNOTATION_KEYS.has(key)) {
        try {
          JSON.stringify(node[key]);
        } catch {
          violations.push(`${task.path}.${key} annotation must be lossless JSON data`);
        }
        continue;
      }
      violations.push(`${task.path}.${key} is not a supported keyword`);
    }
    if (Object.hasOwn(node, 'description') && typeof node.description !== 'string') {
      violations.push(`${task.path}.description must be a string`);
    }
    if (Object.hasOwn(node, 'title') && typeof node.title !== 'string') {
      violations.push(`${task.path}.title must be a string`);
    }
    const hasType = Object.hasOwn(node, 'type');
    const hasOneOf = Object.hasOwn(node, 'oneOf');
    if (hasType && hasOneOf) {
      violations.push(`${task.path} cannot declare both type and oneOf`);
      continue;
    }
    if (!hasType && !hasOneOf) {
      for (const key of ONE_OF_SIBLINGS) {
        if (Object.hasOwn(node, key)) violations.push(`${task.path}.${key} requires type or oneOf`);
      }
      continue;
    }
    if (hasOneOf) {
      for (const key of ONE_OF_SIBLINGS) {
        if (Object.hasOwn(node, key)) violations.push(`${task.path}.${key} is not supported beside oneOf`);
      }
      if (!Array.isArray(node.oneOf) || node.oneOf.length < 2) {
        violations.push(`${task.path}.oneOf must be an array of at least two schemas`);
      } else {
        for (let index = node.oneOf.length - 1; index >= 0; index--) {
          tasks.push({ node: node.oneOf[index], path: `${task.path}.oneOf[${index}]` });
        }
      }
      continue;
    }
    const type = node.type;
    if (typeof type !== 'string' || !SCHEMA_TYPES.has(type)) {
      violations.push(`${task.path}.type must be a single supported type`);
      continue;
    }
    const allowedFor = (key: string) => key === 'properties' || key === 'required' || key === 'additionalProperties'
      ? type === 'object'
      : key === 'items'
        ? type === 'array'
        : ['string', 'number', 'integer', 'boolean', 'null'].includes(type);
    for (const key of ['properties', 'required', 'additionalProperties', 'items', 'enum', 'const']) {
      if (Object.hasOwn(node, key) && !allowedFor(key)) {
        violations.push(`${task.path}.${key} is not supported on type "${type}"`);
      }
    }
    if (type === 'object') {
      if (Object.hasOwn(node, 'properties')) {
        if (!isRecord(node.properties)) violations.push(`${task.path}.properties must be an object of schemas`);
        else {
          const entries = Object.entries(node.properties);
          for (let index = entries.length - 1; index >= 0; index--) {
            tasks.push({ node: entries[index][1], path: `${task.path}.properties.${entries[index][0]}` });
          }
        }
      }
      if (Object.hasOwn(node, 'required')) {
        if (!Array.isArray(node.required) || node.required.some((entry: unknown) => typeof entry !== 'string')) {
          violations.push(`${task.path}.required must be an array of strings`);
        } else if (isRecord(node.properties)) {
          for (const key of node.required) {
            if (!Object.hasOwn(node.properties, key)) violations.push(`${task.path}.required names "${key}" which is not in properties`);
          }
        }
      }
      if (Object.hasOwn(node, 'additionalProperties') && typeof node.additionalProperties !== 'boolean') {
        violations.push(`${task.path}.additionalProperties must be a boolean`);
      }
    }
    if (type === 'array' && Object.hasOwn(node, 'items')) {
      tasks.push({ node: node.items, path: `${task.path}.items` });
    }
    if (['string', 'number', 'integer', 'boolean', 'null'].includes(type)) {
      if (Object.hasOwn(node, 'enum')) {
        if (!Array.isArray(node.enum) || node.enum.length === 0) violations.push(`${task.path}.enum must be a non-empty array`);
      }
      if (Object.hasOwn(node, 'const') && typeof node.const !== type && !(type === 'integer' && Number.isInteger(node.const))) {
        violations.push(`${task.path}.const must be a ${type} value`);
      }
    }
  }
  if (violations.length > 0) throw new Error(`unsupported JSON schema: ${violations.join('; ')}`);
}

describe('model-facing tool contracts', () => {
  it('exposes the eight ephemeral workflow tools', () => {
    expect([...WORKFLOW_TOOL_NAMES].sort()).toEqual([
      'AmendWorkflow', 'CreateWorkflow', 'EvalWorkflowSnippet', 'FillWorkflowHole',
      'GetWorkflowRun', 'ListWorkflowRuns', 'ResolveWorkflowQuestion',
      'ResumeWorkflowRun',
    ]);
    expect(WORKFLOW_TOOL_NAMES).not.toContain('SaveWorkflow');
    expect(WORKFLOW_TOOL_NAMES).not.toContain('ListSavedWorkflows');
    expect(WORKFLOW_TOOL_NAMES).not.toContain('StopWorkflowRun');
    expect(WORKFLOW_TOOL_NAMES).not.toContain('GetWorkflowRunRoster');
  });

  it.each(WORKFLOW_TOOL_NAMES)('accepts the dsh schema subset for %s', toolName => {
    const parameters = WORKFLOW_TOOL_PARAMETERS[toolName];
    expect(() => assertSupportedJsonSchema(parameters)).not.toThrow();
    expect(parameters).toMatchObject({ type: 'object', additionalProperties: false });
    expect(() => assertSupportedJsonSchema(WORKFLOW_TOOL_OUTPUT_SCHEMAS[toolName])).not.toThrow();
  });

  it('accepts the dsh schema subset for ListModels and formats ZCode-style output', () => {
    expect(LIST_MODELS_TOOL_NAME).toBe('ListModels');
    expect(LIST_MODELS_TOOL_DESCRIPTION).toContain('subagent_model');
    expect(LIST_MODELS_TOOL_DESCRIPTION).toContain('[current]');
    expect(() => assertSupportedJsonSchema(LIST_MODELS_TOOL_PARAMETERS)).not.toThrow();
    expect(LIST_MODELS_TOOL_PARAMETERS).toEqual({ type: 'object', additionalProperties: false, properties: {} });
    expect(() => assertSupportedJsonSchema(LIST_MODELS_TOOL_OUTPUT_SCHEMA)).not.toThrow();

    const emptyText = formatListModelsOutput({ models: [] });
    expect(emptyText).toContain('<models count="0">');
    expect(emptyText).toContain('No models are configured on this host.');

    const text = formatListModelsOutput({
      current: 'provider-a/model-1',
      defaultSubagentModel: 'auto',
      routingGuide: '调研优先用 provider-a/model-1',
      models: [
        {
          id: 'provider-a/model-1',
          providerId: 'provider-a',
          modelId: 'model-1',
          providerLabel: 'Provider A',
          reasoningLevels: ['low', 'high'],
          defaultReasoningLevel: 'low',
          contextWindow: 128_000,
          note: '快且便宜',
        },
        {
          id: 'provider-b/model-2',
          providerId: 'provider-b',
          modelId: 'model-2',
          providerLabel: 'Provider B',
          reasoningLevels: [],
          disabledReason: 'no api key',
        },
      ],
    });
    expect(text).toContain('<models count="2" default="auto">');
    expect(text).toContain('provider-a/model-1 — Provider A; levels: low,high (default low); context: 128K [note: 快且便宜] [current]');
    expect(text).toContain('provider-b/model-2 — Provider B [disabled: no api key]');
    expect(text).toContain('<routing-guide>\n调研优先用 provider-a/model-1\n</routing-guide>');

    const huge = {
      models: Array.from({ length: 400 }, (_, i) => ({
        id: `provider-${i}/model-${'x'.repeat(80)}-${i}`,
        providerId: `provider-${i}`,
        modelId: `model-${'x'.repeat(80)}-${i}`,
        reasoningLevels: [],
      })),
    };
    const truncatedText = formatListModelsOutput(huge);
    expect(Buffer.byteLength(truncatedText, 'utf8')).toBeLessThanOrEqual(WORKFLOW_MODEL_BUDGET_BYTES);
    expect(truncatedText).toContain('truncated');
    expect(applyListModelsBudget(huge)).toMatchObject({ truncated: true });
  });

  it('accepts the dsh schema subset for WorkflowModels', () => {
    expect(() => assertSupportedJsonSchema(WORKFLOW_MODELS_TOOL_PARAMETERS)).not.toThrow();
    expect(WORKFLOW_MODELS_TOOL_PARAMETERS).toMatchObject({ type: 'object', additionalProperties: false });
    expect(() => assertSupportedJsonSchema(WORKFLOW_MODELS_TOOL_OUTPUT_SCHEMA)).not.toThrow();
  });

  it.each(WORKFLOW_TOOL_NAMES)('teaches when and when not to use %s', toolName => {
    const description = WORKFLOW_TOOL_DESCRIPTIONS[toolName];
    expect(description).toContain('When to use');
    expect(description).toContain('Do not use');
    expect(description).toContain('Load the dynamic-workflows skill');
  });

  it('declares the official source and settings shapes', () => {
    const create = WORKFLOW_TOOL_PARAMETERS.CreateWorkflow as any;
    expect(Object.keys(create.properties)).toEqual(expect.arrayContaining(['name', 'script', 'path', 'max_concurrency', 'subagent_model']));
    expect(create.required).toBeUndefined();
    expect(create.properties.saved).toBeUndefined();

    const amend = WORKFLOW_TOOL_PARAMETERS.AmendWorkflow as any;
    expect(amend.required).toEqual(['run_id']);
    expect(amend.properties.saved).toBeUndefined();
    expect(amend.properties.max_concurrency.oneOf).toEqual([{ type: 'integer' }, { type: 'null' }]);
    expect(amend.properties.subagent_model.oneOf).toEqual([{ type: 'string' }, { type: 'null' }]);

    const fill = WORKFLOW_TOOL_PARAMETERS.FillWorkflowHole as any;
    expect(fill.required).toEqual(['run_id', 'hole_id']);
    expect(Object.keys(fill.properties)).toEqual(['run_id', 'hole_id', 'script', 'path']);

    const evaluate = WORKFLOW_TOOL_PARAMETERS.EvalWorkflowSnippet as any;
    expect(Object.keys(evaluate.properties)).toEqual(['code', 'path', 'timeoutMs']);
    expect(evaluate.properties.timeoutMs.default).toBe(60_000);
  });

  it('reuses the CreateWorkflow output for amend and fill', () => {
    expect(WORKFLOW_TOOL_OUTPUT_SCHEMAS.AmendWorkflow).toBe(WORKFLOW_TOOL_OUTPUT_SCHEMAS.CreateWorkflow);
    expect(WORKFLOW_TOOL_OUTPUT_SCHEMAS.FillWorkflowHole).toBe(WORKFLOW_TOOL_OUTPUT_SCHEMAS.CreateWorkflow);
    expect((WORKFLOW_TOOL_OUTPUT_SCHEMAS.CreateWorkflow as any).required).toEqual(['ok', 'diagnostics', 'response']);
    expect((WORKFLOW_TOOL_OUTPUT_SCHEMAS.CreateWorkflow as any).properties.fill.required).toEqual(['siteId', 'name']);
    expect((WORKFLOW_TOOL_OUTPUT_SCHEMAS.CreateWorkflow as any).properties.retuned.required).toEqual(['runId', 'maxConcurrency', 'previous', 'defaultConcurrency']);
  });

  it('writes the complete providerStop sub-shape on GetWorkflowRun', () => {
    const error = (WORKFLOW_TOOL_OUTPUT_SCHEMAS.GetWorkflowRun as any).properties.error;
    expect(error.required).toEqual(['code', 'message']);
    const providerStop = error.properties.providerStop;
    expect(providerStop.required).toEqual(['kind', 'reason']);
    expect(Object.keys(providerStop.properties)).toEqual(expect.arrayContaining([
      'kind', 'reason', 'providerId', 'providerLabel', 'modelId', 'providerCode',
      'subagent', 'subagentName', 'phase', 'rawMessage', 'resetAt',
    ]));
    expect(providerStop.properties.kind.enum).toEqual(['auth', 'not_configured', 'model_unavailable', 'invalid_request', 'quota', 'other']);
  });

  it('uses the official byte budgets', () => {
    expect(WORKFLOW_MODEL_BUDGET_BYTES).toBe(24_000);
    expect(GET_WORKFLOW_RUN_BUDGET_BYTES).toBe(400_000);
    expect(WORKFLOW_TOOL_BUDGETS.GetWorkflowRun).toBe(400_000);
    expect(WORKFLOW_TOOL_BUDGETS.ListWorkflowRuns).toBe(24_000);
  });
});

describe('tool output formatting', () => {
  it('starts with response and appends diagnostics', () => {
    const text = formatToolOutput('CreateWorkflow', {
      ok: false,
      response: 'Fix the script and resubmit.',
      diagnostics: [{ code: 2322, line: 3, column: 5, message: 'Type string is not assignable to number.' }],
    });
    expect(text.startsWith('Fix the script and resubmit.')).toBe(true);
    expect(text).toContain('Diagnostics:');
    expect(text).toContain('L3:C5');
    expect(text).toContain('Type string is not assignable to number. (code 2322)');
  });

  it('renders snippet logs when the response does not already carry them', () => {
    const text = formatToolOutput('EvalWorkflowSnippet', {
      ok: true, diagnostics: [], logs: ['a', 'b'], response: 'The snippet completed in 3ms.', durationMs: 3,
    });
    expect(text).toContain('Logs:');
    expect(text).toContain('- a');
    expect(text).toContain('- b');
  });

  it('truncates at the per-tool budget and marks the canonical value', () => {
    const value = { ok: true, diagnostics: [], response: 'x'.repeat(30_000) };
    const text = formatToolOutput('CreateWorkflow', value);
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(WORKFLOW_MODEL_BUDGET_BYTES);
    expect(text).toContain('truncated');
    expect(applyToolBudget('CreateWorkflow', value)).toMatchObject({ truncated: true });
    expect(applyToolBudget('CreateWorkflow', { ok: true, response: 'short' })).toEqual({ ok: true, response: 'short' });
  });

  it('keeps the larger detail budget and truncates a large GetWorkflowRun payload', () => {
    const large = { runId: 'run-1', label: 'y'.repeat(410_000) };
    const text = formatToolOutput('GetWorkflowRun', large);
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(GET_WORKFLOW_RUN_BUDGET_BYTES);
    expect(text).toContain('truncated');
    expect(applyToolBudget('GetWorkflowRun', large)).toMatchObject({ truncated: true });
  });

  it('never splits a multi-byte code point', () => {
    const text = truncateToBudget('工作流'.repeat(100), 10);
    expect(text.isWellFormed()).toBe(true);
    expect(text).toContain('truncated');
  });
});

describe('packaged skill adaptation', () => {
  it('returns whenToUse from the upstream frontmatter', async () => {
    const source = await fs.readFile(new URL('../skills/dynamic-workflows/SKILL.md', import.meta.url), 'utf8');
    const skill = parseSkill(source);
    expect(skill.whenToUse).toContain('CreateWorkflow');
    expect(skill.description).toContain('CreateWorkflow');
    expect(parseSkill(source.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n')).whenToUse).toBe(skill.whenToUse);
  });

  it('rewrites .zcode paths and keeps exactly one facade', async () => {
    const source = await fs.readFile(new URL('../skills/dynamic-workflows/SKILL.md', import.meta.url), 'utf8');
    const body = transformSkillBody(parseSkill(source).body);
    expect(body).not.toContain('.zcode/');
    expect(body).toContain('.dsh/workflow-drafts');
    expect(body.split('<!-- facade-dts:start -->')).toHaveLength(2);
    expect(body).not.toContain('## DSH host facade');
  });

  it('appends the facade when the body does not already contain one', () => {
    const body = transformSkillBody('# Workflow\n\nWrite to .zcode/workflow-drafts.\n');
    expect(body).toContain('.dsh/workflow-drafts');
    expect(body).not.toContain('.zcode/');
    expect(body).toContain(FACADE_DTS);
    expect(body).toContain('## DSH host facade');
  });
});

describe('workflow command body', () => {
  it('carries the required skill, the user input, topology, CreateWorkflow and the Agent warning', () => {
    const body = WORKFLOW_COMMAND_BODY('review the uncommitted changes');
    expect(body).toContain('Required skills: dynamic-workflows');
    expect(body).toContain('review the uncommitted changes');
    expect(body).toContain('subagent topology');
    expect(body).toContain('CreateWorkflow');
    expect(body).toContain('Do not substitute the Agent tool');
    expect(body).toContain('.dsh/workflow-drafts');
  });

  it('returns usage text for empty input instead of an empty prompt', () => {
    expect(WORKFLOW_COMMAND_BODY('   ')).toBe(WORKFLOW_COMMAND_USAGE);
    expect(WORKFLOW_COMMAND_USAGE).toContain('/workflow');
  });
});
