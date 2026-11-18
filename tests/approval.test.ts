import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectSites, createWorkflowProgram } from '@zcode/dynamic-workflow';
import { compile } from '../src/core/compile.js';
import { WorkflowService } from '../src/host/service.js';
import {
  applyAdjustment, buildApprovalPayload, introducesProviders, isOwnedPredecessor, needsApproval,
  type PreparedWorkflow,
} from '../src/host/approval-policy.js';

let root: string;
let cwd: string;
let home: string;
const services: WorkflowService[] = [];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwf-approval-'));
  cwd = path.join(root, 'project');
  home = path.join(root, 'home');
  await fs.mkdir(cwd, { recursive: true });
  await fs.mkdir(home, { recursive: true });
});
afterEach(async () => {
  for (const service of services.splice(0)) await service.close().catch(() => undefined);
  await fs.rm(root, { recursive: true, force: true });
});

function context() {
  return {
    agents: { get: () => undefined },
    workingDirectory: { get: () => cwd, ensure: async () => cwd },
    llm: {
      listProviders: () => [{ id: 'provider-a', name: 'Provider A' }],
      listModels: async () => [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }],
    },
    logger: { warn: () => {} },
  };
}

function parent() {
  return { id: 'parent', options: { provider: 'provider-a', model: 'model-a' }, session: { header: { cwd } } };
}

function newService() {
  const service = new WorkflowService(context(), home);
  services.push(service);
  return service;
}

function runRecord(overrides: Record<string, unknown> = {}) {
  return {
    runId: 'run-1', parentSessionId: 'parent', cwd, caps: { maxConcurrency: 2 }, spentTokens: 0,
    status: 'stopped' as const, scriptText: 'return 1;', scriptHash: compile('return 1;').hash, args: {},
    ...overrides,
  };
}

function preparedFixture(): PreparedWorkflow {
  return {
    compilation: compile('return 1;'),
    args: {},
    meta: { graph: {}, modelBindings: {}, defaultRoute: { provider: '', model: '' }, createdAt: 1 },
    name: 'Fixture',
    max: 2,
    defaultConcurrency: 8,
    holes: [],
    modelBindings: {},
  };
}

