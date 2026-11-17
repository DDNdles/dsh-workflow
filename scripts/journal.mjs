#!/usr/bin/env node
/**
 * Journal backup / verify / restore for dsh-workflow.
 *
 *   node scripts/journal.mjs verify  [--journal <file>] [--home <dir>]
 *   node scripts/journal.mjs backup   [--journal <file>] [--home <dir>] [--to <file>] [--overwrite]
 *   node scripts/journal.mjs restore  --from <backup> [--journal <file>] [--home <dir>]
 *
 * The journal lives at `<dsh home>/dsh-workflow/journal.sqlite` (usually
 * `~/.dsh/dsh-workflow/journal.sqlite`). `backup` uses `VACUUM INTO`, so the
 * Host may keep running while it copies; `restore` requires the Host/Desktop to
 * be stopped, keeps the previous file as `<journal>.pre-restore-<stamp>`, and
 * only then renames the verified copy into place.
 *
 * Node 24 strips the TypeScript types from `src/journal/backup.ts` on import;
 * this keeps the CLI and the tested implementation the same code.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const command = argv.shift();
const json = argv.includes('--json');
const flags = new Set(argv.filter((value) => value.startsWith('--')));
const values = parseValues(argv);
const { inspectJournal, backupJournal, restoreJournal } = await import('../src/journal/backup.ts');

try {
  if (command === 'verify') {
    const journal = journalPath();
    print({ action: 'verify', journal, ...inspectJournal(journal) });
  } else if (command === 'backup') {
    const journal = journalPath();
    const destination = values.get('--to') ? path.resolve(values.get('--to')) : defaultBackupPath(journal);
    const result = backupJournal(journal, destination, { overwrite: flags.has('--overwrite') });
    print({
      action: 'backup',
      source: result.source,
      destination: result.destination,
      bytes: result.bytes,
      runs: result.runs,
      schemaVersion: result.schemaVersion,
      journalMode: result.journalMode,
      hint: '复制该单文件即可离线保存；产物字节在 <dsh home>/dsh-workflow/artifacts/，需另行备份。',
    });
  } else if (command === 'restore') {
    const source = values.get('--from');
    if (!source) fail('restore 需要 --from <backup>。');
    const destination = journalPath();
    if (!fs.existsSync(source)) fail(`备份不存在: ${path.resolve(source)}`);
    const result = restoreJournal(path.resolve(source), destination);
    print({
      action: 'restore',
      destination: result.destination,
      restoredFrom: result.restoredFrom,
      safetyCopy: result.safetyCopy ?? null,
      runs: result.backup.runs,
      bytes: result.backup.bytes,
      hint: '启动 Desktop 前确认没有 dsh Host 进程仍在运行；恢复后可用 verify 复核。',
    });
  } else {
    fail('用法: node scripts/journal.mjs <verify|backup|restore> [选项]');
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  const code = typeof error?.code === 'string' ? error.code : 'journal_error';
  if (json) process.stderr.write(`${JSON.stringify({ ok: false, code, error: message })}\n`);
  else process.stderr.write(`journal: ${message}\n`);
  process.exitCode = 1;
}

function journalPath() {
  const explicit = values.get('--journal');
  if (explicit) return path.resolve(explicit);
  const home = values.get('--home') ?? path.join(os.homedir(), '.dsh');
  return path.resolve(home, 'dsh-workflow', 'journal.sqlite');
}

function defaultBackupPath(journal) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  let candidate = `${journal}.bak-${stamp}`;
  let index = 1;
  while (fs.existsSync(candidate)) candidate = `${journal}.bak-${stamp}-${index++}`;
  return candidate;
}

function parseValues(list) {
  const map = new Map();
  for (let index = 0; index < list.length; index += 1) {
    const key = list[index];
    if (!key.startsWith('--')) continue;
    const next = list[index + 1];
    if (next !== undefined && !next.startsWith('--')) { map.set(key, next); index += 1; }
  }
  return map;
}

function print(payload) {
  if (json) { process.stdout.write(`${JSON.stringify({ ok: true, ...payload })}\n`); return; }
  for (const [key, value] of Object.entries(payload)) {
    if (key === 'hint') continue;
    process.stdout.write(`${key}: ${value}\n`);
  }
  if (payload.hint) process.stdout.write(`\n${payload.hint}\n`);
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exitCode = 2;
}