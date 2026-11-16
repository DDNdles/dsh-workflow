import { afterEach, describe, expect, it } from 'vitest';
import { runJournalStoreContract } from '@zcode/dynamic-workflow/testing';
import { SqliteJournal } from '../src/journal/sqlite.js';
import type { RunRecord } from '@zcode/dynamic-workflow';

const opened: SqliteJournal[] = [];
afterEach(() => { for (const journal of opened.splice(0)) journal.close(); });
runJournalStoreContract(() => { const journal = new SqliteJournal(':memory:'); opened.push(journal); return journal; });

function openJournal() {
  const journal = new SqliteJournal(':memory:');
  opened.push(journal);
  return journal;
}

function run(runId: string, owner: string, status: RunRecord['status'] = 'running'): RunRecord {
  return {
    runId, parentSessionId: owner, cwd: '/workspace', caps: { maxConcurrency: 2 },
    spentTokens: 0, status, scriptText: 'return 1;', scriptHash: 'hash',
  };
}

describe('SqliteJournal run introspection helpers', () => {
  it('reports first and last event time, undefined when there are no events', () => {
    const journal = openJournal();
    journal.createRun(run('run-1', 'parent'));
    expect(journal.firstEventTime('run-1')).toBeUndefined();
    expect(journal.lastEventTime('run-1')).toBeUndefined();
    journal.appendEvent('run-1', { type: 'run-started', runId: 'run-1', caps: { maxConcurrency: 2 } });
    journal.appendEvent('run-1', { type: 'log', message: 'hello' });
    expect(typeof journal.firstEventTime('run-1')).toBe('number');
    expect(journal.lastEventTime('run-1')!).toBeGreaterThanOrEqual(journal.firstEventTime('run-1')!);
  });

  it('lists only non-terminal runs, scoped by owner when one is given', () => {
    const journal = openJournal();
    journal.createRun(run('a', 'parent', 'running'));
    journal.createRun(run('b', 'parent', 'pending'));
    journal.createRun(run('c', 'parent', 'completed'));
    journal.createRun(run('d', 'sibling', 'running'));
    expect(journal.listNonTerminalRuns('parent').map(entry => entry.runId).sort()).toEqual(['a', 'b']);
    expect(journal.listNonTerminalRuns().map(entry => entry.runId).sort()).toEqual(['a', 'b', 'd']);
    journal.updateRunStatus('a', 'stopped', { stopReason: 'interrupted' });
    expect(journal.listNonTerminalRuns('parent').map(entry => entry.runId)).toEqual(['b']);
  });

  it('reads the report items that fed a preset artifact', () => {
    const journal = openJournal();
    journal.createRun(run('run-1', 'parent'));
    const base = { runId: 'run-1', siteId: 'report#1', ordinal: 1, kind: 'report' as const, inputHash: 'h', status: 'completed' as const, artifactId: 'chart#1' };
    journal.putNode({ ...base, result: { x: 1 } });
    journal.putNode({ ...base, ordinal: 2, result: { x: 2 } });
    journal.putNode({ ...base, siteId: 'report#2', ordinal: 1, artifactId: 'chart#2', result: { y: 9 } });
    expect(journal.listArtifactReports('run-1', 'chart#1')).toEqual([{ x: 1 }, { x: 2 }]);
    expect(journal.listArtifactReports('run-1', 'chart#1', { limit: 1 })).toEqual([{ x: 1 }]);
    expect(journal.listArtifactReports('run-1', 'chart#2')).toEqual([{ y: 9 }]);
  });

  it('gets a question by its globally unique qid', () => {
    const journal = openJournal();
    journal.createRun(run('run-1', 'parent'));
    journal.putQuestion('dwfq-1', 'run-1', { qid: 'dwfq-1', question: 'Which one?', status: 'waiting' });
    expect(journal.getQuestion<{ question: string }>('dwfq-1')?.question).toBe('Which one?');
    expect(journal.getQuestion('missing')).toBeUndefined();
  });
});

describe('SqliteJournal lifecycle', () => {
  it('closes idempotently', () => {
    const journal = new SqliteJournal(':memory:');
    journal.close();
    expect(() => journal.close()).not.toThrow();
  });

  it('filters runs by cwd without treating a NULL cwd as any project', () => {
    const journal = openJournal();
    journal.createRun(run('with-cwd', 'parent'));
    const orphan: RunRecord = { ...run('without-cwd', 'parent') };
    delete orphan.cwd;
    journal.createRun(orphan);
    expect(journal.listRuns(undefined, '/workspace').map(entry => entry.runId)).toEqual(['with-cwd']);
    expect(journal.listRuns(undefined, '/elsewhere')).toEqual([]);
    // 不传 cwd 时才是不限项目的全量读面。
    expect(journal.listRuns().map(entry => entry.runId).sort()).toEqual(['with-cwd', 'without-cwd']);
  });
});
