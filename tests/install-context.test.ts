import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry';
import { TypertGatewayService } from '@deepseek-ai/dsh-api-gateway';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const installRoot = path.join(root, '.tmp-install');
const extractDir = path.join(installRoot, 'package');
const home = path.join(installRoot, 'home');
const parity = JSON.parse(fs.readFileSync(path.join(root, 'specs/parity.json'), 'utf8')) as { tools: string[]; rpcEndpoints: string[] };

let fiber: any;
let ctx: any;
let gateway: TypertGatewayService;
let tarball: string;
let registeredTools: any[] = [];
let registeredSkills: any[] = [];
let registeredCommands: any[] = [];

beforeAll(async () => {
  tarball = process.env.DSH_WORKFLOW_TARBALL ?? packTarball();
  expect(fs.existsSync(tarball), `tarball must exist: ${tarball}`).toBe(true);
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(extractDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  extractTarball(tarball);

  const pluginPath = path.join(extractDir, 'package', 'dist', 'host', 'index.js');
  expect(fs.existsSync(pluginPath), 'packed host entry must exist').toBe(true);
  const plugin = await import(pathToFileURL(pluginPath).href);

  ctx = new Context();
  new TypertRegistry(ctx);
  ctx.provide('remoteAccess', { decide: () => ({ allowed: true }) });
  gateway = new TypertGatewayService(ctx, {
    websocketHeartbeatIntervalMs: 2000,
    streamInboxBytes: 262144,
    websocketCompression: 'deflate',
  });

  const agent = {
    id: 'session-1',
    options: {},
    session: { id: 'session-1', header: { delegationDepth: 0 } },
    followup: async () => undefined,
  };
  ctx.provide('agents', { get: (id: string) => (id === agent.id ? agent : undefined) });
  ctx.provide('subagents', { registerProvider: () => () => undefined });
  ctx.provide('skills', {
    register: (definition: any) => {
      registeredSkills.push(definition);
      return () => undefined;
    },
  });
  ctx.provide('tools', {
    register: (definition: any) => {
      registeredTools.push(definition);
      return () => undefined;
    },
  });
  ctx.provide('commands', {
    find: () => undefined,
    register: (definition: any) => {
      registeredCommands.push(definition);
      return () => undefined;
    },
  });
  ctx.provide('approval', { available: () => false, request: async () => 'unavailable' });
  ctx.provide('llm', { listProviders: () => [], listModels: async () => [] });
  for (const name of ['sessionPersistence', 'sessionQuery', 'ptcRuntime', 'sandboxPolicy', 'sandbox', 'subprocess', 'workingDirectory', 'fs']) {
    ctx.provide(name, {});
  }

  fiber = ctx.plugin(plugin, { dataDir: home });
  await fiber;
}, 180000);

afterAll(async () => {
  try {
    await fiber?.dispose?.();
  } catch {
    // 已释放过的 fiber 再释放不应影响测试结论。
  }
  fs.rmSync(installRoot, { recursive: true, force: true });
});

describe('packed dsh-workflow in a minimal dsh context', () => {
  test('the tarball carries the runtime files the host reads', () => {
    for (const relative of [
      'dist/host/index.js',
      'dist/client.js',
      'locale/de.json',
      'locale/en.json',
      'locale/es.json',
      'locale/fr.json',
      'locale/ja.json',
      'locale/pt.json',
      'locale/ru.json',
      'locale/zh.json',
      'skills/dynamic-workflows/SKILL.md',
      'vendor/zcode/dynamic-workflow/dist/index.js',
      'vendor/zcode/dynamic-workflow-runtime/dist/index.js',
      'vendor/zcode/presentation/ui/components/workflow-timeline/timeline-model.js',
      'vendor/zcode/presentation/ui/components/workflow-timeline/timeline-holes.js',
    ]) {
      expect(fs.existsSync(path.join(extractDir, 'package', relative)), `${relative} must be in the tarball`).toBe(true);
    }
  });

  test('the packed manifest keeps the peer matrix inside the engines.dsh window', () => {
    const installed = JSON.parse(fs.readFileSync(path.join(extractDir, 'package', 'package.json'), 'utf8'));
    expect(installed.engines.dsh).toBe('>=0.2.2-rc.1 <0.3.0');
    for (const name of ['@deepseek-ai/dsh-api-gateway', '@deepseek-ai/dsh-typert-protocol', '@deepseek-ai/dsh-typert-registry']) {
      expect(installed.devDependencies[name], `${name} must stay on the rc.1 development line`).toBe('0.2.2-rc.1');
    }
    for (const [name, version] of Object.entries(installed.devDependencies ?? {})) {
      if (name.startsWith('@deepseek-ai/dsh-')) {
        expect(version, `${name} must stay on the rc.1 development line`).toBe('0.2.2-rc.1');
      }
    }
    expect(installed.peerDependencies['@deepseek-ai/cordis']).toBe('>=4.1.0 <5.0.0');
    expect(installed.peerDependencies['@deepseek-ai/schemastery']).toBe('>=3.19.0 <4.0.0');
    const engine = rangeBounds(installed.engines.dsh);
    const dshPeers = Object.keys(installed.peerDependencies).filter((name) => name.startsWith('@deepseek-ai/dsh-'));
    expect(dshPeers.length).toBeGreaterThan(0);
    for (const name of dshPeers) {
      const bounds = rangeBounds(installed.peerDependencies[name]);
      expect(compareVersions(bounds.lower as string, engine.lower as string), `${name} lower bound`).toBeGreaterThanOrEqual(0);
      expect(compareVersions(bounds.upper as string, engine.upper as string), `${name} upper bound`).toBeLessThanOrEqual(0);
    }
  });

  test('the tarball ships no source maps or sourceMappingURL comments', () => {
    const files = walkFiles(path.join(extractDir, 'package'));
    expect(files.filter((file) => file.endsWith('.map'))).toEqual([]);
    const textFiles = files.filter((file) => file.endsWith('.d.ts') || /\.(?:js|mjs|cjs|css)$/.test(file));
    expect(textFiles.length).toBeGreaterThan(0);
    const offenders = textFiles
      .filter((file) => fs.readFileSync(file, 'utf8').includes('sourceMappingURL'))
      .map((file) => path.relative(extractDir, file));
    expect(offenders, 'shipped code and declarations must not point at stripped maps').toEqual([]);
  });

  test('the host entry reaches the active fiber state', () => {
    expect(fiber.state, 'fiber state 2 means the entry activated with every injected service present').toBe(2);
  });

  test('the dshWorkflow Remote service is mounted', () => {
    expect(ctx.get('dshWorkflow')).toBeTruthy();
  });

  test('the real gateway claims the compatibility endpoint and every named endpoint', () => {
    const claims = (endpoint: string) => (gateway as unknown as { claimsEndpoint(endpoint: string): boolean }).claimsEndpoint(endpoint);
    const hint = 'The packed dist may predate src/host/rpc.ts; run npm run build before packing.';
    expect(claims('dshWorkflow/call'), hint).toBe(true);
    for (const endpoint of parity.rpcEndpoints) {
      expect(claims(`dshWorkflow/${endpoint}`), `${hint} dshWorkflow/${endpoint} must be claimed`).toBe(true);
    }
    expect(claims('dshWorkflow/not-an-endpoint')).toBe(false);
  });

  test('the model-facing tool set includes the eight contract tools, ListModels, and WorkflowModels', () => {
    const hint = 'The packed dist may predate src/host/tool-contracts.ts; run npm run build before packing.';
    expect(registeredTools.map((tool) => tool.name).sort(), hint).toEqual([...parity.tools, 'ListModels', 'WorkflowModels'].sort());
    for (const tool of registeredTools) {
      expect(tool.parameters?.type, `${tool.name} parameters are a JSON object schema`).toBe('object');
      expect(tool.output?.render, `${tool.name} renders through its output`).toBeTypeOf('function');
    }
  });

  test('only one dynamic-workflows skill is registered and it carries the DSH paths', () => {
    const hint = 'The packed dist may predate src/host/skill-body.ts; run npm run build before packing.';
    expect(registeredSkills, hint).toHaveLength(1);
    expect(registeredSkills[0].name).toBe('dynamic-workflows');
    expect(typeof registeredSkills[0].source).toBe('string');
    expect((registeredSkills[0].source as string).length).toBeGreaterThan(0);
    expect(registeredSkills[0].content).toContain('.dsh/workflow-drafts');
    expect(registeredSkills[0].content).not.toContain('.zcode/workflows');
    expect(registeredSkills[0].content.length).toBeGreaterThan(1000);
  });

  test('the /workflow command is registered once', () => {
    expect(registeredCommands).toHaveLength(1);
    expect(registeredCommands[0].name).toBe('workflow');
  });

  test('the host requests the approval service', () => {
    expect(ctx.get('approval')).toBeTruthy();
  });
});

function packTarball(): string {
  const destination = path.join(installRoot, 'pack');
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  const cli = npmCliPath();
  const result = cli
    ? spawnSync(process.execPath, [cli, 'pack', '--json', '--pack-destination', destination], {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
    : spawnSync(`npm pack --json --pack-destination "${destination.replaceAll('\\', '/')}"`, {
        cwd: root,
        shell: true,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
  if (result.status !== 0) throw new Error(`npm pack failed:\n${result.stderr || result.stdout}`);
  const start = result.stdout.indexOf('[');
  const end = result.stdout.lastIndexOf(']');
  if (start < 0 || end < start) throw new Error(`npm pack returned no JSON:\n${result.stdout}`);
  const records = JSON.parse(result.stdout.slice(start, end + 1));
  const filename = records[0]?.filename;
  if (!filename) throw new Error('npm pack produced no tarball');
  return path.isAbsolute(filename) ? filename : path.join(destination, filename);
}

function npmCliPath(): string | undefined {
  const candidate = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  return fs.existsSync(candidate) ? candidate : undefined;
}

function rangeBounds(range: string): { lower?: string; upper?: string } {
  return {
    lower: />=\s*([0-9][^\s]*)/.exec(range)?.[1],
    upper: /<\s*([0-9][^\s]*)/.exec(range)?.[1],
  };
}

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

function walkFiles(directory: string): string[] {
  const out: string[] = [];
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return out;
    throw error;
  }
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(target));
    else out.push(target);
  }
  return out;
}

function extractTarball(file: string): void {
  // Git Bash ships GNU tar, which reads `C:\...` as a remote host; prefer the
  // Windows bsdtar that understands drive-letter paths.
  const systemTar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  const tar = process.platform === 'win32' && fs.existsSync(systemTar) ? systemTar : 'tar';
  const args = process.platform === 'win32' && tar === 'tar' ? ['--force-local', '-xf', file, '-C', extractDir] : ['-xf', file, '-C', extractDir];
  const result = spawnSync(tar, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`Could not extract ${file}:\n${result.stderr || result.stdout}`);
  }
}
