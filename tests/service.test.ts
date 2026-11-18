import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunRecord } from '@zcode/dynamic-workflow';
import { CompileError, compile } from '../src/core/compile.js';
import { SqliteJournal } from '../src/journal/sqlite.js';
import { WorkflowService } from '../src/host/service.js';
import {
  captureSnippetLog, collectSnippetLogs, holeNotification, normalizeSnippetTimeout, snippetArtifactOversize,
} from '../src/host/service.js';

let root: string;
let cwd: string;
let home: string;
const services: WorkflowService[] = [];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwf-service-'));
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
      listModels: async () => [{ id: 'model-a', name: 'Model A' }],
    },
    logger: { warn: () => {} },
  };
}

function newService() {
  const service = new WorkflowService(context(), home);
  services.push(service);
  return service;
}

function parent(id = 'parent') {
  return { id, options: { provider: 'provider-a', model: 'model-a' }, session: { header: { cwd } } };
}

function runRecord(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    runId: 'run-1', parentSessionId: 'parent', cwd, caps: { maxConcurrency: 2 }, spentTokens: 0,
    status: 'running', scriptText: 'return 1;', scriptHash: compile('return 1;').hash, args: {},
    ...overrides,
  };
}

function stubApproval(service: WorkflowService) {
  (service as any).authorize = vi.fn(async (_parent: unknown, _input: unknown, prepared: unknown) => prepared);
}

function stubLaunch(service: WorkflowService) {
  const launch = vi.fn(async (_parent: unknown, prepared: any, runId: string) => ({ runId }));
  (service as any).launch = launch;
  return launch;
}

