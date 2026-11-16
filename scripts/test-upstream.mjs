#!/usr/bin/env node
/**
 * Run the vendored ZCode upstream test suites.
 *
 * On Windows esbuild cannot write its child bundle under the default
 * %TEMP% used by this environment, so TEMP/TMP are redirected into the
 * repository and removed afterwards. The upstream assertions are never changed;
 * the exit code is forwarded as-is.
 *
 * Known environment results (recorded 2026-11-16, Node 24.21.0, dsh 0.2.2-rc.3):
 * - vendor/zcode/dynamic-workflow-runtime/tests/child-source-bundled.test.ts:
 *   6 failures without the TEMP redirect (esbuild "Access is denied"), 6 passes with it.
 * - vendor/zcode/dynamic-workflow/tests/convergence.test.ts: two 10s wall-clock
 *   assertions fail on this machine at 20668ms and 29488ms; they are not relaxed here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
let redirectedTo;

if (process.platform === 'win32') {
  redirectedTo = path.join(root, '.tmp-upstream');
  fs.rmSync(redirectedTo, { recursive: true, force: true });
  fs.mkdirSync(redirectedTo, { recursive: true });
  env.TEMP = redirectedTo;
  env.TMP = redirectedTo;
  console.log(`TEMP/TMP redirected to ${redirectedTo}`);
}

console.log('Known environment failures are reported as-is; this script only redirects TEMP and forwards the exit code.');
const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
if (!fs.existsSync(vitest)) {
  console.error(`vitest is not installed at ${vitest}; run npm install before the upstream suite.`);
  process.exit(1);
}
let status = 1;
try {
  // Spawn vitest through process.execPath: the `npx` sh shim is not executable
  // from ZCode's world.run on Windows.
  const result = spawnSync(process.execPath, [vitest, 'run', '--config', 'vitest.upstream.config.ts'], {
    cwd: root,
    stdio: 'inherit',
    env,
  });
  status = result.status ?? 1;
} finally {
  if (redirectedTo) fs.rmSync(redirectedTo, { recursive: true, force: true });
}
process.exit(status);
