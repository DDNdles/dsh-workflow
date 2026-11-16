#!/usr/bin/env node
/**
 * Install or uninstall the packed dsh-workflow plugin.
 *
 * `--context` (default) builds, packs, and verifies the tarball in a minimal
 * Cordis context; it never touches a dsh profile. `--profile <name>` installs the
 * same tarball through the dsh plugin CLI for non-desktop profiles. The desktop
 * profile is Electron-owned and only prints the manual steps. Nothing is copied
 * or hard-linked from the workspace into a profile.
 *
 * Child processes never go through the `npm` sh shim that ZCode's world.run
 * resolves on Windows: the build runs with `process.execPath`, and npm itself is
 * spawned as `node <npm-cli.js>` (falling back to `npm.cmd`/`npm`).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const jsonMode = argv.includes('--json');
const profileName = option('--profile');
const uninstall = argv.includes('--uninstall');
const contextMode = argv.includes('--context') || (!profileName && !uninstall);
const steps = [];

if (profileName !== undefined && !/^[A-Za-z0-9._-]+$/.test(profileName)) fail('profile 名称只能包含字母、数字、点、下划线和短横线。');

if (profileName && argv.includes('--context')) fail('Choose either --context or --profile, not both.');
if (uninstall && !profileName) {
  if (argv.includes('--context')) {
    say('context 模式只校验打包产物，不写入任何 profile，无需卸载。');
    finish({ mode: 'context', uninstall: false, steps });
  }
  fail('--uninstall 需要配合 --profile <name> 使用。');
}

if (uninstall) {
  if (profileName === 'desktop') {
    const note = desktopInstructions('uninstall');
    say(note);
    finish({ mode: 'desktop', uninstall: true, manual: note, steps });
  }
  const profileDir = profileDirectory(profileName);
  runDsh(['plugin', '--profile', profileName, 'remove', 'dsh-workflow'], 'dsh plugin remove');
  const manifest = readJson(path.join(profileDir, 'package.json'));
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
  const bundles = manifest.dsh?.profile?.bundles ?? [];
  if (dependencies['dsh-workflow'] || bundles.includes('dsh-workflow')) {
    fail(`卸载后 profile ${profileName} 仍保留 dsh-workflow 依赖或 bundle 条目。`);
  }
  say(`已卸载：profile ${profileName} 的依赖与 bundle 列表均不再包含 dsh-workflow。`);
  finish({ mode: 'profile', profile: profileName, uninstall: true, steps });
}

let tarball;
if (contextMode) {
  runNode(['scripts/build.mjs'], 'build');
  tarball = packPackage();
  runNode(['scripts/verify-profile.mjs', '--context', '--tarball', tarball], 'verify-profile --context');
  finish({ mode: 'context', tarball, steps });
}

tarball = packPackage();
if (profileName === 'desktop') {
  const note = desktopInstructions('install', tarball);
  say(note);
  finish({ mode: 'desktop', tarball, manual: note, steps });
}

runDsh(['plugin', '--profile', profileName, 'add', tarball], 'dsh plugin add');
assertNoHardlinks(profileDirectory(profileName));
runNode(['scripts/verify-profile.mjs', '--profile', profileName], 'verify-profile --profile');
finish({ mode: 'profile', profile: profileName, tarball, steps });

function packPackage() {
  const destination = path.join(root, '.tmp-install', 'pack');
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  const result = runNpm(['pack', '--json', '--pack-destination', destination], 'npm pack', { capture: true });
  const stdout = result.stdout ?? '';
  const start = stdout.indexOf('[');
  const end = stdout.lastIndexOf(']');
  if (start < 0 || end < start) fail(`npm pack returned no JSON:\n${stdout}`);
  const packed = JSON.parse(stdout.slice(start, end + 1));
  const filename = packed[0]?.filename;
  if (!filename) fail(`npm pack produced no tarball:\n${stdout}`);
  const tarball = path.isAbsolute(filename) ? filename : path.join(destination, filename);
  say(`打包完成：${tarball}`);
  return tarball;
}

function runNode(args, label) {
  return runProcess(process.execPath, args, label);
}

function runNpm(args, label, options = {}) {
  const invocation = npmInvocation(args);
  return runProcess(invocation.command, invocation.args, label, { ...options, shell: invocation.shell });
}

function npmInvocation(args) {
  const cli = npmCliPath();
  if (cli) return { command: process.execPath, args: [cli, ...args], shell: false };
  // `npm.cmd` cannot be spawned directly on Windows without a shell.
  if (process.platform === 'win32') return { command: 'npm', args, shell: true };
  return { command: 'npm', args, shell: false };
}

function npmCliPath() {
  const candidates = [
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    process.env.npm_execpath,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.endsWith('.js') && fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

function runDsh(pluginArgs, label) {
  const binary = process.env.DSH_BIN ?? 'dsh';
  const command = [binary, ...pluginArgs.map(quote)].join(' ');
  return runProcess(command, [], label, { shell: true, dshRequired: true });
}

function quote(value) {
  return /[\s"]/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value;
}

function runProcess(command, args, label, { shell = false, capture = false, dshRequired = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    shell,
    stdio: capture ? 'pipe' : jsonMode ? 'pipe' : 'inherit',
    encoding: 'utf8',
  });
  if (result.error || result.status !== 0) {
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
    const detail = result.error ? result.error.message : `退出码 ${result.status ?? 1}`;
    if (dshRequired) {
      fail(`${label} 失败（${detail}）：未找到或无法执行 dsh CLI。请在安装 dsh 的环境中运行，或用 DSH_BIN 指向 dsh 可执行文件。\n${output}`);
    }
    fail(`${label} 失败（${detail}）。\n${output}`);
  }
  steps.push({ label, ok: true });
  if (jsonMode) steps[steps.length - 1].output = tail(`${result.stdout ?? ''}${result.stderr ?? ''}`);
  return result;
}

function assertNoHardlinks(profileDir) {
  const installed = path.join(profileDir, 'node_modules', 'dsh-workflow', 'dist', 'host', 'index.js');
  const workspace = path.join(root, 'dist', 'host', 'index.js');
  if (!fs.existsSync(installed) || !fs.existsSync(workspace)) return;
  const a = fs.statSync(installed);
  const b = fs.statSync(workspace);
  const comparable = a.ino !== 0 && b.ino !== 0;
  const linked = comparable && a.dev === b.dev && a.ino === b.ino && (a.nlink > 1 || b.nlink > 1);
  if (linked) fail('安装结果是工作区文件的硬链接；请用 tarball 安装，不要复制或链接仓库目录。');
  steps.push({ label: 'not-hardlinked', ok: true });
}

function profileDirectory(name) {
  const home = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh');
  return path.join(home, 'profiles', name);
}

function desktopInstructions(action, tarball) {
  if (action === 'uninstall') {
    return [
      'desktop profile 由 Electron 拥有，CLI 不管理其插件。请在 DeepSeek Harness Desktop 中卸载：',
      '  1. 打开 Settings → Plugins（或 Plugin Manager）。',
      '  2. 找到 dsh-workflow，选择 Remove，然后重启 Desktop。',
      '  3. 确认 ~/.dsh/profiles/desktop/package.json 的 dsh.profile.bundles 不再包含 dsh-workflow。',
    ].join('\n');
  }
  return [
    'desktop profile 由 Electron 拥有，npm CLI 拒绝其插件管理。请手工安装打包产物：',
    `  1. 在 Desktop 的 Bundled command runtime 中运行： dsh plugin --profile desktop add "${tarball}"`,
    '  2. 或者打开 Settings → Plugins → Install from file，选择上面的 tarball。',
    '  3. 重启 Desktop，并在 Settings → Plugins 中确认 dsh-workflow 条目为启用状态。',
    '  4. 运行 node scripts/verify-profile.mjs --profile desktop 只做清单级检查（不会启动运行时）。',
  ].join('\n');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function say(message) {
  if (jsonMode) steps.push({ label: 'message', message });
  else console.log(message);
}

function tail(text, limit = 4000) {
  const value = String(text ?? '');
  return value.length <= limit ? value : value.slice(-limit);
}

function finish(payload) {
  if (jsonMode) console.log(JSON.stringify({ ok: true, ...payload }, null, 2));
  process.exit(0);
}

function option(name) {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) fail(`${name} requires a value.`);
  return value;
}

function fail(message) {
  console.error(message);
  if (jsonMode) console.log(JSON.stringify({ ok: false, error: message, steps }, null, 2));
  process.exit(1);
}