describe('create: drafts and outputs', () => {
  it('writes the inline draft before compiling and names it on failure', async () => {
    const service = newService();
    const launch = stubLaunch(service);
    stubApproval(service);
    const script = 'const value: = 1;\nreturn value;';
    const result = await service.create(parent(), { name: 'Broken one', script }, new AbortController().signal);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(typeof result.diagnostics[0]!.code).toBe('number');
    expect(result.response).toContain('The workflow script has errors:');
    expect(result.response).toContain('The draft is saved at .dsh/workflow-drafts/');
    const directory = path.join(cwd, '.dsh', 'workflow-drafts');
    const files = await fs.readdir(directory);
    expect(files).toContain('.gitignore');
    const draft = files.find(file => file.endsWith('.ts'))!;
    expect(await fs.readFile(path.join(directory, draft), 'utf8')).toBe(script);
    expect(result.response).toContain(draft);
    expect(launch).not.toHaveBeenCalled();
  });

  it('returns the official backgrounded output and records the draft as scriptPath', async () => {
    const service = newService();
    const launch = stubLaunch(service);
    stubApproval(service);
    const script = 'return 1;';
    const result = await service.create(parent(), { name: 'Good one', script }, new AbortController().signal);
    expect(result).toMatchObject({ ok: true, status: 'backgrounded', diagnostics: [] });
    expect(result.backgroundTaskId).toMatch(/^dwfrun-/);
    expect(result.response).toContain(`with ID: ${result.backgroundTaskId}`);
    expect(result.response).toContain('Do not wait for it or poll it');
    const prepared = launch.mock.calls[0]![1];
    expect(prepared.scriptPath).toContain(path.join('.dsh', 'workflow-drafts'));
    expect(prepared.meta.scriptPath).toBe(prepared.scriptPath);
    expect(await fs.readFile(prepared.scriptPath, 'utf8')).toBe(script);
  });

  it('writes a working copy for saved sources and uses it as scriptPath', async () => {
    const service = newService();
    const launch = stubLaunch(service);
    stubApproval(service);
    const script = 'const answer = args.topic;\nreturn answer;';
    await service.saved.save(cwd, 'base', 'project', {
      description: 'Base workflow',
      args: { topic: { type: 'string', required: true } },
    }, script);
    const result = await service.create(parent(), { saved: { name: 'base', args: { topic: 'x' } } }, new AbortController().signal);
    expect(result.ok).toBe(true);
    const prepared = launch.mock.calls[0]![1];
    expect(path.basename(prepared.scriptPath)).toMatch(/^saved-base-[a-f0-9]{8}\.ts$/);
    expect(await fs.readFile(prepared.scriptPath, 'utf8')).toBe(script);
    expect(prepared.args).toEqual({ topic: 'x' });
  });

  it('uses a path source directly without writing a draft', async () => {
    const service = newService();
    const launch = stubLaunch(service);
    stubApproval(service);
    const script = 'return 1;';
    const file = path.join(cwd, 'user-script.ts');
    await fs.writeFile(file, script, 'utf8');
    const result = await service.create(parent(), { path: 'user-script.ts' }, new AbortController().signal);
    expect(result.ok).toBe(true);
    const prepared = launch.mock.calls[0]![1];
    expect(prepared.scriptPath).toBe(await fs.realpath(file));
    await expect(fs.readdir(path.join(cwd, '.dsh', 'workflow-drafts'))).rejects.toThrow();
  });

  it('rejects ambiguous, missing, and inline args sources', async () => {
    const service = newService();
    await expect(service.create(parent(), { script: 'return 1;', path: 'x.ts' }, new AbortController().signal)).rejects.toThrow('exactly one');
    await expect(service.create(parent(), {}, new AbortController().signal)).rejects.toThrow('No workflow source');
    await expect(service.create(parent(), { script: 'return 1;', args: { x: 1 } }, new AbortController().signal)).rejects.toThrow('inline');
  });

  it('writes an inline amend draft before compiling and names it on failure', async () => {
    const service = newService();
    const launch = stubLaunch(service);
    stubApproval(service);
    const script = 'return 1;';
    service.journal.createRun(runRecord({ runId: 'amend-bad', status: 'completed', scriptText: script, scriptHash: compile(script).hash }));
    const bad = 'const value: = 1;';
    const result = await service.amend(parent(), { run_id: 'amend-bad', script: bad }, new AbortController().signal);
    expect(result.ok).toBe(false);
    expect(result.response).toContain('The draft is saved at .dsh/workflow-drafts/');
    const directory = path.join(cwd, '.dsh', 'workflow-drafts');
    const files = await fs.readdir(directory);
    const draft = files.find(file => file.endsWith('.ts'))!;
    expect(await fs.readFile(path.join(directory, draft), 'utf8')).toBe(bad);
    expect(launch).not.toHaveBeenCalled();
  });

  it('turns an unresolvable subagent model into a 9011 diagnostic', async () => {
    const service = newService();
    stubLaunch(service);
    stubApproval(service);
    const result = await service.create(parent(), { script: 'return 1;', subagent_model: 'missing-model' }, new AbortController().signal);
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]).toMatchObject({ code: 9011 });
    expect(result.diagnostics[0]!.message).toContain('unavailable');
  });
});

