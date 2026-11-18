import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { runJournalStoreContract } from '@zcode/dynamic-workflow/testing';
import { SqliteJournal } from '../src/journal/sqlite.js';
import { JournalBackupError, backupJournal, defaultJournalPath, inspectJournal, restoreJournal } from '../src/journal/backup.js';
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

  it('migrates legacy runs tables without timestamps and advances time_updated on status or cap updates', async () => {
    const { file } = temporaryJournal();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const legacy = new DatabaseSync(file);
    legacy.exec(`
      CREATE TABLE schema_version(version INTEGER NOT NULL);
      INSERT INTO schema_version VALUES(1);
      CREATE TABLE runs(id TEXT PRIMARY KEY, owner TEXT, cwd TEXT, data TEXT NOT NULL);
      CREATE TABLE events(run TEXT NOT NULL REFERENCES runs(id), seq INTEGER NOT NULL, type TEXT NOT NULL, time INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(run,seq));
    `);
    legacy.prepare('INSERT INTO runs(id,owner,cwd,data) VALUES(?,?,?,?)').run('legacy-1', 'parent', '/workspace', JSON.stringify(run('legacy-1', 'parent')));
    legacy.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run('legacy-1', 0, 'run-started', 12345, JSON.stringify({ type: 'run-started', runId: 'legacy-1', caps: { maxConcurrency: 2 } }));
    legacy.close();

    const journal = new SqliteJournal(file);
    opened.push(journal);
    expect(journal.runTimes('legacy-1')).toEqual({ createdAt: 12345, updatedAt: 12345 });
    journal.createRun(run('newer', 'parent'));
    await new Promise(resolve => setTimeout(resolve, 15));
    journal.updateRunCaps('legacy-1', { maxConcurrency: 6 });
    expect(journal.listRuns(undefined, '/workspace').map(entry => entry.runId)).toEqual(['legacy-1', 'newer']);
  });
});

const temporaryDirectories: string[] = [];
afterEach(() => {
  // Close first: a retained DatabaseSync keeps a Windows handle on its directory.
  for (const journal of opened.splice(0)) journal.close();
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
});

function temporaryJournal(): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dwf-journal-'));
  temporaryDirectories.push(dir);
  return { dir, file: defaultJournalPath(dir) };
}

describe('journal backup and restore', () => {
  it('backs up through VACUUM INTO and restores an older copy with a safety copy', () => {
    const { dir, file } = temporaryJournal();
    const journal = new SqliteJournal(file);
    journal.createRun(run('kept', 'parent'));
    journal.appendEvent('kept', { type: 'log', message: 'before backup' });
    journal.close();

    const backup = backupJournal(file, path.join(dir, 'snapshot.sqlite'));
    expect(backup.journalMode).toBe('delete');
    expect(fs.existsSync(path.join(dir, 'snapshot.sqlite-wal'))).toBe(false);
    expect(inspectJournal(backup.destination)).toMatchObject({ schemaVersion: 1, runs: 1, journalMode: 'delete' });

    const later = new SqliteJournal(file);
    later.createRun(run('after', 'parent'));
    later.close();

    const restored = restoreJournal(path.join(dir, 'snapshot.sqlite'), file, { now: () => new Date('2026-11-17T12:34:56Z') });
    expect(restored.safetyCopy).toBe(`${file}.pre-restore-20261117T123456`);
    expect(fs.existsSync(restored.safetyCopy!)).toBe(true);
    const reopened = new SqliteJournal(file);
    opened.push(reopened);
    expect(reopened.listRuns().map(entry => entry.runId)).toEqual(['kept']);
    expect(reopened.listEvents('kept', { types: 'all', reportItems: 'all' })).toHaveLength(1);
  });

  it('refuses to overwrite an existing backup unless asked, and keeps the previous safety copy on restore', () => {
    const { dir, file } = temporaryJournal();
    const journal = new SqliteJournal(file);
    journal.createRun(run('only', 'parent'));
    journal.close();
    const target = path.join(dir, 'snapshot.sqlite');
    backupJournal(file, target);
    expect(() => backupJournal(file, target)).toThrowError(JournalBackupError);
    try { backupJournal(file, target); } catch (error) { expect((error as JournalBackupError).code).toBe('destination_exists'); }
    expect(() => backupJournal(file, target, { overwrite: true })).not.toThrow();
  });

  it('rejects files that are not a journal and journals from a future schema', () => {
    const { dir } = temporaryJournal();
    const text = path.join(dir, 'notes.sqlite');
    fs.writeFileSync(text, 'this is not a journal');
    expect(() => inspectJournal(text)).toThrowError(/cannot open|not a database/);
    const future = path.join(dir, 'future.sqlite');
    const db = new DatabaseSync(future);
    db.exec('CREATE TABLE schema_version(version INTEGER NOT NULL); INSERT INTO schema_version VALUES(2); CREATE TABLE runs(id TEXT PRIMARY KEY, owner TEXT, cwd TEXT, data TEXT NOT NULL);');
    db.close();
    try { inspectJournal(future); throw new Error('expected a schema error'); }
    catch (error) { expect((error as JournalBackupError).code).toBe('unsupported_schema'); }
    expect(() => inspectJournal(path.join(dir, 'missing.sqlite'))).toThrowError(/missing/);
  });

  it('moves WAL sidecars aside together with the replaced journal', () => {
    const { dir, file } = temporaryJournal();
    const journal = new SqliteJournal(file);
    journal.createRun(run('source', 'parent'));
    journal.close();
    const backup = path.join(dir, 'snapshot.sqlite');
    backupJournal(file, backup);
    fs.writeFileSync(`${file}-wal`, 'stale wal');
    fs.writeFileSync(`${file}-shm`, 'stale shm');
    const restored = restoreJournal(backup, file, { now: () => new Date('2026-11-17T00:00:00Z') });
    expect(fs.existsSync(`${restored.safetyCopy}-wal`)).toBe(true);
    expect(fs.existsSync(`${restored.safetyCopy}-shm`)).toBe(true);
    expect(fs.existsSync(`${file}-wal`)).toBe(false);
    expect(fs.existsSync(`${file}-shm`)).toBe(false);
  });

  it('drives backup and restore through scripts/journal.mjs', () => {
    const { dir, file } = temporaryJournal();
    const journal = new SqliteJournal(file);
    journal.createRun(run('cli', 'parent'));
    journal.close();
    const script = path.resolve(process.cwd(), 'scripts', 'journal.mjs');
    const backupPath = path.join(dir, 'cli.sqlite');
    const backup = spawnSync(process.execPath, [script, 'backup', '--journal', file, '--to', backupPath, '--json'], { encoding: 'utf8' });
    expect(backup.status, backup.stderr).toBe(0);
    const payload = JSON.parse(backup.stdout.trim().split('\n').pop()!) as { ok: boolean; runs: number; journalMode: string };
    expect(payload).toMatchObject({ ok: true, runs: 1, journalMode: 'delete' });

    const restore = spawnSync(process.execPath, [script, 'restore', '--journal', file, '--from', backupPath, '--json'], { encoding: 'utf8' });
    expect(restore.status, restore.stderr).toBe(0);
    const restored = JSON.parse(restore.stdout.trim().split('\n').pop()!) as { ok: boolean; safetyCopy: string; runs: number };
    expect(restored.ok).toBe(true);
    expect(restored.runs).toBe(1);
    expect(fs.existsSync(restored.safetyCopy)).toBe(true);
  });
});
