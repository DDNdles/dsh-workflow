import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collectSites, createWorkflowProgram, type RunRecord } from '@zcode/dynamic-workflow';
import { SqliteJournal } from '../src/journal/sqlite.js';
import {
  deriveLabel, indexEvents, projectError, projectNodes, rebuildHoles, summarize, toolSnapshot, uiSnapshot,
  type SnapshotService,
} from '../src/host/snapshot.js';
import { GET_WORKFLOW_RUN_OUTPUT_SCHEMA } from '../src/host/tool-contracts.js';
import { loadDshOutputValidator } from './helpers/fixtures.js';
import type { UiQuestion } from '../src/host/service-api.js';

const SCRIPT = 'const decision = await hole<string>("decision");\nreturn decision;';

let root: string;
let cwd: string;
let journal: SqliteJournal;
let service: SnapshotService;
let live: UiQuestion[];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwf-snapshot-'));
  cwd = path.join(root, 'project');
  await fs.mkdir(cwd, { recursive: true });
  journal = new SqliteJournal(':memory:');
  live = [];
  service = {
    journal,
    active: new Map(),
    defaultConcurrency: 8,
    cwdOf: () => cwd,
    sessionIdOf: () => 'parent',
    liveQuestions: () => live,
  };
});
afterEach(async () => {
  journal.close();
  await fs.rm(root, { recursive: true, force: true });
});

function createRun(overrides: Partial<RunRecord> = {}): RunRecord {
  const record: RunRecord = {
    runId: 'run-1', parentSessionId: 'parent', cwd, caps: { maxConcurrency: 4 }, spentTokens: 42,
    status: 'running', scriptText: SCRIPT, scriptHash: 'hash', name: 'Review run', args: {},
    ...overrides,
  };
  journal.createRun(record);
  return record;
}

function event(runId: string, value: any) {
  return journal.appendEvent(runId, value);
}

describe('run label derivation', () => {
  it('prefers a name, then the first non-empty non-comment script line, then the run id', () => {
    expect(deriveLabel({ runId: 'r', name: 'Named' } as RunRecord)).toEqual({ label: 'Named', labelSource: 'name' });
    expect(deriveLabel({ runId: 'r', scriptText: '// banner\r\n/* multi\r\nline */\r\n\r\nconst a = 1;' } as RunRecord)).toEqual({ label: 'const a = 1;', labelSource: 'script' });
    expect(deriveLabel({ runId: 'r', scriptText: '   \r\n// only comments' } as RunRecord)).toEqual({ label: 'r', labelSource: 'script' });
    expect(deriveLabel({ runId: 'r', name: '   ', scriptText: 'return 1;' } as RunRecord)).toEqual({ label: 'return 1;', labelSource: 'script' });
  });

  it('bounds a long script line to 80 characters', () => {
    const label = deriveLabel({ runId: 'r', scriptText: `return "${'x'.repeat(200)}";` } as RunRecord);
    expect(label.label.length).toBe(80);
  });
});