describe('snippet evaluation', () => {
  it('returns source-missing and source-conflict diagnostics', async () => {
    const service = newService();
    const missing = await service.snippet(parent(), {}, new AbortController().signal);
    expect(missing.ok).toBe(false);
    expect(missing.diagnostics[0]!.message).toContain('source-missing');
    expect(missing.logs).toEqual([]);
    const conflict = await service.snippet(parent(), { code: 'return 1;', path: 'x.ts' }, new AbortController().signal);
    expect(conflict.ok).toBe(false);
    expect(conflict.diagnostics[0]!.message).toContain('source-conflict');
  });

  it('returns compile diagnostics without opening an approval', async () => {
    const service = newService();
    const authorize = vi.fn();
    (service as any).authorize = authorize;
    const result = await service.snippet(parent(), { code: 'const x: = 1;' }, new AbortController().signal);
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]!.code).toBeTypeOf('number');
    expect(result.response).toContain('The snippet has errors:');
    expect(authorize).not.toHaveBeenCalled();
  });

  it('caps logs at 100 entries and 2048 characters', () => {
    const logs: string[] = [];
    let truncated = false;
    for (let index = 0; index < 101; index += 1) captureSnippetLog(logs, { type: 'log', message: `entry-${index}` }, () => { truncated = true; });
    expect(logs).toHaveLength(100);
    expect(truncated).toBe(true);
    const long: string[] = [];
    let longTruncated = false;
    captureSnippetLog(long, { type: 'log', message: 'x'.repeat(3000) }, () => { longTruncated = true; });
    expect(long[0]!.length).toBe(2048);
    expect(longTruncated).toBe(true);
    captureSnippetLog(long, { type: 'report', message: 'ignored' }, () => { throw new Error('must not truncate'); });
    expect(long).toHaveLength(1);
  });

  it('reads log events from the transient journal with the 100 x 2048 bound', () => {
    const journal = new SqliteJournal(':memory:');
    try {
      journal.createRun(runRecord());
      for (let index = 0; index < 101; index += 1) journal.appendEvent('run-1', { type: 'log', message: `entry-${index}` });
      const collected = collectSnippetLogs(journal, 'run-1');
      expect(collected.logs).toHaveLength(100);
      expect(collected.truncated).toBe(true);
      journal.createRun(runRecord({ runId: 'long-run' }));
      journal.appendEvent('long-run', { type: 'log', message: 'y'.repeat(3000) });
      const long = collectSnippetLogs(journal, 'long-run');
      expect(long.logs[0]!.length).toBe(2048);
      expect(long.truncated).toBe(true);
    } finally { journal.close(); }
  });

  it('rejects a return value over 256 KiB and normalizes the wall clock', () => {
    expect(snippetArtifactOversize(undefined)).toBeUndefined();
    expect(snippetArtifactOversize('small')).toBeUndefined();
    expect(snippetArtifactOversize('x'.repeat(300 * 1024))).toBeGreaterThan(256 * 1024);
    expect(normalizeSnippetTimeout(undefined)).toBe(60_000);
    expect(normalizeSnippetTimeout(1)).toBe(1_000);
    expect(normalizeSnippetTimeout(9_999_999)).toBe(600_000);
    expect(normalizeSnippetTimeout(1_500)).toBe(1_500);
  });

  it('passes ServiceCallOptions through to the snippet approval', async () => {
    const service = newService();
    const authorize = vi.fn(async () => { throw new Error('approval reached'); });
    (service as any).authorize = authorize;
    await expect(service.snippet(parent(), {
      code: 'const result = await world.run("echo", ["hi"]);\nreturn result;',
      timeoutMs: 5_000,
    }, new AbortController().signal, {
      origin: 'tool', toolName: 'EvalWorkflowSnippet', toolCallId: 'call-eval',
    })).rejects.toThrow('approval reached');
    expect(authorize).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ operation: 'eval' }),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ opts: { origin: 'tool', toolName: 'EvalWorkflowSnippet', toolCallId: 'call-eval' } }),
    );
  });
});

describe('hole notifications', () => {
  it('names the site id, draft path, line, prompt and neighbouring phases', () => {
    const text = holeNotification({
      runId: 'dwfrun-1', siteId: 'hole#21b40fca', name: 'pick', type: 'string', line: 12,
      draftPath: '.dsh/workflow-drafts/review-abc.ts', before: 'plan', after: 'review', prompt: 'Pick one',
    });
    expect(text).toContain('"pick"');
    expect(text).toContain('hole#21b40fca');
    expect(text).toContain('type string');
    expect(text).toContain('line 12 of .dsh/workflow-drafts/review-abc.ts');
    expect(text).toContain('phase before plan');
    expect(text).toContain('phase after review');
    expect(text).toContain('FillWorkflowHole with hole_id hole#21b40fca');
    expect(text).toContain('Prompt: Pick one');
  });
});

