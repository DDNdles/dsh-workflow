import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ARTIFACT_CAPS } from '@zcode/dynamic-workflow';
import {
  GET_WORKFLOW_RUN_BUDGET_BYTES,
  WORKFLOW_MODEL_BUDGET_BYTES,
  WORKFLOW_TOOL_NAMES,
} from '../src/host/tool-contracts.js';
import { WORKFLOW_TOOL_OUTPUT_BUDGET } from '../src/host/service-api.js';
import { transformSkillBody } from '../src/host/skill-body.js';
import {
  WORKFLOW_DEFAULT_CONCURRENCY_FLOOR,
  WORKFLOW_DEFAULT_CONCURRENCY_MAX,
  WORKFLOW_RESERVED_PARALLELISM,
  resolveWorkflowDefaultConcurrency,
} from '../src/core/concurrency.js';
import en from '../locale/en.json' with { type: 'json' };
import zh from '../locale/zh.json' with { type: 'json' };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8');
const manifest = JSON.parse(read('package.json'));

describe('package manifest', () => {
  test('peerDependencies cover host @deepseek-ai imports and client externals cover browser ui-primitives', () => {
    const clientRoot = path.join(root, 'src', 'client') + path.sep;
    const browserExternals = new Set(['@deepseek-ai/dsh-client-ui-primitives']);
    const hostImports = new Set<string>();
    const clientOnlyImports = new Set<string>();
    for (const file of walk(path.join(root, 'src'))) {
      if (!/\.(?:ts|tsx)$/.test(file)) continue;
      const source = fs.readFileSync(file, 'utf8');
      const pattern = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"](@deepseek-ai\/[^'"]+)['"]/g;
      for (const match of source.matchAll(pattern)) {
        const pkg = packageName(match[1]);
        if (file.startsWith(clientRoot) && browserExternals.has(pkg)) clientOnlyImports.add(pkg);
        else hostImports.add(pkg);
      }
    }
    expect(hostImports.size).toBeGreaterThan(0);
    const peers = manifest.peerDependencies ?? {};
    for (const name of [...hostImports].sort()) {
      expect(peers[name], `${name} must be declared in peerDependencies`).toBeTypeOf('string');
      expect(peers[name].length, `${name} peer range must not be empty`).toBeGreaterThan(0);
    }
    const buildSource = read('scripts/build.mjs');
    for (const name of [...clientOnlyImports].sort()) {
      expect(manifest.devDependencies?.[name], `${name} must be declared in devDependencies`).toBeTypeOf('string');
      expect(buildSource, `${name} must be externalized in scripts/build.mjs`).toContain(`'${name}'`);
      expect(peers[name], `${name} is browser-provided via __ModuleLoader__ and must not be a host peerDependency`).toBeUndefined();
    }
    expect(manifest.peerDependenciesMeta ?? {}).toEqual({});
  });

  test('dsh compatibility is pinned by engines.dsh and rc.1 devDependencies', () => {
    expect(manifest.engines.dsh).toBe('>=0.2.2-rc.1 <0.3.0');
    expect(manifest.engines.node).toBe('>=24.0.0');
    for (const name of ['@deepseek-ai/dsh-api-gateway', '@deepseek-ai/dsh-typert-protocol', '@deepseek-ai/dsh-typert-registry']) {
      expect(manifest.devDependencies[name], `${name} must stay on the rc.1 development line`).toBe('0.2.2-rc.1');
    }
    for (const [name, version] of Object.entries(manifest.devDependencies ?? {})) {
      if (name.startsWith('@deepseek-ai/dsh-')) {
        expect(version, `${name} must stay on the rc.1 development line`).toBe('0.2.2-rc.1');
      }
    }
  });

  test('peer ranges stay inside the engines.dsh compatibility window', () => {
    const peers = manifest.peerDependencies ?? {};
    expect(peers['@deepseek-ai/cordis']).toBe('>=4.1.0 <5.0.0');
    expect(peers['@deepseek-ai/schemastery']).toBe('>=3.19.0 <4.0.0');

    const engine = rangeBounds(manifest.engines.dsh);
    expect(engine.lower).toBe('0.2.2-rc.1');
    expect(engine.upper).toBe('0.3.0');

    const dshPeers = Object.keys(peers).filter((name) => name.startsWith('@deepseek-ai/dsh-')).sort();
    expect(dshPeers).toEqual([
      '@deepseek-ai/dsh-home-paths',
      '@deepseek-ai/dsh-llm',
      '@deepseek-ai/dsh-subagent',
      '@deepseek-ai/dsh-typert-protocol',
    ]);
    for (const name of dshPeers) {
      const bounds = rangeBounds(peers[name]);
      expect(bounds.lower, `${name} must declare a lower bound`).toBeTypeOf('string');
      expect(bounds.upper, `${name} must declare an upper bound`).toBeTypeOf('string');
      expect(compareVersions(bounds.lower as string, engine.lower as string), `${name} lower bound must be >= engines.dsh lower`).toBeGreaterThanOrEqual(0);
      expect(compareVersions(bounds.upper as string, engine.upper as string), `${name} upper bound must be <= engines.dsh upper`).toBeLessThanOrEqual(0);
    }
  });

  test('the published file list carries runtime, locale, skills, vendor, README and LICENSE', () => {
    const files: string[] = manifest.files ?? [];
    for (const entry of ['dist', 'locale', 'skills', 'README.md', 'LICENSE']) {
      expect(files, `${entry} must be published`).toContain(entry);
    }
    expect(files.some((entry) => entry === 'vendor' || entry.startsWith('vendor/')), 'vendored runtime files must be published').toBe(true);
  });

  test('verification scripts are wired into npm run verify', () => {
    for (const script of ['build', 'typecheck', 'typecheck:tests', 'test', 'check:parity', 'verify:install', 'test:upstream']) {
      expect(manifest.scripts[script], `${script} script`).toBeTypeOf('string');
    }
    const verify: string = manifest.scripts.verify;
    let cursor = -1;
    for (const step of ['npm run build', 'npm run typecheck', 'npm run typecheck:tests', 'npm test', 'npm run check:parity']) {
      const index = verify.indexOf(step);
      expect(index, `${step} must appear in npm run verify`).toBeGreaterThan(cursor);
      cursor = index;
    }
  });

  test('ripgrep is resolved from the dsh search base, not a direct dependency', () => {
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      expect(manifest[field]?.['@vscode/ripgrep'], `${field} must not pin @vscode/ripgrep`).toBeUndefined();
    }
  });
});