describe('tool snapshot projection', () => {
  it('projects a running run: usage, phases, subagents, log tail, holes and pending questions', async () => {
    const run = createRun();
    const hole = collectSites(createWorkflowProgram(SCRIPT)).holes[0]!;
    event(run.runId, { type: 'run-started', runId: run.runId, caps: { maxConcurrency: 4 } });
    event(run.runId, {
      type: 'run-launched', inputId: 'input-1', phaseNames: ['plan', 'review'], holes: [1],
      scriptPath: path.join(cwd, 'draft.ts'), subagentModel: 'provider-a/model-b', modelBindings: { fast: 'provider-a/model-b' },
    });
    event(run.runId, { type: 'actor-created', actor: { siteId: 'actor#1', ordinal: 1 }, name: 'Researcher' });
    event(run.runId, { type: 'node-queued', instance: { siteId: 'ask#1', ordinal: 1 }, kind: 'ask', actor: { siteId: 'actor#1', ordinal: 1 }, actorSeq: 0, phaseName: 'plan', instructionsHead: 'Find the bug' });
    event(run.runId, { type: 'node-dispatched', instance: { siteId: 'ask#1', ordinal: 1 }, kind: 'ask', actor: { siteId: 'actor#1', ordinal: 1 }, actorName: 'Researcher', actorPhaseName: 'plan', phaseName: 'plan' });
    event(run.runId, { type: 'phase-entered', name: 'plan', ordinal: 1 });
    event(run.runId, { type: 'node-progress', instance: { siteId: 'ask#1', ordinal: 1 }, turn: 1, toolCalls: 2, lastTool: { name: 'read', target: 'a.ts' } });
    event(run.runId, { type: 'hole-reached', instance: { siteId: hole.id, ordinal: 1 }, name: 'decision', prompt: 'Pick one' });
    event(run.runId, { type: 'node-settled', instance: { siteId: 'ask#1', ordinal: 1 }, outcome: 'ok' });
    event(run.runId, { type: 'log', message: 'starting' });
    journal.putNode({ runId: run.runId, siteId: 'ask#1', ordinal: 1, kind: 'ask', inputHash: 'h', status: 'completed', actorSiteId: 'actor#1', actorOrdinal: 1, actorSeq: 0, result: 'answer', stats: { tokens: 12, toolCalls: 2, turns: 1 }, messageBoundary: 4 });
    journal.putActor({ runId: run.runId, siteId: 'actor#1', ordinal: 1, name: 'Researcher', sessionId: 'session-1', resolvedModel: 'provider-a/model-a', persona: { name: 'Researcher' } });
    live = [{ qid: 'dwfq-1', actor: 'actor#1@1', actorName: 'Researcher', question: 'Which one?', askedAt: 10, actorSiteId: 'actor#1', actorOrdinal: 1, live: true }];
    (service.active as Map<string, any>).set(run.runId, { engine: { openHoles: () => [{ siteId: hole.id, ordinal: 1, name: 'decision', since: 123 }] } });

    const snapshot = await toolSnapshot(service, { id: 'parent' }, run);
    expect(snapshot).toMatchObject({
      runId: 'run-1', label: 'Review run', labelSource: 'name', status: 'running',
      ownedByThisSession: true,
      usage: { spentTokens: 42, nodesObserved: 1, nodesRunning: 0, nodesCompleted: 1, nodesFailed: 0 },
      maxConcurrency: 4, subagentModel: 'provider-a/model-b', modelBindings: { fast: 'provider-a/model-b' },
      scriptPath: 'draft.ts',
    });
    expect(snapshot.possiblyInterrupted).toBeUndefined();
    expect(snapshot.actors).toEqual([{ siteId: 'actor#1', ordinal: 1, name: 'Researcher' }]);
    expect(snapshot.logTail).toEqual([{ sequence: expect.any(Number), message: 'starting', at: expect.any(Number) }]);
    expect(snapshot.phases).toEqual([
      { name: 'plan', state: 'current', rounds: 1, nodesSettled: 1, nodesRunning: 0, enteredAt: expect.any(Number) },
      { name: 'review', state: 'ahead', rounds: 0, nodesSettled: 0, nodesRunning: 0 },
    ]);
    expect(snapshot.subagents[0]).toMatchObject({ siteId: 'actor#1', ordinal: 1, name: 'Researcher', state: 'parked', parkedOn: 'dwfq-1', phaseName: 'plan', stepsSettled: 1, tokens: 12 });
    expect(snapshot.health.pendingQuestionsKnown).toBe(true);
    expect(snapshot.pendingQuestions).toEqual([{ qid: 'dwfq-1', actor: 'actor#1@1', actorName: 'Researcher', question: 'Which one?', askedAt: 10 }]);
    expect(snapshot.holes).toEqual([{ siteId: hole.id, ordinal: 1, name: 'decision', type: 'string', state: 'waiting', since: expect.any(Number) }]);
    expect(snapshot.summary).toContain('Running for');
    expect(snapshot.summary).toContain('1 question awaiting your answer');
    expect(snapshot.summary.length).toBeLessThanOrEqual(400);
  });

  it('projects completed results, artifacts, and filled holes', async () => {
    const run = createRun({ status: 'completed', result: { ok: true }, spentTokens: 99 });
    const hole = collectSites(createWorkflowProgram(SCRIPT)).holes[0]!;
    event(run.runId, { type: 'run-started', runId: run.runId, caps: { maxConcurrency: 4 } });
    event(run.runId, { type: 'run-launched', inputId: 'input-1', phaseNames: ['plan'] });
    event(run.runId, { type: 'hole-reached', instance: { siteId: hole.id, ordinal: 1 }, name: 'decision' });
    event(run.runId, { type: 'hole-filled', siteId: hole.id, filledAt: 555, filledBy: 'parent', phaseNames: ['plan'] });
    event(run.runId, { type: 'report', instance: { siteId: 'report#1', ordinal: 1 }, item: { x: 1 }, artifactId: 'chart#1' });
    event(run.runId, { type: 'artifact-published', instance: { siteId: 'artifact#1', ordinal: 1 }, artifact: { id: 'chart#1', kind: 'chart', version: 1, title: 'Trend', spec: { kind: 'line' }, primary: true } });
    event(run.runId, { type: 'run-settled', status: 'completed' });

    const snapshot = await toolSnapshot(service, { id: 'parent' }, run);
    expect(snapshot.status).toBe('completed');
    expect(snapshot.result).toBe(JSON.stringify({ ok: true }, null, 2));
    expect(snapshot.artifacts).toEqual([{ id: 'chart#1', kind: 'chart', title: 'Trend', version: 1, itemCount: 1, primary: true }]);
    expect(snapshot.holes).toEqual([{ siteId: hole.id, ordinal: 1, name: 'decision', type: 'string', state: 'filled', filledAt: 555, filledBy: 'parent' }]);
    expect(snapshot.error).toBeUndefined();
    expect(snapshot.summary).toContain('Completed in');
    expect(snapshot.summary).toContain('Deliverable: Trend (chart, primary)');
  });

  it('orders primary artifacts first while preserving publication order among non-primary items', async () => {
    const run = createRun({ runId: 'art-order', status: 'completed' });
    event(run.runId, { type: 'run-started', runId: run.runId, caps: { maxConcurrency: 4 } });
    event(run.runId, { type: 'artifact-published', instance: { siteId: 'a1', ordinal: 1 }, artifact: { id: 'first', kind: 'markdown', version: 1, title: 'First' } });
    event(run.runId, { type: 'artifact-published', instance: { siteId: 'a2', ordinal: 1 }, artifact: { id: 'second', kind: 'markdown', version: 1, title: 'Second' } });
    event(run.runId, { type: 'artifact-published', instance: { siteId: 'a3', ordinal: 1 }, artifact: { id: 'deliverable', kind: 'markdown', version: 1, title: 'Primary', primary: true } });
    event(run.runId, { type: 'run-settled', status: 'completed' });

    const snapshot = await toolSnapshot(service, { id: 'parent' }, run);
    expect(snapshot.artifacts?.map(entry => entry.id)).toEqual(['deliverable', 'first', 'second']);
  });

  it('passes the real dsh output validator without a top-level spentTokens', async (context) => {
    const validate = await loadDshOutputValidator();
    if (validate === undefined) {
      // 没有检出的上游源码时无法跑真实校验器；显式 skip，不让缺失伪装成通过。
      context.skip();
      return;
    }
    const run = createRun({ status: 'completed', result: { ok: true }, spentTokens: 7 });
    event(run.runId, { type: 'run-started', runId: run.runId, caps: { maxConcurrency: 4 } });
    event(run.runId, { type: 'run-launched', inputId: 'input-1', phaseNames: ['plan'] });
    event(run.runId, { type: 'run-settled', status: 'completed' });
    const snapshot = await toolSnapshot(service, { id: 'parent' }, run);
    // 官方 GetWorkflowRunOutputSchema = WorkflowRunSummarySchema.extend(...)，顶层没有
    // spentTokens；总用量只在 usage 内。schema 若再把它列为 required，真实 dsh 会拒绝输出。
    expect(snapshot).not.toHaveProperty('spentTokens');
    expect(snapshot.usage.spentTokens).toBe(7);
    const violations = validate(GET_WORKFLOW_RUN_OUTPUT_SCHEMA, JSON.parse(JSON.stringify(snapshot)), 'value');
    expect(violations).toEqual([]);
  });

  it('projects a structured error for an errored run and hides stopped non-provider failures', async () => {
    const errored = createRun({ runId: 'errored', status: 'errored', failure: { code: 'DriverError', message: 'boom' } });
    expect(projectError(errored)).toEqual({ code: 'DriverError', message: 'boom' });
    const stopped = createRun({ runId: 'stopped', status: 'stopped', stopReason: 'user', failure: { code: 'Interrupted', message: 'gone' } });
    expect(projectError(stopped)).toBeUndefined();
    const interrupted = createRun({ runId: 'interrupted', status: 'stopped', stopReason: 'interrupted', failure: { code: 'Interrupted', message: 'gone' } });
    expect(projectError(interrupted)).toEqual({ code: 'Interrupted', message: 'gone' });
  });

  it('summarizes deterministically within the 400 character budget', () => {
    const base = {
      runId: 'r', label: 'L', labelSource: 'name' as const, status: 'running' as const,
      ownedByThisSession: true, createdAt: 0, updatedAt: 10, generatedAt: 20,
      usage: { spentTokens: 1, nodesObserved: 2, nodesRunning: 1, nodesCompleted: 1, nodesFailed: 0 },
      subagents: [], health: { consecutiveFailures: 0, cachedSteps: 0, pendingQuestionsKnown: true },
      actors: [], logTail: [],
    };
    const first = summarize(base);
    expect(first).toBe(summarize(base));
    expect(first.length).toBeLessThanOrEqual(400);
  });
});