describe('approval policy', () => {
  it('always asks for Create and Save, and Save never offers session-wide allowance', () => {
    expect(needsApproval('create', {}, undefined, 'parent')).toEqual({ ask: true, allowAlways: 'session' });
    expect(needsApproval('save', {}, undefined, 'parent')).toEqual({ ask: true, allowAlways: false });
  });

  it('skips Amend/Fill only for this session, non-user-stopped predecessors without new providers', () => {
    expect(needsApproval('amend', {}, { parentSessionId: 'parent' }, 'parent').ask).toBe(false);
    expect(needsApproval('amend', {}, { parentSessionId: 'parent', stopReason: 'user' }, 'parent').ask).toBe(true);
    expect(needsApproval('amend', {}, { parentSessionId: 'other' }, 'parent').ask).toBe(true);
    expect(needsApproval('amend', { introducesProviders: ['other'] }, { parentSessionId: 'parent' }, 'parent').ask).toBe(true);
    expect(needsApproval('fill', {}, { parentSessionId: 'parent', stopReason: 'user' }, 'parent').ask).toBe(true);
  });

  it('never asks for Resume/retune/answer, and asks for Eval only on a clean snippet with world.run', () => {
    expect(needsApproval('resume', {}, undefined, 'parent').ask).toBe(false);
    expect(needsApproval('retune', {}, undefined, 'parent').ask).toBe(false);
    expect(needsApproval('answer', {}, undefined, 'parent').ask).toBe(false);
    expect(needsApproval('eval', { compileOk: true, hasWorldRun: true }, undefined, 'parent').ask).toBe(true);
    expect(needsApproval('eval', { compileOk: true, hasWorldRun: false }, undefined, 'parent').ask).toBe(false);
    expect(needsApproval('eval', { compileOk: false, hasWorldRun: true }, undefined, 'parent').ask).toBe(false);
  });

  it('isOwnedPredecessor requires the session, a non-user stop, and no introduced providers', () => {
    expect(isOwnedPredecessor({ parentSessionId: 'parent' }, 'parent')).toBe(true);
    expect(isOwnedPredecessor({ parentSessionId: 'parent', stopReason: 'user' }, 'parent')).toBe(false);
    expect(isOwnedPredecessor({ parentSessionId: 'other' }, 'parent')).toBe(false);
    expect(isOwnedPredecessor({ parentSessionId: 'parent' }, 'parent', { introducesProviders: ['x'] })).toBe(false);
  });

  it('computes introduced providers from canonical model strings', () => {
    expect(introducesProviders({ a: 'provider-a/model-a' }, { a: 'provider-a/model-a', b: 'provider-b/model-b' })).toEqual(['provider-b']);
    expect(introducesProviders(undefined, { a: 'provider-a/model-a' })).toEqual(['provider-a']);
    expect(introducesProviders({ a: 'provider-a/model-a' }, {})).toEqual([]);
  });

  it('builds the payload the confirmation window needs, with per-operation adjustable settings', () => {
    const payload = buildApprovalPayload({
      id: 'dwfapproval-1', createdAt: 5, operation: 'create', name: 'Review', script: 'return 1;',
      graph: { steps: [] }, run: { runId: 'run-1', status: 'running' },
      holes: [{ siteId: 'hole#1', name: 'decision', type: 'string', state: 'waiting', since: 7 }],
      maxConcurrency: 3, defaultConcurrency: 8, allowAlways: 'session',
    });
    expect(payload).toMatchObject({
      id: 'dwfapproval-1', operation: 'create', name: 'Review', maxConcurrency: 3, defaultConcurrency: 8,
      adjustable_settings: { subagent_model: true, concurrency_ceiling: 8 }, allowAlways: 'session',
      run: { runId: 'run-1', status: 'running' },
    });
    expect(payload.holes[0]).toMatchObject({ siteId: 'hole#1', state: 'waiting' });
    // save/fill/eval 不是「怎么跑」而是「要不要做」：不渲染模型/并发控件。
    const fill = buildApprovalPayload({
      id: 'dwfapproval-2', createdAt: 6, operation: 'fill', name: 'Fill', script: 'return 1;',
      maxConcurrency: 3, defaultConcurrency: 8, allowAlways: 'session',
    });
    expect(fill.adjustable_settings).toEqual({ subagent_model: false });
    expect(fill.holes).toEqual([]);
  });

  it('applies confirmation-window adjustments before the approval resolves', async () => {
    const prepared = preparedFixture();
    const adjusted = await applyAdjustment(prepared, { max_concurrency: 5, subagent_model: 'model-b' }, {
      resolveRoute: async value => ({ provider: 'provider-a', model: value ?? 'model-a' }),
      defaultConcurrency: 8,
    });
    expect(adjusted.max).toBe(5);
    expect(adjusted.meta.defaultRoute).toEqual({ provider: 'provider-a', model: 'model-b' });
    expect(adjusted.meta.subagentModel).toBe('provider-a/model-b');
    const cleared = await applyAdjustment(adjusted, { max_concurrency: null, subagent_model: null }, {
      resolveRoute: async () => ({ provider: 'provider-a', model: 'model-a' }),
      defaultConcurrency: 8,
    });
    expect(cleared.max).toBe(8);
    expect(cleared.meta.subagentModel).toBeUndefined();
  });
});

