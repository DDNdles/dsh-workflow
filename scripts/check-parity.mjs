#!/usr/bin/env node
/**
 * Contract-drift gate.
 *
 * All parity assertions live in tests/parity.test.ts, which imports the source
 * of truth directly (tool-contracts, skill transform, locale JSON, concurrency).
 * This script never parses TypeScript itself: it runs that test file and guards
 * the checked-in snapshot at specs/parity.json.
 *
 * `--update` runs the same test with PARITY_UPDATE=1 so the test can rewrite the
 * snapshot; a normal run fails if the snapshot changed underneath it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const snapshotPath = path.join(root, 'specs', 'parity.json');
const testPath = path.join(root, 'tests', 'parity.test.ts');
const update = process.argv.includes('--update');

if (!fs.existsSync(testPath)) {
  fail('tests/parity.test.ts 不存在；parity 断言由 integration 工作区提供，缺失时 check-parity 无法运行。');
}
if (!fs.existsSync(snapshotPath)) {
  if (!update) fail('specs/parity.json 不存在。先运行 node scripts/check-parity.mjs --update 生成初始快照。');
} else {
  readSnapshot();
}

const before = fs.existsSync(snapshotPath) ? hashFile(snapshotPath) : null;
const result = spawnSync('npx vitest run tests/parity.test.ts', {
  cwd: root,
  shell: true,
  stdio: 'inherit',
  env: { ...process.env, ...(update ? { PARITY_UPDATE: '1' } : {}) },
});
if (result.status !== 0) process.exit(result.status ?? 1);

if (!fs.existsSync(snapshotPath)) fail('parity 测试通过但 specs/parity.json 不存在。');
const after = hashFile(snapshotPath);
readSnapshot();
if (!update && before !== after) fail('specs/parity.json 在普通运行中被修改；快照只能通过 --update 更新。');
if (update && before === after) console.log('快照未变化（或 tests/parity.test.ts 尚未实现 PARITY_UPDATE 写入）。');
console.log(`契约快照通过：specs/parity.json (${after.slice(0, 12)}, ${fs.statSync(snapshotPath).size} bytes)`);

function readSnapshot() {
  try {
    const value = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('snapshot must be a JSON object');
    return value;
  } catch (error) {
    fail(`specs/parity.json 无效：${error.message}`);
  }
}

function hashFile(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