describe('ui snapshot projection', () => {
  it('adds actor identity, node phases, raw events, questions and meta', async () => {
    const run = createRun();
    const hole = collectSites(createWorkflowProgram(SCRIPT)).holes[0]!;
    event(run.runId, { type: 'run-started', runId: run.runId, caps: { maxConcurrency: 4 } });
    event(run.runId, { type: 'run-launched', inputId: 'input-1', phaseNames: ['plan'], scriptPath: path.join(cwd, 'draft.ts') });
    event(run.runId, { type: 'node-queued', instance: { siteId: 'ask#1', ordinal: 1 }, kind: 'ask', actor: { siteId: 'actor#1', ordinal: 1 }, actorSeq: 0, phaseName: 'plan' });
    event(run.runId, { type: 'node-settled', instance: { siteId: 'ask#1', ordinal: 1 }, outcome: 'ok' });
    event(run.runId, { type: 'hole-reached', instance: { siteId: hole.id, ordinal: 1 }, name: 'decision', prompt: 'Pick one' });
    journal.putNode({ runId: run.runId, siteId: 'ask#1', ordinal: 1, kind: 'ask', inputHash: 'h', status: 'completed', actorSiteId: 'actor#1', actorOrdinal: 1, actorSeq: 0, result: 'answer', messageBoundary: 3 });
    journal.putActor({ runId: run.runId, siteId: 'actor#1', ordinal: 1, name: 'Researcher', sessionId: 'session-1', resolvedModel: 'provider-a/model-a', persona: { name: 'Researcher' } });
    journal.setMetadata(run.runId, { graph: { steps: [] }, createdAt: 77, source: 'draft.ts', scriptPath: path.join(cwd, 'draft.ts'), scriptLineOffset: 2 });
    journal.putQuestion('dwfq-1', run.runId, { qid: 'dwfq-1', actor: 'actor#1@1', actorName: 'Researcher', question: 'Which?', askedAt: 10, actorSiteId: 'actor#1', actorOrdinal: 1, status: 'waiting' });
    live = [{ qid: 'dwfq-1', actor: 'actor#1@1', actorName: 'Researcher', question: 'Which?', askedAt: 10, actorSiteId: 'actor#1', actorOrdinal: 1, live: true }];

    const snapshot = await uiSnapshot(service, { id: 'parent' }, run);
    expect(snapshot.scriptHash).toBe('hash');
    // Source 面板读的是完整脚本正文。
    expect(snapshot.scriptText).toBe(SCRIPT);
    expect(snapshot.actors).toEqual([{ siteId: 'actor#1', ordinal: 1, name: 'Researcher', sessionId: 'session-1', resolvedModel: 'provider-a/model-a', effectiveSandboxMode: 'workspace-write' }]);
    expect(snapshot.nodes).toEqual([expect.objectContaining({ siteId: 'ask#1', ordinal: 1, kind: 'ask', phase: 'settled', outcome: 'ok', phaseName: 'plan', status: 'completed', messageBoundary: 3 })]);
    expect(snapshot.events.length).toBeGreaterThan(0);
    expect(snapshot.events[0]).toMatchObject({ sequence: 0, event: { type: 'run-started' }, timeCreated: expect.any(Number) });
    expect(snapshot.questions).toEqual([expect.objectContaining({ qid: 'dwfq-1', actorSiteId: 'actor#1', actorOrdinal: 1, live: true })]);
    expect(snapshot.meta).toMatchObject({ graph: { steps: [] }, createdAt: 77, source: 'draft.ts' });
    // UI 的留白行带 prompt / draftPath / 草稿真实行号（编译站点行 + 元数据块偏移）。
    expect(snapshot.holes).toEqual([{
      siteId: hole.id, ordinal: 1, name: 'decision', type: 'string', state: 'waiting', since: expect.any(Number),
      prompt: 'Pick one', draftPath: 'draft.ts', line: hole.loc.line + 2,
    }]);
  });

  it('keeps the model-facing hole projection strict (no prompt/draftPath/line)', async () => {
    const run = createRun();
    const hole = collectSites(createWorkflowProgram(SCRIPT)).holes[0]!;
    event(run.runId, { type: 'hole-reached', instance: { siteId: hole.id, ordinal: 1 }, name: 'decision', prompt: 'Pick one' });
    journal.setMetadata(run.runId, { graph: {}, createdAt: 1, scriptPath: path.join(cwd, 'draft.ts'), scriptLineOffset: 2 });
    const snapshot = await toolSnapshot(service, { id: 'parent' }, run);
    expect(snapshot.holes).toEqual([{ siteId: hole.id, ordinal: 1, name: 'decision', type: 'string', state: 'waiting', since: expect.any(Number) }]);
    expect(snapshot.holes?.[0]).not.toHaveProperty('prompt');
    expect(snapshot.holes?.[0]).not.toHaveProperty('draftPath');
    expect(snapshot.holes?.[0]).not.toHaveProperty('line');
    expect(snapshot).not.toHaveProperty('scriptText');
  });

  it('derives node phase/outcome from lifecycle events and falls back to the journal row', () => {
    const nodes = projectNodes([
      { sequence: 0, timeCreated: 1, event: { type: 'node-queued', instance: { siteId: 'a#1', ordinal: 1 }, kind: 'ask' } },
      { sequence: 1, timeCreated: 2, event: { type: 'node-executing', instance: { siteId: 'a#1', ordinal: 1 } } },
      { sequence: 2, timeCreated: 3, event: { type: 'node-waiting', instance: { siteId: 'a#1', ordinal: 1 }, cause: 'backoff' } },
    ], [
      { runId: 'r', siteId: 'a#1', ordinal: 1, kind: 'ask', inputHash: 'h', status: 'running' },
      { runId: 'r', siteId: 'b#1', ordinal: 1, kind: 'world-read', inputHash: 'h', status: 'failed' },
    ]);
    expect(nodes[0]).toMatchObject({ phase: 'waiting', status: 'running' });
    expect(nodes[1]).toMatchObject({ phase: 'settled', outcome: 'failed' });
  });

  it('rebuilds waiting holes from the journal, but lets a live engine say nothing is parked', () => {
    const run = createRun();
    const hole = collectSites(createWorkflowProgram(SCRIPT)).holes[0]!;
    event(run.runId, { type: 'hole-reached', instance: { siteId: hole.id, ordinal: 1 }, name: 'decision' });
    const events = journal.listEvents(run.runId, { types: 'all', reportItems: { limit: 0 } });
    const index = indexEvents(events, 8);
    // 冷读面：到达过、没补过，就是仍在等的留白（resume 会重新到达它）。
    expect(rebuildHoles(service, run, index)).toEqual([{ siteId: hole.id, ordinal: 1, name: 'decision', type: 'string', state: 'waiting', since: expect.any(Number) }]);
    // 活着的引擎是权威：没有停驻的分支，就不报 waiting。
    (service.active as Map<string, any>).set(run.runId, { engine: { openHoles: () => [] } });
    expect(rebuildHoles(service, run, index)).toEqual([]);
    (service.active as Map<string, any>).set(run.runId, { engine: { openHoles: () => [{ siteId: hole.id, ordinal: 1, name: 'decision', since: 9 }] } });
    expect(rebuildHoles(service, run, index)).toEqual([{ siteId: hole.id, ordinal: 1, name: 'decision', type: 'string', state: 'waiting', since: expect.any(Number) }]);
  });

  it('deduplicates re-reached hole instances after stop and resume', () => {
    const run = createRun();
    const hole = collectSites(createWorkflowProgram(SCRIPT)).holes[0]!;
    event(run.runId, { type: 'hole-reached', instance: { siteId: hole.id, ordinal: 1 }, name: 'decision' });
    event(run.runId, { type: 'run-settled', status: 'stopped', stopReason: 'user' });
    event(run.runId, { type: 'run-started', runId: run.runId, caps: { maxConcurrency: 4 } });
    event(run.runId, { type: 'hole-reached', instance: { siteId: hole.id, ordinal: 1 }, name: 'decision' });
    const events = journal.listEvents(run.runId, { types: 'all', reportItems: { limit: 0 } });
    const index = indexEvents(events, 8);
    expect(rebuildHoles(service, run, index)).toHaveLength(1);
  });
});
