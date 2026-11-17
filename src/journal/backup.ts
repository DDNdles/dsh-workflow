import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** `~/.dsh` (or any dsh home) → the plugin's journal location used by the Host. */
export function defaultJournalPath(home: string): string {
  return path.join(home, 'dsh-workflow', 'journal.sqlite');
}

export type JournalBackupErrorCode =
  | 'missing_source'
  | 'destination_exists'
  | 'not_a_journal'
  | 'unsupported_schema'
  | 'integrity_failed'
  | 'restore_busy';

export class JournalBackupError extends Error {
  readonly code: JournalBackupErrorCode;
  constructor(code: JournalBackupErrorCode, message: string) {
    super(message);
    this.name = 'JournalBackupError';
    this.code = code;
  }
}

export interface JournalInspection {
  path: string;
  bytes: number;
  schemaVersion: number;
  runs: number;
  journalMode: string;
}

export interface JournalBackupResult extends JournalInspection {
  destination: string;
  source: string;
}

export interface JournalRestoreResult {
  destination: string;
  restoredFrom: string;
  /** The previous database (plus its `-wal` / `-shm`) is kept next to the destination, never deleted. */
  safetyCopy?: string;
  backup: JournalInspection;
}

const SCHEMA_VERSION = 1;

/**
 * Read-only checks that must pass for a file to be usable as a recovery source.
 * `PRAGMA integrity_check` is the SQLite page-level check; the plugin tables are
 * probed too so a random SQLite database is not mistaken for a journal.
 */
export function inspectJournal(file: string): JournalInspection {
  if (!fs.existsSync(file)) throw new JournalBackupError('missing_source', `journal is missing: ${file}`);
  const stats = fs.statSync(file);
  if (!stats.isFile()) throw new JournalBackupError('missing_source', `journal is not a file: ${file}`);
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch (cause) {
    throw new JournalBackupError('not_a_journal', `cannot open ${file}: ${message(cause)}`);
  }
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
    if (integrity?.integrity_check !== 'ok') {
      throw new JournalBackupError('integrity_failed', `integrity_check failed for ${file}: ${integrity?.integrity_check ?? 'no result'}`);
    }
    const versionRow = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_version'").get() as { name: string } | undefined;
    if (!versionRow) throw new JournalBackupError('not_a_journal', `${file} has no schema_version table`);
    const version = (db.prepare('SELECT version FROM schema_version').get() as { version?: number } | undefined)?.version;
    if (version !== SCHEMA_VERSION) {
      throw new JournalBackupError('unsupported_schema', `unsupported journal schema ${String(version)} in ${file}; expected ${SCHEMA_VERSION}`);
    }
    const runs = (db.prepare('SELECT count(*) AS n FROM runs').get() as { n: number }).n;
    const mode = (db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined)?.journal_mode ?? 'unknown';
    return { path: file, bytes: stats.size, schemaVersion: version, runs, journalMode: mode };
  } finally {
    db.close();
  }
}

/**
 * Consistent online backup through `VACUUM INTO`. The copy is a single
 * `journal_mode=delete` file with no WAL sidecars, so it can be restored by a
 * plain rename. The source is only read: the Host may keep running.
 */
export function backupJournal(source: string, destination: string, options: { overwrite?: boolean } = {}): JournalBackupResult {
  if (!fs.existsSync(source)) throw new JournalBackupError('missing_source', `journal is missing: ${source}`);
  if (!options.overwrite && fs.existsSync(destination)) {
    throw new JournalBackupError('destination_exists', `backup target already exists: ${destination}`);
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.backup-${process.pid}.tmp`;
  fs.rmSync(temporary, { force: true });
  const db = new DatabaseSync(source);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    db.prepare('VACUUM INTO ?').run(temporary);
  } finally {
    db.close();
  }
  try {
    const inspection = inspectJournal(temporary);
    fs.renameSync(temporary, destination);
    return { ...inspection, path: destination, source, destination };
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

/**
 * Restore a backup that was taken by {@link backupJournal}. The caller must stop
 * the Host/Desktop first: on Windows an open journal makes the final rename fail,
 * which is surfaced as `restore_busy` instead of corrupting the live file.
 */
export function restoreJournal(backup: string, destination: string, options: { now?: () => Date } = {}): JournalRestoreResult {
  const inspection = inspectJournal(backup);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const stamp = (options.now?.() ?? new Date()).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  let safetyCopy: string | undefined;
  if (fs.existsSync(destination)) {
    safetyCopy = `${destination}.pre-restore-${stamp}`;
    let index = 1;
    while (fs.existsSync(safetyCopy)) safetyCopy = `${destination}.pre-restore-${stamp}-${index++}`;
    try {
      fs.renameSync(destination, safetyCopy);
    } catch (cause) {
      throw new JournalBackupError('restore_busy', `journal is still in use (stop the Host/Desktop first): ${message(cause)}`);
    }
    for (const suffix of ['-wal', '-shm']) {
      if (!fs.existsSync(destination + suffix)) continue;
      try {
        fs.renameSync(destination + suffix, safetyCopy + suffix);
      } catch (cause) {
        throw new JournalBackupError('restore_busy', `cannot move ${destination + suffix} aside: ${message(cause)}`);
      }
    }
  }
  const temporary = `${destination}.restore-${process.pid}.tmp`;
  fs.rmSync(temporary, { force: true });
  fs.copyFileSync(backup, temporary);
  const handle = fs.openSync(temporary, 'r+');
  try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
  try {
    fs.renameSync(temporary, destination);
  } catch (cause) {
    fs.rmSync(temporary, { force: true });
    throw new JournalBackupError('restore_busy', `cannot install the restored journal: ${message(cause)}`);
  }
  return { destination, restoredFrom: backup, safetyCopy, backup: inspection };
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}