describe('save workflow', () => {
  it('saves from script_path, stripping the metadata block', async () => {
    const service = newService();
    stubApproval(service);
    const file = path.join(cwd, 'draft.ts');
    await fs.writeFile(file, '/* zcode-workflow\ndescription: From the file\n*/\nreturn 7;', 'utf8');
    const result = await service.save(parent(), {
      name: 'from-path', description: 'From the call', scope: 'project', script_path: 'draft.ts',
    }, new AbortController().signal);
    expect(result).toMatchObject({ ok: true, name: 'from-path', scope: 'project' });
    const text = await fs.readFile(result.path, 'utf8');
    expect(text).toContain('description: From the call');
    expect(text).not.toContain('From the file');
    expect(text.trimEnd().endsWith('return 7;')).toBe(true);
  });

  it('requires scope and rejects an inline metadata block', async () => {
    const service = newService();
    await expect(service.save(parent(), { name: 'x', description: 'x', script: 'return 1;' } as any, new AbortController().signal)).rejects.toThrow('scope');
    const result = await service.save(parent(), {
      name: 'x', description: 'x', scope: 'project', script: '/* zcode-workflow\ndescription: x\n*/\nreturn 1;',
    }, new AbortController().signal);
    expect(result.ok).toBe(false);
    expect(result.response).toContain('metadata block');
  });

  it('writes the planned path and reports overwritten', async () => {
    const service = newService();
    stubApproval(service);
    const first = await service.save(parent(), { name: 'twice', description: 'One', scope: 'project', script: 'return 1;' }, new AbortController().signal);
    expect(first.ok).toBe(true);
    expect(first.overwritten).toBeUndefined();
    const second = await service.save(parent(), { name: 'twice', description: 'Two', scope: 'project', script: 'return 2;' }, new AbortController().signal);
    expect(second.ok).toBe(true);
    expect(second.overwritten).toBe(true);
    expect(second.path).toBe(first.path);
  });
});

describe('list projection', () => {
  function seedRun(service: WorkflowService, runId: string, owner: string, status: RunRecord['status'] = 'running') {
    service.journal.createRun(runRecord({ runId, parentSessionId: owner, status }));
    service.journal.appendEvent(runId, { type: 'run-started', runId, caps: { maxConcurrency: 2 } });
    service.journal.appendEvent(runId, { type: 'log', message: `log-${runId}` });
    service.journal.putActor({ runId, siteId: 'actor#1', ordinal: 1, name: 'Worker' });
    service.journal.putNode({ runId, siteId: 'ask#1', ordinal: 1, kind: 'ask', inputHash: 'h', status: 'running', actorSiteId: 'actor#1', actorOrdinal: 1, actorSeq: 0 });
  }

  it('lists runs by project cwd across sessions and strips UI-only fields from the tool projection', async () => {
    const service = newService();
    seedRun(service, 'run-a', 'parent');
    seedRun(service, 'run-b', 'sibling');
    const tool = await service.list(parent(), { projection: 'tool' }) as any;
    expect(tool.runs).toHaveLength(2);
    expect(tool.cursor).toBeUndefined();
    expect(tool.approvals).toBeUndefined();
    expect(tool.runs[0].progress).toBeUndefined();
    expect(tool.runs[0].ownerSessionId).toBeUndefined();
    const owned = Object.fromEntries(tool.runs.map((row: any) => [row.runId, row.ownedByThisSession]));
    expect(owned).toEqual({ 'run-a': true, 'run-b': false });
    const ui = await service.list(parent(), { projection: 'ui' }) as any;
    expect(ui.cursor).toBeTypeOf('number');
    expect(ui.approvals).toEqual([]);
    expect(ui.runs.find((r: any) => r.runId === 'run-b')?.ownerSessionId).toBe('sibling');
    expect(ui.runs[0].progress).toMatchObject({ nodesObserved: 1, nodesRunning: 1 });
    expect(ui.runs[0].actorsSummary).toEqual([{ name: 'Worker', state: 'executing' }]);
    expect(ui.runs[0].lastEvent).toMatchObject({ type: 'log' });
  });

  it('clamps limit to 1..50, defaults to 20, and reports truncated', async () => {
    const service = newService();
    for (let index = 0; index < 3; index += 1) seedRun(service, `run-${index}`, 'parent');
    const one = await service.list(parent(), { projection: 'tool', limit: 0 }) as any;
    expect(one.runs).toHaveLength(1);
    expect(one.truncated).toBe(true);
    const all = await service.list(parent(), { projection: 'tool', limit: 999 }) as any;
    expect(all.runs).toHaveLength(3);
    expect(all.truncated).toBeUndefined();
    const filtered = await service.list(parent(), { projection: 'tool', statuses: ['completed'] }) as any;
    expect(filtered.runs).toEqual([]);
  });

  it('marks a running run of this session without a live engine as possibly interrupted after reconciliation ran', async () => {
    const service = newService();
    await service.list(parent(), { projection: 'tool' }); // 消费掉一次收敛
    seedRun(service, 'run-a', 'parent');
    const tool = await service.list(parent(), { projection: 'tool' }) as any;
    expect(tool.runs[0].possiblyInterrupted).toBe(true);
  });
});