describe('service approval boundaries', () => {
  it('resumes a stopped run without opening an approval', async () => {
    const service = newService();
    service.journal.createRun(runRecord());
    const launch = vi.fn(async () => ({ runId: 'run-1' }));
    (service as any).launch = launch;
    (service as any).authorize = vi.fn();
    const result = await service.resume(parent(), 'run-1', new AbortController().signal);
    expect(result).toMatchObject({ ok: true, runId: 'run-1', status: 'backgrounded', backgroundTaskId: 'run-1' });
    expect(launch).toHaveBeenCalledOnce();
    expect((service as any).authorize).not.toHaveBeenCalled();
  });

  it('refuses superseded, non-stopped, and script-missing runs before launching', async () => {
    const service = newService();
    service.journal.createRun(runRecord({ runId: 'superseded', status: 'stopped', stopReason: 'superseded', supersededBy: 'next' }));
    service.journal.createRun(runRecord({ runId: 'errored', status: 'errored' }));
    service.journal.createRun(runRecord({ runId: 'missing', scriptText: undefined }));
    (service as any).launch = vi.fn();
    await expect(service.resume(parent(), 'superseded', new AbortController().signal)).rejects.toThrow('superseded');
    await expect(service.resume(parent(), 'errored', new AbortController().signal)).rejects.toThrow('not_resumable');
    await expect(service.resume(parent(), 'missing', new AbortController().signal)).rejects.toThrow('script_missing');
    expect((service as any).launch).not.toHaveBeenCalled();
  });

  it('reports hole_not_waiting when the run has no live engine, even for a user-stopped run', async () => {
    const service = newService();
    service.journal.createRun(runRecord({ runId: 'stopped-run', status: 'stopped', stopReason: 'user' }));
    const result = await service.fill(parent(), { runId: 'stopped-run', holeId: 'hole#1', script: 'return "x";' }, new AbortController().signal);
    expect(result.ok).toBe(false);
    expect(result.response).toContain('hole_not_waiting');
  });

  it('still asks for Save after Create was allowed for the session', async () => {
    const service = newService();
    service.sessionAllowed.add('parent:create');
    const operation = service.save(parent(), { name: 'saved-one', description: 'Saved', scope: 'project', script: 'return 1;' }, new AbortController().signal);
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    expect(service.pendingApprovals('parent')[0]!.allowAlways).toBe(false);
    await service.approve('parent', service.pendingApprovals('parent')[0]!.id, 'allow');
    await expect(operation).resolves.toMatchObject({ ok: true, name: 'saved-one', scope: 'project' });
  });

  it('routes tool-origin approvals through the approval port and fails closed otherwise', async () => {
    const service = newService();
    const request = vi.fn(async () => 'allowed-once' as const);
    service.setApprovalPort({ available: () => true, request });
    const prepared = preparedFixture();
    const resolved = await service.authorize(parent(), { operation: 'create' }, prepared, new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' },
      opts: { origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-1' },
    });
    expect(resolved).toBe(prepared);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'CreateWorkflow', callId: 'call-1' }));
    request.mockResolvedValue('rejected' as never);
    await expect(service.authorize(parent(), { operation: 'create' }, prepared, new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' }, opts: { origin: 'tool' },
    })).rejects.toThrow('declined');
    request.mockResolvedValue('unavailable' as never);
    await expect(service.authorize(parent(), { operation: 'create' }, prepared, new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' }, opts: { origin: 'tool' },
    })).rejects.toThrow('unavailable');
  });

  it('keeps UI-origin approvals on the in-memory map even when an approval port exists', async () => {
    const service = newService();
    const request = vi.fn(async () => 'allowed-once' as const);
    service.setApprovalPort({ available: () => true, request });
    const pending = service.authorize(parent(), { operation: 'create' }, preparedFixture(), new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' }, opts: { origin: 'ui' },
    });
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    expect(request).not.toHaveBeenCalled();
    await service.approve('parent', service.pendingApprovals('parent')[0]!.id, 'allow');
    await expect(pending).resolves.toBeDefined();
  });

  it('applies an adjustment carried by approve before resolving', async () => {
    const service = newService();
    const prepared = preparedFixture();
    const pending = service.authorize(parent(), { operation: 'create' }, prepared, new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' },
    });
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    await service.approve('parent', service.pendingApprovals('parent')[0]!.id, 'allow', undefined, { max_concurrency: 5, subagent_model: 'model-b' });
    const resolved = await pending;
    expect(resolved.max).toBe(5);
    expect(resolved.meta.defaultRoute).toMatchObject({ provider: 'provider-a', model: 'model-b' });
  });

  it('fills by hole id, splices the body, and returns the fill block', async () => {
    const service = newService();
    const script = 'const one = await hole<string>("first");\nreturn one;';
    const compilation = compile(script);
    const hole = collectSites(createWorkflowProgram(script)).holes[0]!;
    service.journal.createRun(runRecord({ runId: 'fill-run', status: 'running', scriptText: script, scriptHash: compilation.hash, name: 'Fill me' }));
    service.journal.setMetadata('fill-run', { graph: {}, modelBindings: {}, defaultRoute: { provider: '', model: '' }, createdAt: Date.now() });
    const fillHole = vi.fn((_fill: any) => ({ ok: true }));
    (service.active as any).set('fill-run', {
      engine: { fillHole, openHoles: () => [], filledHoles: () => [] },
      compilation, controller: new AbortController(), driver: {}, done: Promise.resolve(), parent: parent(),
    });
    const result = await service.fill(parent(), { runId: 'fill-run', holeId: hole.id, script: 'return "done";' }, new AbortController().signal);
    expect(result.ok).toBe(true);
    expect(result.fill).toMatchObject({ siteId: hole.id, name: 'first' });
    expect(fillHole).toHaveBeenCalledOnce();
    expect(fillHole.mock.calls[0]![0]).toMatchObject({ siteId: hole.id, filledBy: 'parent' });
    expect(service.journal.getRun('fill-run')!.scriptText).toContain('return "done";');
  });

  it('serializes two fills for the same run so the second sees the first body', async () => {
    const service = newService();
    const script = 'const one = await hole<string>("first");\nconst two = await hole<string>("second");\nreturn one + two;';
    const compilation = compile(script);
    const holes = collectSites(createWorkflowProgram(script)).holes;
    service.journal.createRun(runRecord({ runId: 'two-holes', status: 'running', scriptText: script, scriptHash: compilation.hash }));
    service.journal.setMetadata('two-holes', { graph: {}, modelBindings: {}, defaultRoute: { provider: '', model: '' }, createdAt: Date.now() });
    const calls: any[] = [];
    (service.active as any).set('two-holes', {
      engine: { fillHole: (fill: any) => { calls.push(fill); return { ok: true }; }, openHoles: () => [], filledHoles: () => [] },
      compilation, controller: new AbortController(), driver: {}, done: Promise.resolve(), parent: parent(),
    });
    const [first, second] = await Promise.all([
      service.fill(parent(), { runId: 'two-holes', holeId: holes[0]!.id, script: 'return "one";' }, new AbortController().signal),
      service.fill(parent(), { runId: 'two-holes', holeId: holes[1]!.id, script: 'return "two";' }, new AbortController().signal),
    ]);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.script.text).toContain('return "one";');
    expect(calls[1]!.script.text).toContain('return "two";');
  });

  it('maps fill compile diagnostics to the fill file and rejects an unchanged resubmission', async () => {
    const service = newService();
    const script = 'const one = await hole<string>("first");\nreturn one;';
    const compilation = compile(script);
    const hole = collectSites(createWorkflowProgram(script)).holes[0]!;
    service.journal.createRun(runRecord({ runId: 'fill-bad', status: 'running', scriptText: script, scriptHash: compilation.hash }));
    service.journal.setMetadata('fill-bad', { graph: {}, modelBindings: {}, defaultRoute: { provider: '', model: '' }, createdAt: Date.now() });
    const fillHole = vi.fn(() => ({ ok: true }));
    (service.active as any).set('fill-bad', {
      engine: { fillHole, openHoles: () => [], filledHoles: () => [] },
      compilation, controller: new AbortController(), driver: {}, done: Promise.resolve(), parent: parent(),
    });
    const missing = await service.fill(parent(), { runId: 'fill-bad', holeId: hole.id }, new AbortController().signal);
    expect(missing.ok).toBe(false);
    expect(missing.diagnostics[0]).toMatchObject({ code: 400 });
    const first = await service.fill(parent(), { runId: 'fill-bad', holeId: hole.id, script: 'return ;' }, new AbortController().signal);
    expect(first.ok).toBe(false);
    expect(first.diagnostics[0]!.line).toBe(1);
    expect(first.response).toContain('The fill is saved at');
    // 官方 fill 块在拒绝路径也在场：站点、名字与草稿行号。
    expect(first.fill).toMatchObject({ siteId: hole.id, name: 'first', line: expect.any(Number) });
    expect(fillHole).not.toHaveBeenCalled();
    const directory = path.join(cwd, '.dsh', 'workflow-drafts');
    const fillFile = (await fs.readdir(directory)).find(file => file.startsWith('fill-'))!;
    const second = await service.fill(parent(), { runId: 'fill-bad', holeId: hole.id, path: path.join(directory, fillFile) }, new AbortController().signal);
    expect(second.ok).toBe(false);
    expect(second.response).toContain('fill_unchanged');
    expect(fillHole).not.toHaveBeenCalled();
  });

  it('rejects a path amend that carries the same bytes as the run', async () => {
    const service = newService();
    const script = 'return 1;';
    const file = path.join(cwd, 'same.ts');
    await fs.writeFile(file, script, 'utf8');
    service.journal.createRun(runRecord({ runId: 'same-run', status: 'running', scriptText: script, scriptHash: compile(script).hash }));
    (service as any).launch = vi.fn();
    const result = await service.amend(parent(), { run_id: 'same-run', path: file }, new AbortController().signal);
    expect(result.ok).toBe(false);
    expect(result.response).toContain('script_unchanged');
    expect((service as any).launch).not.toHaveBeenCalled();
  });

  it('retunes a live run without opening an approval', async () => {
    const service = newService();
    const compilation = compile('return 1;');
    service.journal.createRun(runRecord({ runId: 'live-run', status: 'running', scriptText: compilation.script, scriptHash: compilation.hash }));
    const setMaxConcurrency = vi.fn(() => true);
    (service.active as any).set('live-run', {
      engine: { setMaxConcurrency, openHoles: () => [] },
      compilation, controller: new AbortController(), driver: {}, done: Promise.resolve(), parent: parent(),
    });
    (service as any).authorize = vi.fn();
    const result = await service.amend(parent(), { run_id: 'live-run', max_concurrency: 5 }, new AbortController().signal);
    expect(result.ok).toBe(true);
    expect(result.retuned).toEqual({ runId: 'live-run', maxConcurrency: 5, previous: 2, defaultConcurrency: service.defaultConcurrency });
    expect(setMaxConcurrency).toHaveBeenCalledWith(5);
    expect((service as any).authorize).not.toHaveBeenCalled();
    expect(service.journal.getRun('live-run')!.caps.maxConcurrency).toBe(5);
  });

  it('rejects an amend whose predecessor is missing transcript boundaries', async () => {
    const service = newService();
    const compilation = compile('return 1;');
    service.journal.createRun(runRecord({ runId: 'boundary-run', status: 'completed', scriptText: compilation.script, scriptHash: compilation.hash }));
    service.journal.putNode({
      runId: 'boundary-run', siteId: 'ask#1', ordinal: 1, kind: 'ask', inputHash: 'h', status: 'completed',
      actorSiteId: 'actor#1', actorOrdinal: 1, actorSeq: 0, result: 'ok',
    });
    (service as any).authorize = vi.fn();
    await expect(service.amend(parent(), { run_id: 'boundary-run', script: 'return 2;' }, new AbortController().signal)).rejects.toThrow('missing_boundaries');
    expect((service as any).authorize).not.toHaveBeenCalled();
  });

  it('normalizes the Amend three-state settings', async () => {
    const service = newService();
    const compilation = compile('return 1;');
    service.journal.createRun(runRecord({ runId: 'amend-run', status: 'stopped', scriptText: compilation.script, scriptHash: compilation.hash }));
    service.journal.setMetadata('amend-run', { graph: {}, modelBindings: {}, defaultRoute: { provider: 'provider-a', model: 'model-b' }, createdAt: 1, subagentModel: 'provider-a/model-b' });
    const launch = vi.fn(async (_parent: unknown, prepared: any) => ({ runId: 'successor', prepared }));
    (service as any).launch = launch;
    (service as any).authorize = vi.fn(async (_parent: unknown, _input: unknown, prepared: unknown) => prepared);
    await service.amend(parent(), { run_id: 'amend-run', max_concurrency: null, subagent_model: null }, new AbortController().signal);
    const prepared = launch.mock.calls[0]![1];
    expect(prepared.max).toBe(service.defaultConcurrency);
    expect(prepared.meta.subagentModel).toBeUndefined();
  });

  it('rejects an inline Save body that already carries the metadata block', async () => {
    const service = newService();
    const result = await service.save(parent(), {
      name: 'sentinel', description: 'Bad', scope: 'project',
      script: '/* zcode-workflow\ndescription: Bad\n*/\nreturn 1;',
    }, new AbortController().signal);
    expect(result.ok).toBe(false);
    expect(result.response).toContain('metadata block');
  });
});

