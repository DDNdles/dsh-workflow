// Run the full verification chain without going through the npm shim.
// ZCode's world.run resolves `npm` to the extension-less sh shim on Windows and
// spawns it directly, which fails with ENOENT. This script is invoked as
// `node scripts/verify.mjs`, so every child is spawned with process.execPath.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const steps = [
  { name: 'build', args: ['scripts/build.mjs'] },
  { name: 'typecheck', args: ['node_modules/typescript/bin/tsc', '--noEmit'] },
  { name: 'typecheck:tests', args: ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.test.json', '--noEmit'] },
  { name: 'test', args: ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.config.ts'] },
  { name: 'check:parity', args: ['scripts/check-parity.mjs'] },
];

for (const step of steps) {
  process.stdout.write(`\n=== ${step.name} ===\n`);
  const result = spawnSync(process.execPath, step.args, {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
    shell: false,
  });
  if (result.error) {
    process.stderr.write(`verify: ${step.name} failed to start: ${result.error.message}\n`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.stderr.write(`verify: ${step.name} exited ${result.status}\n`);
    process.exit(result.status ?? 1);
  }
}

process.stdout.write('\nverify: all checks passed\n');