describe('run reconciliation', () => {
  it('never touches another session\'s runs, and interrupts its own stale runs once', async () => {
    const first = newService();
    first.journal.createRun(runRecord({ runId: 'foreign', parentSessionId: 'other', status: 'running' }));
    const second = newService();
    second.journal.createRun(runRecord({ runId: 'mine', parentSessionId: 'second', status: 'running' }));
    second.journal.putQuestion('dwfq-1', 'mine', { qid: 'dwfq-1', question: 'Q', status: 'waiting', actorSiteId: 'actor#1', actorOrdinal: 1 });
    await second.list({ id: 'second' }, { projection: 'tool' });
    expect(second.journal.getRun('foreign')!.status).toBe('running');
    expect(second.journal.getRun('mine')!.status).toBe('stopped');
    expect(second.journal.getRun('mine')!.stopReason).toBe('interrupted');
    expect((second.journal.getQuestion<any>('dwfq-1')).status).toBe('interrupted');
    // 幂等：第二次调用不再改写（把状态改回 running 也不会被再次收敛）。
    second.journal.updateRunStatus('mine', 'running');
    await second.list({ id: 'second' }, { projection: 'tool' });
    expect(second.journal.getRun('mine')!.status).toBe('running');
  });

  it('reconciles each owner once, so one session cannot stop another session\'s runs', async () => {
    const service = newService();
    service.journal.createRun(runRecord({ runId: 'a-stale', parentSessionId: 'owner-a', status: 'running' }));
    service.journal.createRun(runRecord({ runId: 'b-stale', parentSessionId: 'owner-b', status: 'running' }));
    await service.list({ id: 'owner-a' }, { projection: 'tool' });
    expect(service.journal.getRun('a-stale')).toMatchObject({ status: 'stopped', stopReason: 'interrupted' });
    expect(service.journal.getRun('b-stale')!.status).toBe('running');
    await service.list({ id: 'owner-b' }, { projection: 'tool' });
    expect(service.journal.getRun('b-stale')).toMatchObject({ status: 'stopped', stopReason: 'interrupted' });
  });

  it('re-delivers a pending cold-start notice once per owner', async () => {
    const followup = vi.fn();
    const owner = { id: 'owner-a', options: {}, session: { header: { cwd } }, followup };
    const service = new WorkflowService({
      ...context(),
      agents: { get: (id: string) => (id === 'owner-a' ? owner : undefined) },
    }, home);
    services.push(service);
    service.journal.createRun(runRecord({ runId: 'notice-run', parentSessionId: 'owner-a', status: 'completed' }));
    service.journal.markNotice('notice-run', 'pending');
    await service.list({ id: 'owner-a' }, { projection: 'tool' });
    await vi.waitFor(() => expect(followup).toHaveBeenCalled());
    expect(service.journal.notice('notice-run')).toBe('delivered');
    const delivered = followup.mock.calls.length;
    await service.list({ id: 'owner-a' }, { projection: 'tool' });
    expect(followup.mock.calls.length).toBe(delivered);
  });
});