describe('published tarball', () => {
  const packed = packFiles();

  test('contains no source maps', () => {
    expect(packed.filter((file) => file.endsWith('.map'))).toEqual([]);
  });

  test('contains host, client, skill, locale and vendored runtime files', () => {
    for (const file of [
      'dist/host/index.js',
      'dist/client.js',
      'locale/en.json',
      'locale/zh.json',
      'skills/dynamic-workflows/SKILL.md',
      'vendor/zcode/dynamic-workflow/dist/index.js',
      'vendor/zcode/dynamic-workflow-runtime/dist/index.js',
      'vendor/zcode/presentation/ui/components/workflow-timeline/timeline-model.js',
      'vendor/zcode/presentation/ui/components/workflow-timeline/timeline-holes.js',
      'package.json',
      'README.md',
      'LICENSE',
    ]) {
      expect(packed, `${file} must be published`).toContain(file);
    }
  });
});

describe('build outputs', () => {
  test('build.mjs disables both source maps and asserts their absence', () => {
    const source = read('scripts/build.mjs');
    expect(source.match(/sourcemap:\s*false/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(source).not.toMatch(/sourcemap:\s*true/);
    expect(source).toContain('sourceMappingURL');
    expect(source).toMatch(/\.map/);
    expect(source).toContain("format: 'esm'");
    expect(source).toContain("format: 'cjs'");
    expect(source).toContain('__ModuleLoader__');
  });

  test('workspace dist and vendor trees carry no source maps', () => {
    const maps = [...walk(path.join(root, 'dist')), ...walk(path.join(root, 'vendor'))].filter((file) => file.endsWith('.map'));
    expect(maps).toEqual([]);
  });

  test('built bundles carry no sourceMappingURL comment', () => {
    for (const relative of ['dist/host/index.js', 'dist/client.js']) {
      const file = path.join(root, relative);
      expect(fs.existsSync(file), `${relative} must exist; run npm run build first`).toBe(true);
      expect(read(relative), `${relative} must not reference a source map`).not.toContain('sourceMappingURL');
    }
    expect(read('dist/client.js'), 'client bundle must externalize @deepseek-ai/dsh-client-ui-primitives to DSH __ModuleLoader__').toContain('require("@deepseek-ai/dsh-client-ui-primitives")');
  });

  test('vendor declaration files carry no sourceMappingURL comment', () => {
    const declarations = walk(path.join(root, 'vendor')).filter((file) => file.endsWith('.d.ts'));
    expect(declarations.length).toBeGreaterThan(0);
    const offenders = declarations.filter((file) => fs.readFileSync(file, 'utf8').includes('sourceMappingURL'));
    expect(offenders, 'tsc emits declaration maps that are not shipped; the trailing comment must be stripped').toEqual([]);
  });
});

describe('contract gate scripts', () => {
  test('check-parity delegates assertions to vitest and guards the snapshot', () => {
    const source = read('scripts/check-parity.mjs');
    expect(source).toContain('npx vitest run tests/parity.test.ts');
    expect(source).toContain('specs/parity.json');
    expect(source).toContain('PARITY_UPDATE');
    expect(source).not.toContain('typescript');
    expect(source).not.toContain('createSourceFile');
    expect(() => JSON.parse(read('specs/parity.json'))).not.toThrow();
  });

  test('install scripts pack a tarball and never copy the workspace', () => {
    const verifySource = read('scripts/verify-profile.mjs');
    expect(verifySource).toContain('tests/install-context.test.ts');
    expect(verifySource).toContain('DSH_WORKFLOW_TARBALL');
    expect(verifySource).toContain('--profile');
    expect(verifySource).toContain('vitest.mjs');
    expect(verifySource).not.toContain('npx vitest');

    const installSource = read('scripts/install-profile.mjs');
    expect(installSource).toContain('process.execPath');
    expect(installSource).toContain('npm-cli.js');
    expect(installSource).toContain('npm.cmd');
    expect(installSource).toContain('scripts/build.mjs');
    expect(installSource).toContain('plugin');
    expect(installSource).toContain('desktop');
    expect(installSource).toContain('assertNoHardlinks');
    expect(installSource).toContain('verify-profile.mjs');
    expect(installSource).not.toContain('npm run build');
    expect(installSource).not.toContain('npx ');
  });

  test('the final verification entry point builds, typechecks, tests and checks parity with process.execPath', () => {
    const source = read('scripts/verify.mjs');
    let cursor = -1;
    for (const step of ['scripts/build.mjs', "'--noEmit'", 'tsconfig.test.json', 'vitest.mjs', 'scripts/check-parity.mjs']) {
      const index = source.indexOf(step);
      expect(index, `${step} must appear in scripts/verify.mjs`).toBeGreaterThan(cursor);
      cursor = index;
    }
    expect(source).toContain('process.execPath');
    expect(source).not.toContain('shell: true');
  });

  test('the upstream runner redirects TEMP on win32 and forwards the exit code', () => {
    const source = read('scripts/test-upstream.mjs');
    expect(source).toContain(".tmp-upstream");
    expect(source).toContain('process.platform');
    expect(source).toContain('win32');
    expect(source).toContain('env.TEMP');
    expect(source).toContain('env.TMP');
    expect(source).toContain('process.execPath');
    expect(source).toContain('vitest.upstream.config.ts');
    expect(source).toContain('process.exit(status)');
  });
});

describe('contract snapshot', () => {
  const snapshot = JSON.parse(read('specs/parity.json'));

  test('tool names, budgets and artifact caps match the sources', () => {
    expect([...snapshot.tools].sort()).toEqual([...WORKFLOW_TOOL_NAMES].sort());
    expect(snapshot.toolBudgetBytes.default).toBe(WORKFLOW_MODEL_BUDGET_BYTES);
    expect(snapshot.toolBudgetBytes.get).toBe(GET_WORKFLOW_RUN_BUDGET_BYTES);
    expect(snapshot.toolBudgetBytes.default).toBe(WORKFLOW_TOOL_OUTPUT_BUDGET.default);
    expect(snapshot.toolBudgetBytes.get).toBe(WORKFLOW_TOOL_OUTPUT_BUDGET.get);
    expect(snapshot.artifactCaps.maxFileBytes).toBe(ARTIFACT_CAPS.maxFileBytes);
    expect(snapshot.artifactCaps.maxMarkdownBytes).toBe(ARTIFACT_CAPS.maxMarkdownBytes);
    expect(snapshot.artifactCaps.maxArtifactsPerRun).toBe(ARTIFACT_CAPS.maxArtifactsPerRun);
    expect(snapshot.artifactCaps.extensionContentTypes).toHaveLength(17);
  });

  test('default concurrency and skill paths match the sources', () => {
    expect(snapshot.defaultConcurrency.floor).toBe(WORKFLOW_DEFAULT_CONCURRENCY_FLOOR);
    expect(snapshot.defaultConcurrency.ceiling).toBe(WORKFLOW_DEFAULT_CONCURRENCY_MAX);
    expect(snapshot.defaultConcurrency.reserved).toBe(WORKFLOW_RESERVED_PARALLELISM);
    for (const [cores, expected] of Object.entries(snapshot.defaultConcurrency.examples)) {
      expect(resolveWorkflowDefaultConcurrency(() => Number(cores))).toBe(expected);
    }
    for (const [from, to] of Object.entries(snapshot.skillPaths)) {
      expect(transformSkillBody(`before ${from} after`)).toContain(String(to));
    }
  });

  test('locale keys in the snapshot exist in en and zh', () => {
    const english = flatKeys(en);
    const chinese = flatKeys(zh);
    for (const key of snapshot.locale.requiredKeys) {
      expect(english, `en.${key}`).toContain(key);
      expect(chinese, `zh.${key}`).toContain(key);
    }
    for (const prefix of snapshot.locale.requiredPrefixes) {
      expect(english.some((key) => key.startsWith(prefix)), `en ${prefix}*`).toBe(true);
      expect(chinese.some((key) => key.startsWith(prefix)), `zh ${prefix}*`).toBe(true);
    }
    for (const key of snapshot.locale.requiredExact) {
      expect(english).toContain(key);
      expect(chinese).toContain(key);
    }
    for (const key of snapshot.locale.removedKeys) {
      expect(english).not.toContain(key);
      expect(chinese).not.toContain(key);
    }
    expect(Object.keys(en.run.stopReason).sort()).toEqual([...snapshot.stopReasons].sort());
    expect(Object.keys(zh.run.stopReason).sort()).toEqual([...snapshot.stopReasons].sort());
  });
});

function packFiles(): string[] {
  const cli = npmCliPath();
  const result = cli
    ? spawnSync(process.execPath, [cli, 'pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    : spawnSync('npm pack --dry-run --json', { cwd: root, shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`npm pack --dry-run failed:\n${result.stderr || result.stdout}`);
  const start = result.stdout.indexOf('[');
  const end = result.stdout.lastIndexOf(']');
  if (start < 0 || end < start) throw new Error(`npm pack --dry-run returned no JSON:\n${result.stdout}`);
  const records = JSON.parse(result.stdout.slice(start, end + 1));
  const files = records[0]?.files;
  if (!Array.isArray(files)) throw new Error('npm pack --dry-run returned no file list');
  return files.map((entry: { path: string }) => entry.path);
}

function packageName(specifier: string): string {
  const segments = specifier.split('/');
  return segments[0].startsWith('@') ? `${segments[0]}/${segments[1]}` : segments[0];
}

function npmCliPath(): string | undefined {
  const candidate = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  return fs.existsSync(candidate) ? candidate : undefined;
}

// Minimal range parser for the `>=x <y` and exact forms used in package.json.
function rangeBounds(range: string): { lower?: string; upper?: string } {
  return {
    lower: />=\s*([0-9][^\s]*)/.exec(range)?.[1],
    upper: /<\s*([0-9][^\s]*)/.exec(range)?.[1],
  };
}

// Compares semver-like versions including prerelease segments; returns <0, 0, >0.
function compareVersions(left: string, right: string): number {
  const parse = (version: string) => {
    const [core, prerelease] = version.split('-', 2);
    return { core: core.split('.').map(Number), prerelease: prerelease ? prerelease.split('.') : [] };
  };
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.core.length, b.core.length); index += 1) {
    const diff = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const x = a.prerelease[index];
    const y = b.prerelease[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const numericX = /^\d+$/.test(x);
    const numericY = /^\d+$/.test(y);
    if (numericX && numericY) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return Math.sign(diff);
    } else if (numericX !== numericY) {
      return numericX ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

function flatKeys(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [prefix];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    flatKeys(child, prefix === '' ? key : `${prefix}.${key}`),
  );
}

function walk(directory: string): string[] {
  const out: string[] = [];
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return out;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules') continue;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...walk(target));
    else out.push(target);
  }
  return out;
}
