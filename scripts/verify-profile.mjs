#!/usr/bin/env node
/**
 * Verify an installed dsh-workflow package.
 *
 * `--context` packs the package (or reuses `--tarball`) and runs the vitest
 * install-context test against the packed tarball, so the assertion covers the
 * exact files npm would publish. `--profile <name>` only inspects the profile
 * manifest and installed package; it never claims runtime activation.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const report = { mode: 'context', profile: null, checks: [], ok: true };
const argv = process.argv.slice(2);
const jsonMode = argv.includes('--json');
const profileName = option('--profile');
const contextMode = argv.includes('--context') || !profileName;
const tarballOption = option('--tarball');

report.mode = contextMode ? 'context' : 'profile';
report.profile = profileName ?? null;

if (profileName !== undefined && !/^[A-Za-z0-9._-]+$/.test(profileName)) fail('profile 名称只能包含字母、数字、点、下划线和短横线。');
if (profileName && argv.includes('--context')) fail('Choose either --context or --profile, not both.');
if (!contextMode && !profileName) fail('Pass --context or --profile <name>.');

if (contextMode) {
  const tarball = tarballOption ? path.resolve(tarballOption) : packPackage();
  if (!fs.existsSync(tarball)) fail(`Tarball does not exist: ${tarball}`);
  record('tarball', tarball);
  record('tarballBytes', fs.statSync(tarball).size);
  // Run vitest through process.execPath: the `npx` sh shim cannot be spawned
  // directly on Windows. The test itself asserts the tarball file list, the
  // ACTIVE entry, the dshWorkflow service, every claimed RPC endpoint, the ten
  // tools and the single dynamic-workflows skill.
  const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
  if (!fs.existsSync(vitest)) fail('vitest is not installed; run npm install before verifying the packed artifact.');
  const result = spawnSync(process.execPath, [vitest, 'run', '--config', 'vitest.config.ts', 'tests/install-context.test.ts'], {
    cwd: root,
    stdio: jsonMode ? 'pipe' : 'inherit',
    encoding: 'utf8',
    env: { ...process.env, DSH_WORKFLOW_TARBALL: tarball, DSH_WORKFLOW_REPO_ROOT: root },
  });
  if (jsonMode) {
    record('vitestStdout', tail(result.stdout));
    record('vitestStderr', tail(result.stderr));
  }
  if (result.status !== 0) {
    report.ok = false;
    record('contextTest', { ok: false, exitCode: result.status ?? 1 });
    think('上下文安装校验失败：检查 tests/install-context.test.ts 的输出。');
  } else {
    record('contextTest', { ok: true });
    think('上下文安装校验通过：tarball 内的 dist/host/index.js 在最小 dsh 上下文中激活。');
  }
} else {
  const home = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh');
  const profileDir = path.join(home, 'profiles', profileName);
  const manifestPath = path.join(profileDir, 'package.json');
  if (!fs.existsSync(manifestPath)) fail(`Profile manifest not found: ${manifestPath}`);
  const manifest = readJson(manifestPath);
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
  const bundles = manifest.dsh?.profile?.bundles ?? [];
  const installedDir = path.join(profileDir, 'node_modules', 'dsh-workflow');
  const installedManifestPath = path.join(installedDir, 'package.json');

  record('profileManifest', manifestPath);
  record('profileDependency', dependencies['dsh-workflow'] ?? null);
  record('profileBundleSelected', bundles.includes('dsh-workflow'));
  if (!dependencies['dsh-workflow']) fail(`Profile ${profileName} does not depend on dsh-workflow.`);
  if (!bundles.includes('dsh-workflow')) fail(`Profile ${profileName} does not select the dsh-workflow bundle.`);
  if (!fs.existsSync(installedManifestPath)) fail(`Installed package not found: ${installedManifestPath}`);
  const installed = readJson(installedManifestPath);
  if (installed.name !== 'dsh-workflow') fail(`Installed package is ${installed.name}, expected dsh-workflow.`);
  for (const relative of ['dist/host/index.js', 'dist/client.js', 'skills/dynamic-workflows/SKILL.md', 'locale/en.json', 'locale/zh.json']) {
    if (!fs.existsSync(path.join(installedDir, relative))) fail(`Installed package is missing ${relative}.`);
  }
  record('installedVersion', installed.version);
  record('installedDshEngine', installed.engines?.dsh ?? null);
  if (typeof installed.engines?.dsh !== 'string') {
    fail(`Installed dsh-workflow ${installed.version} has no engines.dsh; reinstall it from the packed tarball.`);
  }
  const installedHost = path.join(installedDir, 'dist', 'host', 'index.js');
  const workspaceHost = path.join(root, 'dist', 'host', 'index.js');
  if (fs.existsSync(installedHost) && fs.existsSync(workspaceHost)) {
    const installedStat = fs.statSync(installedHost);
    const workspaceStat = fs.statSync(workspaceHost);
    const comparable = installedStat.ino !== 0 && workspaceStat.ino !== 0;
    if (comparable && installedStat.dev === workspaceStat.dev && installedStat.ino === workspaceStat.ino && (installedStat.nlink > 1 || workspaceStat.nlink > 1)) {
      fail('Installed package is hard-linked to the workspace; install the packed tarball instead of linking the checkout.');
    }
    record('hardLinkedToWorkspace', false);
  }
  record('annotation', `manifest-only: profile ${profileName} was not booted; runtime activation (entry state, RPC claims, tools) is not asserted here.`);
  if (profileName === 'desktop') record('desktopNote', 'desktop 由 Electron 拥有，安装与激活需在 Desktop 的命令运行时或 Plugin Manager 中验证。');
  think(`profile ${profileName} 清单检查通过（manifest-only，未启动运行时）。`);
}

if (jsonMode) console.log(JSON.stringify(report, null, 2));
if (!report.ok) process.exit(1);

function record(name, value) {
  report.checks.push({ name, value });
}

function think(message) {
  if (jsonMode) record('message', message);
  else console.log(message);
}

function option(name) {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) fail(`${name} requires a value.`);
  return value;
}

function packPackage() {
  const destination = path.join(root, '.tmp-install', 'pack');
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  const result = spawnSync(`npm pack --json --pack-destination "${destination.replaceAll('\\', '/')}"`, {
    cwd: root,
    shell: true,
    encoding: 'utf8',
  });
  if (result.status !== 0) fail(`npm pack failed:\n${result.stderr || result.stdout || ''}`);
  const packed = parsePackedJson(result.stdout);
  const filename = packed[0]?.filename;
  if (!filename) fail(`npm pack produced no tarball:\n${result.stdout}`);
  return path.isAbsolute(filename) ? filename : path.join(destination, filename);
}

function parsePackedJson(stdout) {
  const start = stdout.indexOf('[');
  const end = stdout.lastIndexOf(']');
  if (start < 0 || end < start) fail(`npm pack returned no JSON:\n${stdout}`);
  return JSON.parse(stdout.slice(start, end + 1));
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function tail(text, limit = 8000) {
  const value = String(text ?? '');
  return value.length <= limit ? value : value.slice(-limit);
}

function fail(message) {
  console.error(message);
  if (jsonMode) console.log(JSON.stringify({ ...report, ok: false, error: message }, null, 2));
  process.exit(1);
}