describe('host approval bridge', () => {
  function bridgedPort(service: WorkflowService) {
    const requests: any[] = [];
    const outcomes: string[] = [];
    const port = {
      available: () => true,
      request: async (request: any) => {
        requests.push(request);
        const outcome = await service.presentApprovalRequest({
          agent: request.agent, toolName: request.toolName, callId: request.callId, signal: request.signal,
        });
        outcomes.push(outcome);
        return outcome;
      },
    };
    return { port, requests, outcomes };
  }

  it('finds the hostPending entry by tool:callId and returns only allowed-once for allow/session', async () => {
    const service = newService();
    const { port, requests, outcomes } = bridgedPort(service);
    service.setApprovalPort(port);
    const prepared = preparedFixture();
    const pending = service.authorize(parent(), { operation: 'create' }, prepared, new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' },
      opts: { origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-7' },
    });
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    expect(requests[0]).toMatchObject({ toolName: 'CreateWorkflow', callId: 'call-7' });
    const approval = service.pendingApprovals('parent')[0]!;
    await service.approve('parent', approval.id, 'session', undefined, { max_concurrency: 3 });
    await expect(pending).resolves.toMatchObject({ max: 3 });
    // 面板裁决只回 dsh allowed-once；会话级授权按 `${owner}:${operation}` 另记。
    expect(outcomes).toEqual(['allowed-once']);
    expect(service.sessionAllowed.has('parent:create')).toBe(true);
    expect(service.hostPending.size).toBe(0);
    expect(service.approvals.size).toBe(0);
  });

  it('keeps a native approval preview addressable by callId and stages an adjustment for allowed-once', async () => {
    const service = newService();
    let release!: (outcome: string) => void;
    const outcome = new Promise<any>(resolve => { release = resolve; });
    // Desktop 的 ui-approval 会在 waterfall 前面消费 approval/request：插件的监听器拿不到请求，
    // 端口只等 dsh 自己的审批卡结算。
    service.setApprovalPort({ available: () => true, request: async () => outcome });
    const pending = service.authorize(parent(), { operation: 'create' }, preparedFixture(), new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' },
      opts: { origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-native' },
    });
    await vi.waitFor(() => expect(service.approvalPreview('parent', 'call-native')).toBeDefined());
    const preview = service.approvalPreview('parent', 'call-native')!;
    expect(preview.native).toBe(true);
    expect(service.approvalPreview('other', 'call-native')).toBeUndefined();
    expect(service.pendingApprovals('parent').map(view => view.id)).toEqual([preview.id]);
    expect(service.pendingApprovals('parent')[0]!.native).toBe(true);

    // 非法模型不写进 entry：dry-run 失败，预览仍在，用户可改一个合法值重试。
    await expect(service.approve('parent', preview.id, 'adjust', undefined, { subagent_model: 'unknown-provider/model-x' })).rejects.toThrow();
    expect(service.approvalPreview('parent', 'call-native')).toBeDefined();
    await expect(service.approve('parent', preview.id, 'adjust', undefined, { max_concurrency: 3 }))
      .resolves.toEqual({ decided: false, adjusted: true });

    release('allowed-once');
    await expect(pending).resolves.toMatchObject({ max: 3 });
    expect(service.approvalPreview('parent', 'call-native')).toBeUndefined();
    expect(service.pendingApprovals('parent')).toEqual([]);
    expect(service.approvalPreviews.size).toBe(0);
  });

  it('removes the native preview when dsh rejects or aborts the request', async () => {
    const service = newService();
    let release!: (outcome: string) => void;
    const outcome = new Promise<any>(resolve => { release = resolve; });
    service.setApprovalPort({ available: () => true, request: async () => outcome });
    const pending = service.authorize(parent(), { operation: 'create' }, preparedFixture(), new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' },
      opts: { origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-reject' },
    });
    await vi.waitFor(() => expect(service.approvalPreview('parent', 'call-reject')).toBeDefined());
    release('rejected');
    await expect(pending).rejects.toThrow('declined');
    expect(service.approvalPreview('parent', 'call-reject')).toBeUndefined();
    expect(service.pendingApprovals('parent')).toEqual([]);
  });

  it('gives two concurrent no-callId requests two distinct approvals instead of overwriting the first', async () => {
    const service = newService();
    const { port } = bridgedPort(service);
    service.setApprovalPort(port);
    const signal = new AbortController().signal;
    const options = { policy: { ask: true as const, allowAlways: 'session' as const }, opts: { origin: 'tool' as const, toolName: 'CreateWorkflow' } };
    const first = service.authorize(parent(), { operation: 'create' }, preparedFixture(), signal, options);
    const second = service.authorize(parent(), { operation: 'create' }, preparedFixture(), signal, options);
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(2));
    const ids = service.pendingApprovals('parent').map(approval => approval.id);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) await service.approve('parent', id, 'allow');
    await expect(first).resolves.toBeDefined();
    await expect(second).resolves.toBeDefined();
    expect(service.approvals.size).toBe(0);
    expect(service.hostPending.size).toBe(0);
  });

  it('keeps a UI approval available when its approve adjustment cannot be resolved', async () => {
    const service = newService();
    const pending = service.authorize(parent(), { operation: 'create' }, preparedFixture(), new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' },
      opts: { origin: 'ui', toolName: 'CreateWorkflow' },
    });
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    const id = service.pendingApprovals('parent')[0]!.id;
    await expect(service.approve('parent', id, 'allow', undefined, { subagent_model: 'unknown-provider/model-x' })).rejects.toThrow();
    // 调整失败不是裁决：同一个 id 仍在面板上，可以换一组参数重试，pending 也不会悬挂。
    expect(service.pendingApprovals('parent').map(approval => approval.id)).toEqual([id]);
    await service.approve('parent', id, 'allow');
    await expect(pending).resolves.toBeDefined();
    expect(service.approvals.size).toBe(0);
  });

  it('maps deny to rejected with the feedback recorded on the host entry', async () => {
    const service = newService();
    const { port, outcomes } = bridgedPort(service);
    service.setApprovalPort(port);
    const pending = service.authorize(parent(), { operation: 'create' }, preparedFixture(), new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' },
      opts: { origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-8' },
    });
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    await service.approve('parent', service.pendingApprovals('parent')[0]!.id, 'deny', 'too risky');
    await expect(pending).rejects.toThrow('too risky');
    expect(outcomes).toEqual(['rejected']);
  });

  it('maps cancel to cancelled and aborts clean up approvals and hostPending', async () => {
    const service = newService();
    const { port, outcomes } = bridgedPort(service);
    service.setApprovalPort(port);
    const cancel = service.authorize(parent(), { operation: 'create' }, preparedFixture(), new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' },
      opts: { origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-cancel' },
    });
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    await service.approve('parent', service.pendingApprovals('parent')[0]!.id, 'cancel');
    await expect(cancel).rejects.toBeDefined();
    expect(outcomes).toEqual(['cancelled']);

    const controller = new AbortController();
    const aborted = service.authorize(parent(), { operation: 'create' }, preparedFixture(), controller.signal, {
      policy: { ask: true, allowAlways: 'session' },
      opts: { origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-abort' },
    });
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    controller.abort(new Error('stop now'));
    await expect(aborted).rejects.toBeDefined();
    expect(service.approvals.size).toBe(0);
    expect(service.hostPending.size).toBe(0);
  });

  it('returns unavailable when no tool call registered that request', async () => {
    const service = newService();
    await expect(service.presentApprovalRequest({
      agent: parent(), toolName: 'CreateWorkflow', callId: 'never-registered', signal: new AbortController().signal,
    })).resolves.toBe('unavailable');
  });

  it('reports panel subscribers so the listener can decide who answers', () => {
    const service = newService();
    expect(service.hasPanelSubscribers()).toBe(false);
    const id = service.subscribePanel('peer-1');
    expect(service.hasPanelSubscribers()).toBe(true);
    service.unsubscribePanel(id);
    expect(service.hasPanelSubscribers()).toBe(false);
  });

  it('passes Fill call options to the approval port and previews the spliced script and graph', async () => {
    const service = newService();
    const script = 'const one = await hole<string>("first");\nreturn one;';
    const compilation = compile(script);
    const hole = collectSites(createWorkflowProgram(script)).holes[0]!;
    const draft = path.join(cwd, 'draft.ts');
    await fs.writeFile(draft, script, 'utf8');
    service.journal.createRun(runRecord({ runId: 'fill-ask', status: 'stopped', stopReason: 'user', scriptText: script, scriptHash: compilation.hash }));
    service.journal.setMetadata('fill-ask', {
      graph: { stale: true }, modelBindings: {}, defaultRoute: { provider: '', model: '' }, createdAt: 1, scriptPath: draft,
    });
    const fillHole = vi.fn((_fill: any) => ({ ok: true }));
    (service.active as any).set('fill-ask', {
      engine: { fillHole, openHoles: () => [], filledHoles: () => [] },
      compilation, controller: new AbortController(), driver: {}, done: Promise.resolve(), parent: parent(),
    });
    const { port, requests, outcomes } = bridgedPort(service);
    service.setApprovalPort(port);
    const pending = service.fill(
      parent(),
      { runId: 'fill-ask', holeId: hole.id, script: 'return "done";' },
      new AbortController().signal,
      { origin: 'tool', toolName: 'FillWorkflowHole', toolCallId: 'call-fill' },
    );
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    expect(requests[0]).toMatchObject({ toolName: 'FillWorkflowHole', callId: 'call-fill' });
    const payload = service.pendingApprovals('parent')[0]!;
    // 确认窗看到的是补全后的有效脚本与它的图，而不是补全前的脚本/旧图。
    expect(payload.script).toContain('return "done";');
    expect(payload.graph).toBeDefined();
    expect(payload.graph).not.toEqual({ stale: true });
    expect(payload.adjustable_settings).toEqual({ subagent_model: false });
    await service.approve('parent', payload.id, 'allow', undefined, { max_concurrency: 9 });
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(outcomes).toEqual(['allowed-once']);
    expect(fillHole).toHaveBeenCalledOnce();
    expect(result.fill).toMatchObject({ siteId: hole.id, name: 'first', draftPath: 'draft.ts' });
    expect(result.causalityGraph).toBeDefined();
    // adjustment 只对 create/amend 生效：fill 收到也被忽略。
    expect(service.sessionAllowed.has('parent:fill')).toBe(false);
    // 官方的「The draft after a fill」：有效脚本原地写回草稿，scriptPath 不变。
    expect(await fs.readFile(draft, 'utf8')).toContain('return "done";');
  });

  it('rejects a hole name where the contract wants the site id', async () => {
    const service = newService();
    const script = 'const one = await hole<string>("first");\nreturn one;';
    const compilation = compile(script);
    service.journal.createRun(runRecord({ runId: 'fill-name', status: 'running', scriptText: script, scriptHash: compilation.hash }));
    (service.active as any).set('fill-name', {
      engine: { fillHole: vi.fn(), openHoles: () => [], filledHoles: () => [] },
      compilation, controller: new AbortController(), driver: {}, done: Promise.resolve(), parent: parent(),
    });
    const result = await service.fill(parent(), { runId: 'fill-name', holeId: 'first', script: 'return "x";' }, new AbortController().signal);
    expect(result.ok).toBe(false);
    expect(result.response).toContain('no hole with id first');
  });

  it('puts the planned path, overwrite and shadowing into the Save payload', async () => {
    const service = newService();
    await service.saved.save(cwd, 'shared', 'global', { description: 'Global one' }, 'return 1;');
    const first = service.save(parent(), {
      name: 'shared', description: 'Project one', scope: 'project', script: 'return 2;',
    }, new AbortController().signal);
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    const payload = service.pendingApprovals('parent')[0]!;
    expect(payload).toMatchObject({
      operation: 'save',
      path: expect.stringContaining('.dsh/workflows/shared.dwf.ts'),
      overwrite: false,
      shadowing: 'hides_global',
    });
    expect(payload.adjustable_settings).toEqual({ subagent_model: false });
    await service.approve('parent', payload.id, 'allow', undefined, { max_concurrency: 4 });
    await expect(first).resolves.toMatchObject({ ok: true, path: expect.stringContaining('shared.dwf.ts') });

    const second = service.save(parent(), {
      name: 'shared', description: 'Project two', scope: 'project', script: 'return 3;',
    }, new AbortController().signal);
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    const secondPayload = service.pendingApprovals('parent')[0]!;
    expect(secondPayload.overwrite).toBe(true);
    await service.approve('parent', secondPayload.id, 'allow');
    await expect(second).resolves.toMatchObject({ ok: true, overwritten: true });
  });

  it('bypasses approval prompts when approvalMode is alwaysAllow and persists settings across reload', async () => {
    const service = newService();
    const updated = await service.updateSettings({
      triggerMode: 'onDemand',
      approvalMode: 'alwaysAllow',
      defaultSubagentPermission: 'read-only',
      defaultSubagentModel: 'provider-a/model-b',
    });
    expect(updated).toEqual({
      triggerMode: 'onDemand',
      approvalMode: 'alwaysAllow',
      defaultSubagentPermission: 'read-only',
      defaultSubagentModel: 'provider-a/model-b',
    });

    const port = { available: () => true, request: vi.fn(async () => 'rejected' as const) };
    service.setApprovalPort(port);
    const prepared = preparedFixture();
    await expect(service.authorize(parent(), { operation: 'create' }, prepared, new AbortController().signal, {
      opts: { origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-bypass' },
    })).resolves.toBe(prepared);
    expect(port.request).not.toHaveBeenCalled();

    await service.close();
    const reloaded = new WorkflowService(context(), home);
    services.push(reloaded);
    expect(reloaded.getSettings()).toEqual(updated);
  });

  it('keeps ZCode confirmation active in danger-full-access preset when a panel subscriber is present', async () => {
    const service = newService();
    const neverParent = {
      id: 'parent',
      options: { provider: 'provider-a', model: 'model-a' },
      session: {
        header: { cwd },
        events: [
          { type: 'permission/preset', data: { preset: 'danger-full-access' } },
          { type: 'approval/policy', data: { policy: 'never' } },
          { type: 'sandbox/mode', data: { mode: 'danger-full-access' } },
        ],
      },
    };
    const rejectingPort = { available: () => true, request: vi.fn(async () => 'rejected' as const) };
    service.setApprovalPort(rejectingPort);

    // Without panel subscribers (headless): still fails closed via host approvalPort.
    await expect(service.authorize(neverParent, { operation: 'create' }, preparedFixture(), new AbortController().signal, {
      opts: { origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-headless' },
    })).rejects.toThrow(/declined/i);
    expect(rejectingPort.request).toHaveBeenCalledOnce();

    // With panel subscriber (chat card / WorkflowCenter): presents confirmation workflow and applies adjustment.
    service.subscribePanel('peer-1');
    const pending = service.authorize(neverParent, { operation: 'create' }, preparedFixture(), new AbortController().signal, {
      opts: { origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-gui' },
    });
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    const approval = service.pendingApprovals('parent')[0]!;
    await service.approve('parent', approval.id, 'allow', undefined, {
      subagent_permission: 'read-only',
      subagent_model: 'provider-a/model-b',
      max_concurrency: 3,
    });
    const resolved = await pending;
    expect(resolved.max).toBe(3);
    expect(resolved.meta.subagentPermission).toBe('read-only');
    expect(resolved.meta.subagentModel).toBe('provider-a/model-b');
  });

  it('enforces triggerMode onDemand and disabled tool gates with /workflow session activation', async () => {
    const service = newService();
    const denySpy = vi.fn();
    const liftSpy = vi.fn();
    const restrictiveAgent = {
      id: 'sess-gate',
      options: { provider: 'provider-a', model: 'model-a' },
      session: { header: { cwd } },
      ctx: {
        tools: {
          view: () => ({ restrictableNames: new Set(['CreateWorkflow', 'ListWorkflowRuns']) }),
          restrict: (filter: unknown) => { denySpy(filter); return liftSpy; },
        },
      },
    };

    await service.updateSettings({ triggerMode: 'onDemand' });
    service.syncSessionToolGate(restrictiveAgent);
    expect(denySpy).toHaveBeenCalledWith({ deny: ['CreateWorkflow', 'ListWorkflowRuns'] });
    expect(() => service.assertToolExecutionAllowed(restrictiveAgent, 'CreateWorkflow')).toThrow(/onDemand/);

    service.activateSession('sess-gate');
    expect(liftSpy).toHaveBeenCalledOnce();
    expect(() => service.assertToolExecutionAllowed(restrictiveAgent, 'CreateWorkflow')).not.toThrow();

    await service.updateSettings({ triggerMode: 'disabled' });
    expect(() => service.assertToolExecutionAllowed(restrictiveAgent, 'CreateWorkflow')).toThrow(/disabled/);
  });
});