describe('read and control surfaces', () => {
  it('serves artifact bytes only for owned runs', async () => {
    const service = newService();
    const hash = 'a'.repeat(64);
    service.journal.createRun(runRecord({ runId: 'artifact-run', status: 'completed' }));
    service.journal.putNode({
      runId: 'artifact-run', siteId: 'artifact#1', ordinal: 1, kind: 'artifact', inputHash: 'h', status: 'completed',
      result: { id: 'report', kind: 'markdown', version: 1, uri: `dsh-workflow-artifact:${hash}.md` },
    });
    const directory = path.join(home, 'dsh-workflow', 'artifacts');
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, `${hash}.md`), '# hello', 'utf8');
    const result = await service.artifact('parent', 'artifact-run', 'report', 1) as any;
    expect(Buffer.from(result.base64, 'base64').toString('utf8')).toBe('# hello');
    await expect(service.artifact('sibling', 'artifact-run', 'report', 1)).rejects.toThrow('not owned');
  });

  it('reads report items for one preset artifact', async () => {
    const service = newService();
    service.journal.createRun(runRecord({ runId: 'reports', status: 'completed' }));
    for (let index = 0; index < 3; index += 1) {
      service.journal.putNode({ runId: 'reports', siteId: 'report#1', ordinal: index + 1, kind: 'report', inputHash: 'h', status: 'completed', artifactId: 'chart#1', result: { index } });
    }
    const result = await service.reportItems(parent(), 'reports', 'chart#1');
    expect(result.items).toEqual([{ index: 0 }, { index: 1 }, { index: 2 }]);
    expect(result.truncated).toBeUndefined();
  });

  it('truncates report items at 256 and says so', async () => {
    const service = newService();
    service.journal.createRun(runRecord({ runId: 'reports-big', status: 'completed' }));
    for (let index = 0; index < 257; index += 1) {
      service.journal.putNode({ runId: 'reports-big', siteId: 'report#1', ordinal: index + 1, kind: 'report', inputHash: 'h', status: 'completed', artifactId: 'board#1', result: { index } });
    }
    const result = await service.reportItems(parent(), 'reports-big', 'board#1');
    expect(result.items).toHaveLength(256);
    expect(result.truncated).toBe(true);
  });

  it('answers a question by qid across sessions of the same project', async () => {
    const service = newService();
    service.journal.createRun(runRecord({ runId: 'asked', parentSessionId: 'other', status: 'running' }));
    let delivered: string | undefined;
    (service.questions as any).set('dwfq-9', {
      runId: 'asked',
      record: {
        id: 'dwfq-9', qid: 'dwfq-9', runId: 'asked', actor: 'actor#1@1', question: 'Q',
        askedAt: 1, createdAt: 1, status: 'waiting', actorSiteId: 'actor#1', actorOrdinal: 1,
      },
      resolve: (value: string) => { delivered = value; },
      reject: () => {},
    });
    const result = await service.answer(parent(), 'dwfq-9', 'because');
    expect(result).toEqual({ ok: true, qid: 'dwfq-9', response: expect.stringContaining('Answer delivered') });
    expect(delivered).toBe('because');
    expect((service.journal.getQuestion<any>('dwfq-9')).status).toBe('answered');
  });

  it('registers and unregisters panel subscriptions', () => {
    const service = newService();
    const id = service.subscribePanel('peer-1');
    expect(id).toMatch(/^dwfsub-/);
    expect(service.panels.get(id)).toBe('peer-1');
    service.unsubscribePanel(id);
    expect(service.panels.has(id)).toBe(false);
  });

  it('closes idempotently', async () => {
    const service = newService();
    await expect(service.close()).resolves.toBeUndefined();
    await expect(service.close()).resolves.toBeUndefined();
    services.splice(services.indexOf(service), 1);
  });

  it('enforces the project cwd on runForProject', async () => {
    const service = newService();
    service.journal.createRun(runRecord({ runId: 'elsewhere', cwd: path.join(root, 'other') }));
    expect(() => service.runForProject(parent(), 'elsewhere')).toThrow('another project');
  });

  it('reads a run whose session is not open instead of calling it another project', async () => {
    const service = newService();
    service.journal.createRun(runRecord({ runId: 'cold', cwd: path.join(root, 'other') }));
    // A closed conversation degrades to its id string and `cwdOf` can only fall back to the
    // process directory, so the project check must yield to the run's own cwd.
    expect(service.isSessionClosed('session-closed')).toBe(true);
    expect(service.isSessionClosed(parent())).toBe(false);
    expect(service.runForProject('session-closed', 'cold').runId).toBe('cold');
  });

  it('builds an amend cache with the completed prefix and a quiesced in-flight ask', () => {
    const service = newService();
    service.journal.createRun(runRecord({ runId: 'cache-run' }));
    service.journal.putActor({ runId: 'cache-run', siteId: 'actor#1', ordinal: 1, name: 'Worker', sessionId: 'session-1', persona: { name: 'Worker' } });
    service.journal.putNode({ runId: 'cache-run', siteId: 'ask#1', ordinal: 1, kind: 'ask', inputHash: 'h1', status: 'completed', actorSiteId: 'actor#1', actorOrdinal: 1, actorSeq: 0, result: 'first', messageBoundary: 3 });
    service.journal.putNode({ runId: 'cache-run', siteId: 'ask#2', ordinal: 1, kind: 'ask', inputHash: 'h2', status: 'running', actorSiteId: 'actor#1', actorOrdinal: 1, actorSeq: 1, messageBoundary: 5 });
    const cache = service.importCache('cache-run');
    expect(cache.actors.get('Worker')).toMatchObject({
      transcriptSourceSessionId: 'session-1',
      entries: [{ inputHash: 'h1', result: 'first', messageBoundary: 3 }],
      inFlight: { inputHash: 'h2', messageBoundary: 5 },
    });
  });

  it('refuses a resume whose stored hash or script no longer matches', async () => {
    const service = newService();
    service.journal.createRun(runRecord({ runId: 'mismatch', scriptHash: 'not-the-hash' }));
    await expect(service.resume(parent(), 'mismatch', new AbortController().signal)).rejects.toThrow('script_mismatch');
    service.journal.createRun(runRecord({ runId: 'broken', status: 'stopped', scriptText: 'const x: = 1;', scriptHash: 'whatever' }));
    await expect(service.resume(parent(), 'broken', new AbortController().signal)).rejects.toThrow('compile_failed');
  });

  it('notifies with a bounded user message even when the host lacks dsh-llm', async () => {
    const service = newService();
    const followup = vi.fn();
    service.notify({ ...parent(), followup }, 'x'.repeat(3000));
    await vi.waitFor(() => expect(followup).toHaveBeenCalledOnce());
    const message = followup.mock.calls[0]![0];
    expect(message.role).toBe('user');
    expect(message.content[0].text.length).toBe(2048);
    expect(message.source).toMatchObject({ kind: 'agent-message', senderSessionId: 'parent' });
  });

  it('lists pending approvals for the UI and rejects them on close', async () => {
    const service = newService();
    const prepared = {
      compilation: compile('return 1;'), args: {}, meta: { graph: {}, modelBindings: {}, defaultRoute: { provider: '', model: '' }, createdAt: 1 },
      name: 'Pending', max: 2, defaultConcurrency: 8, holes: [], modelBindings: {},
    };
    const pending = service.authorize(parent(), { operation: 'create' }, prepared, new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' },
    });
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    const listed = await service.list(parent(), { projection: 'ui' }) as any;
    expect(listed.approvals).toEqual([expect.objectContaining({ name: 'Pending', allowAlways: 'session', operation: 'create' })]);
    await service.close();
    await expect(pending).rejects.toThrow('unloaded');
    services.splice(services.indexOf(service), 1);
  });

  it('settles a bridged host approval as cancelled when the service closes', async () => {
    const service = newService();
    service.setApprovalPort({
      available: () => true,
      request: request => service.presentApprovalRequest({
        agent: request.agent, toolName: request.toolName, callId: request.callId, signal: request.signal,
      }),
    });
    const prepared = {
      compilation: compile('return 1;'), args: {}, meta: { graph: {}, modelBindings: {}, defaultRoute: { provider: '', model: '' }, createdAt: 1 },
      name: 'Bridged', max: 2, defaultConcurrency: 8, holes: [], modelBindings: {},
    };
    const pending = service.authorize(parent(), { operation: 'create' }, prepared, new AbortController().signal, {
      policy: { ask: true, allowAlways: 'session' },
      opts: { origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-close' },
    });
    await vi.waitFor(() => expect(service.pendingApprovals('parent')).toHaveLength(1));
    await service.close();
    await expect(pending).rejects.toBeDefined();
    expect(service.hostPending.size).toBe(0);
    expect(service.approvals.size).toBe(0);
    services.splice(services.indexOf(service), 1);
  });

  it('keeps diagnostic codes on CompileError', () => {
    try { compile('const value: = 1;'); throw new Error('compile should have failed'); }
    catch (error) {
      expect(error).toBeInstanceOf(CompileError);
      expect(typeof (error as CompileError).diagnostics[0]!.code).toBe('number');
    }
  });

  it('handles non-JSON values safely in snippetArtifactOversize', () => {
    expect(snippetArtifactOversize(() => 'ignored')).toBeUndefined();
    expect(snippetArtifactOversize(Symbol('x'))).toBeUndefined();
  });

  it('resolves actor transcripts by site@ordinal or sessionId and handles missing sessions', async () => {
    const service = newService();
    const observeSession = vi.fn(async (id: string) => ({
      events: [
        { type: 'turn/start', turn: 1 },
        { type: 'user/message', content: `hi ${id}` },
        { type: 'assistant/message', content: 'ok' },
      ],
      [Symbol.dispose]() {},
    }));
    (service as any).ctx = { ...(service as any).ctx, sessionQuery: { observeSession } };
    service.journal.createRun(runRecord({ runId: 'tx-run' }));
    service.journal.putActor({ runId: 'tx-run', siteId: 'actor#1', ordinal: 1, name: 'Writer', sessionId: 'session-1', persona: { name: 'Writer' } });
    service.journal.putActor({ runId: 'tx-run', siteId: 'actor#2', ordinal: 1, name: 'Unstarted', persona: { name: 'Unstarted' } });

    const byKey = await service.transcript('parent', 'tx-run', 'actor#1@1');
    expect(byKey).toEqual({
      sessionId: 'session-1',
      events: [
        { type: 'user/message', content: 'hi session-1' },
        { type: 'assistant/message', content: 'ok' },
      ],
    });
    const bySession = await service.transcript('parent', 'tx-run', 'session-1');
    expect(bySession.sessionId).toBe('session-1');
    expect(observeSession).toHaveBeenCalledTimes(2);
    expect(observeSession).toHaveBeenCalledWith('session-1', { projectionMode: 'none' });

    await expect(service.transcript('parent', 'tx-run', 'actor#2@1')).resolves.toEqual({ sessionId: 'actor#2@1', events: [] });
    expect(observeSession).toHaveBeenCalledTimes(2);

    await expect(service.transcript('parent', 'tx-run', 'missing')).rejects.toThrow('Actor does not belong to this workflow');
  });
});
