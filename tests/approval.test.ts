import { describe, expect, it, vi } from 'vitest';
import { WorkflowService } from '../src/host/service.js';
import { compile } from '../src/core/compile.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function serviceFixture() {
  const service: any = Object.create(WorkflowService.prototype);
  const run = {
    runId: 'run-1', status: 'stopped', scriptText: 'return 1;',
    scriptHash: compile('return 1;').hash, caps: { maxConcurrency: 2 }, args: {},
    parentSessionId: 'parent', name: 'test',
  };
  const meta = { graph: {}, defaultRoute: {}, modelBindings: {}, createdAt: 1 };
  Object.assign(service, {
    active: new Map(),
    journal: {
      metadata: vi.fn(() => meta),
      getRun: vi.fn(() => run),
    },
    assertRun: vi.fn(() => run),
    publish: vi.fn(),
    launch: vi.fn(async () => ({ runId: 'successor', status: 'running' })),
    importCache: vi.fn(() => ({ actors: new Map(), world: new Map() })),
    prepare: vi.fn(async (_parent: unknown, input: any) => ({
      compilation: compile(input.script ?? 'return 1;'), args: {}, meta, name: input.name ?? 'test', max: input.max_concurrency ?? 2,
    })),
  });
  return { service, run, meta };
}

describe('workflow mutation approval boundary', () => {
  it('does not resume a stopped run until an owner resolves its approval', async () => {
    const { service } = serviceFixture();
    const approval = deferred<any>();
    service.authorize = vi.fn(() => approval.promise);
    const parent = { id: 'parent' };
    const operation = service.resume(parent, 'run-1', new AbortController().signal);
    await Promise.resolve();
    expect(service.authorize).toHaveBeenCalledOnce();
    expect(service.launch).not.toHaveBeenCalled();
    approval.resolve({ compilation: compile('return 1;'), args: {}, meta: service.journal.metadata(), name: 'test', max: 2 });
    await expect(operation).resolves.toMatchObject({ runId: 'successor' });
    expect(service.launch).toHaveBeenCalledOnce();
  });

  it('does not launch an amended successor until an owner resolves its approval', async () => {
    const { service } = serviceFixture();
    const approval = deferred<any>();
    const prepared = { compilation: compile('return 2;'), args: {}, meta: service.journal.metadata(), name: 'test', max: 2 };
    service.prepare.mockResolvedValue(prepared);
    service.authorize = vi.fn(() => approval.promise);
    const operation = service.amend({ id: 'parent' }, { run_id: 'run-1', script: 'return 2;' }, new AbortController().signal);
    await Promise.resolve(); await Promise.resolve();
    expect(service.authorize).toHaveBeenCalledOnce();
    expect(service.launch).not.toHaveBeenCalled();
    approval.resolve(prepared);
    await expect(operation).resolves.toMatchObject({ runId: 'successor' });
    expect(service.launch).toHaveBeenCalledOnce();
  });

  it('allows the explicit user-confirmed path to resume without opening another approval', async () => {
    const { service } = serviceFixture();
    service.authorize = vi.fn();
    await service.resume({ id: 'parent' }, 'run-1', new AbortController().signal, true);
    expect(service.authorize).not.toHaveBeenCalled();
    expect(service.launch).toHaveBeenCalledOnce();
  });

  it('rejects a stale resume approval if another run starts first', async () => {
    const { service } = serviceFixture();
    const approval = deferred<any>();
    service.authorize = vi.fn(() => approval.promise);
    const operation = service.resume({ id: 'parent' }, 'run-1', new AbortController().signal);
    await Promise.resolve();
    service.active.set('run-1', { engine: {} });
    approval.resolve({ compilation: compile('return 1;'), args: {}, meta: service.journal.metadata(), name: 'test', max: 2 });
    await expect(operation).rejects.toThrow('Workflow changed while resume was awaiting approval');
    expect(service.launch).not.toHaveBeenCalled();
  });

  it('does not splice a workflow hole until an owner approves the filled source', async () => {
    const { service, run } = serviceFixture();
    const source = 'return await hole<string>("decision");';
    const compilation = compile(source);
    run.status = 'running';
    run.scriptText = source;
    run.scriptHash = compilation.hash;
    const fillHole = vi.fn(() => ({ ok: true }));
    const active = { compilation, engine: { fillHole } };
    service.active.set(run.runId, active);
    const approval = deferred<any>();
    service.authorize = vi.fn(() => approval.promise);
    service.journal.setMetadata = vi.fn();
    service.prepare = vi.fn(async (_parent: unknown, input: any) => ({
      compilation: compile(input.script), args: {}, meta: service.journal.metadata(), name: 'test', max: 2,
    }));
    const operation = service.fill({ id: 'parent' }, run.runId, 'decision', 'return "approved";', new AbortController().signal);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(service.authorize).toHaveBeenCalledOnce();
    expect(fillHole).not.toHaveBeenCalled();
    approval.resolve({});
    await expect(operation).resolves.toEqual({ ok: true });
    expect(fillHole).toHaveBeenCalledOnce();
  });
});
