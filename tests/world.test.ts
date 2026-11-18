import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_CAPS, WORLD_READ_CAPS } from '@zcode/dynamic-workflow';
import { DEFAULT_WORLD_READ_MAX_BYTES, World, findRuntimeRipgrep, resolveBundledRipgrepPath, runtimeRipgrepRoots } from '../src/driver/world.js';

const tempDirs: string[] = [];

async function tempDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-world-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

function makeHandle(stdout: string, stderr = '', exitCode = 0) {
  return {
    stdout: Readable.from([stdout]),
    stderr: Readable.from([stderr]),
    done: Promise.resolve({ exitCode, signal: null }),
    terminate: vi.fn(),
    waitForExit: vi.fn(async () => true),
  };
}

/** 读真实文件、但按 dsh-fs 端口语义行事的假文件系统：`maxBytes` 必填，超限抛 FS_TOO_LARGE（不截断）。 */
function fakeFs() {
  return {
    resolve: vi.fn(async (target: string) => ({ targetKey: target, displayPath: target })),
    readBytes: vi.fn(async (target: any, _signal: AbortSignal, maxBytes: number) => {
      const file = typeof target === 'string' ? target : target.targetKey;
      const bytes = await fs.readFile(file);
      if (bytes.length > maxBytes) {
        const error: any = new Error(`cannot read "${file}": ${bytes.length} bytes exceeds the ${maxBytes}-byte limit`);
        error.code = 'FS_TOO_LARGE';
        throw error;
      }
      return new Uint8Array(bytes);
    }),
  };
}

function worldWith(stdout: string, stderr = '', exitCode = 0) {
  const handle = makeHandle(stdout, stderr, exitCode);
  const ctx: any = {
    subprocess: {
      resolveExecutable: vi.fn(async () => 'C:/tools/command.exe'),
      spawn: vi.fn(() => handle),
    },
    sandboxPolicy: { resolve: vi.fn(() => ({ mode: 'workspace-write', workspaceRoot: 'C:/workspace' })) },
    sandbox: { confine: vi.fn(async (argv: string[]) => ({ argv: ['C:/sandbox', ...argv] })) },
    fs: fakeFs(),
  };
  const parent: any = { session: { header: { id: 'session' } } };
  const instance = new World(ctx, parent, 'C:/workspace', 'C:/artifacts', new AbortController().signal);
  return { instance, ctx, handle };
}

/** 按 argv 逐条应答的假 subprocess；`rg` 是否可用由 `rg` 选项控制。 */
function scriptedWorld(respond: (argv: string[]) => { stdout?: string; stderr?: string; exitCode?: number }, options: { rg?: boolean } = {}) {
  const calls: string[][] = [];
  const handles: ReturnType<typeof makeHandle>[] = [];
  const ctx: any = {
    subprocess: {
      resolveExecutable: vi.fn(async (command: string) => {
        if (command === 'rg' && options.rg !== true) throw Object.assign(new Error('subprocess-local: command "rg" was not found on PATH'), { code: 'ENOENT' });
        return `C:/tools/${path.basename(command)}`;
      }),
      spawn: vi.fn((spec: any) => {
        calls.push(spec.argv);
        const answer = respond(spec.argv);
        const handle = makeHandle(answer.stdout ?? '', answer.stderr ?? '', answer.exitCode ?? 0);
        handles.push(handle);
        return handle;
      }),
    },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
    sandbox: { confine: async (argv: string[]) => ({ argv }) },
    fs: fakeFs(),
  };
  const parent: any = { session: { header: { id: 'session' } } };
  const workspace = path.join(os.tmpdir(), 'dsh-world-scripted');
  const instance = new World(ctx, parent, workspace, path.join(os.tmpdir(), 'dsh-world-scripted-artifacts'), new AbortController().signal);
  return { instance, ctx, calls, handles };
}

async function workspaceWith(files: Record<string, string | Buffer>) {
  const dir = await tempDir();
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(dir, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
  const { ctx } = scriptedWorld(() => ({}));
  const artifacts = path.join(await tempDir(), 'artifacts');
  const instance = new World(ctx, { session: { header: { id: 'session' } } }, dir, artifacts, new AbortController().signal);
  return { dir, instance, ctx, artifacts };
}

describe('workflow world subprocess', () => {
  it('resolves and confines commands before managed spawn', async () => {
    const { instance, ctx } = worldWith('ok\n', 'warning\n', 4);
    await expect(instance.command('tool', ['--flag'])).resolves.toEqual({ exitCode: 4, stdout: 'ok\n', stderr: 'warning\n' });
    expect(ctx.subprocess.resolveExecutable).toHaveBeenCalledWith('tool', undefined, expect.any(AbortSignal));
    expect(ctx.sandboxPolicy.resolve).toHaveBeenCalledWith({ session: expect.any(Object) });
    expect(ctx.sandbox.confine).toHaveBeenCalledWith(['C:/tools/command.exe', '--flag'], expect.objectContaining({ mode: 'workspace-write' }), expect.any(AbortSignal));
    expect(ctx.subprocess.spawn).toHaveBeenCalledWith(expect.objectContaining({
      argv: ['C:/sandbox', 'C:/tools/command.exe', '--flag'],
      cwd: 'C:/workspace',
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    }));
  });

  it('keeps only the requested output tail', async () => {
    const { instance } = worldWith('0123456789', 'abcdefghij');
    await expect(instance.command('tool', [], { output: { tail: 4 } })).resolves.toEqual({ exitCode: 0, stdout: '6789', stderr: 'ghij' });
  });

  it('keeps ZCode timeout and output argument boundaries', async () => {
    const { instance, ctx } = worldWith('ok');
    await expect(instance.command('tool', [], { timeoutMs: 2_147_483_648 })).resolves.toMatchObject({ exitCode: 0, stdout: 'ok' });
    await expect(instance.read('run', ['tool', [], { output: { tail: 0 } }])).rejects.toMatchObject({ code: 'DriverError' });
    await expect(instance.read('run', ['tool', [], { output: { tail: 2, other: true } }])).rejects.toMatchObject({ code: 'DriverError' });
    await expect(instance.read('run', ['tool', ['not-a-string', 4]])).rejects.toMatchObject({ code: 'DriverError' });
    expect(ctx.subprocess.spawn).toHaveBeenCalledTimes(1);
  });

  it('terminates and rejects oversized full output', async () => {
    const { instance, handle } = worldWith('x'.repeat(WORLD_READ_CAPS.runStdoutMaxBytes + 1));
    await expect(instance.command('tool')).rejects.toMatchObject({ code: 'WorldReadCapExceeded' });
    expect(handle.terminate).toHaveBeenCalledTimes(1);
  });
});

describe('world read caps', () => {
  it('defaults files.read to a 64 MiB cap and always passes cap+1 to dsh-fs', async () => {
    expect(DEFAULT_WORLD_READ_MAX_BYTES).toBe(64 * 1024 * 1024);
    const payload = 'a'.repeat(9 * 1024 * 1024);
    const { instance, ctx } = await workspaceWith({ 'big.txt': payload });
    await expect(instance.read('read', ['big.txt'])).resolves.toHaveLength(payload.length);
    expect(ctx.fs.readBytes).toHaveBeenCalledWith(expect.anything(), expect.any(AbortSignal), DEFAULT_WORLD_READ_MAX_BYTES + 1);
  });

  it('rejects one byte over an explicit cap, whether the port or the probe notices', async () => {
    const { instance, ctx } = await workspaceWith({ 'four.txt': 'abcd', 'five.txt': 'abcde', 'six.txt': 'abcdef' });
    // 恰好 cap：读得到。
    await expect(instance.file('four.txt', 4)).resolves.toHaveLength(4);
    expect(ctx.fs.readBytes).toHaveBeenLastCalledWith(expect.anything(), expect.any(AbortSignal), 5);
    // cap+1 字节：端口放行（maxBytes = cap+1），本侧的探针拒绝。
    await expect(instance.file('five.txt', 4)).rejects.toMatchObject({ code: 'WorldReadCapExceeded' });
    // 远超 maxBytes：端口以 FS_TOO_LARGE 拒绝，本侧归一成同一个世界读取上限。
    await expect(instance.file('six.txt', 4)).rejects.toMatchObject({ code: 'WorldReadCapExceeded' });
  });

  it('rejects an invalid world.run timeout without spawning', async () => {
    const { instance, ctx } = await workspaceWith({});
    await expect(instance.read('run', ['tool', [], { timeoutMs: 0 }])).rejects.toMatchObject({ code: 'DriverError' });
    expect(ctx.subprocess.spawn).not.toHaveBeenCalled();
  });
});

describe('files.grep', () => {
  it('still works when no ripgrep is reachable: skips .git, binaries, and honours the glob', async () => {
    // 前提：本仓库不直接依赖 @vscode/ripgrep（打包契约如此），所以默认解析必须落空，
    // 这条用例才真的在测进程内回退。装上了就大声失败，而不是静默改成测 ripgrep。
    await expect(resolveBundledRipgrepPath()).resolves.toBeUndefined();
    const { instance, ctx } = await workspaceWith({
      'src/a.ts': 'const needle = 1;\nexport const other = 2;\n',
      'src/nested/b.ts': 'needle\n',
      'docs/a.md': 'needle in docs\n',
      'notes.txt': 'needle at root\n',
      '.git/HEAD': 'needle in the git dir\n',
      'bin/blob.bin': Buffer.concat([Buffer.from([0, 1, 2, 3]), Buffer.from('needle\n')]),
    });

    const matches = await instance.read('grep', ['needle']) as { path: string; line: number; text: string }[];
    expect(matches).toEqual([
      { path: 'docs/a.md', line: 1, text: 'needle in docs' },
      { path: 'notes.txt', line: 1, text: 'needle at root' },
      { path: 'src/a.ts', line: 1, text: 'const needle = 1;' },
      { path: 'src/nested/b.ts', line: 1, text: 'needle' },
    ]);
    // 没有 rg 可解析：一次 spawn 都不应该发生。
    expect(ctx.subprocess.spawn).not.toHaveBeenCalled();
    expect(ctx.subprocess.resolveExecutable).toHaveBeenCalledWith('rg', undefined, expect.any(AbortSignal));

    // rg 的 glob 语义：不带斜杠的模式匹配任意深度，而不是只在根目录。
    const scoped = await instance.read('grep', ['needle', '*.ts']) as { path: string }[];
    expect(scoped.map(match => match.path)).toEqual(['src/a.ts', 'src/nested/b.ts']);
  });

  it('rejects a grep hit total over the 2000-match cap', async () => {
    const { instance } = await workspaceWith({ 'big.txt': 'hit\n'.repeat(2001) });
    await expect(instance.read('grep', ['hit'])).rejects.toMatchObject({ code: 'WorldReadCapExceeded' });
  });

  it('spawns ripgrep with --no-config and parses its JSON stream', async () => {
    const dir = await tempDir();
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src/a.ts'), 'const needle = 1;\n');
    const records = [
      { type: 'begin', data: { path: { text: './src/a.ts' } } },
      { type: 'match', data: { path: { text: './src/a.ts' }, line_number: 3, lines: { text: 'const needle = 1;\n' } } },
      { type: 'end', data: { path: { text: './src/a.ts' } } },
    ];
    const { instance, ctx, calls } = scriptedWorld(argv => {
      const args = argv.slice(1);
      if (args.includes('--json')) return { stdout: records.map(record => JSON.stringify(record)).join('\n') + '\n' };
      return { stderr: 'unexpected command', exitCode: 2 };
    }, { rg: true });
    const scoped = new World(ctx, { session: { header: { id: 'session' } } }, dir, path.join(await tempDir(), 'artifacts'), new AbortController().signal);

    await expect(scoped.read('grep', ['needle', '*.ts'])).resolves.toEqual([{ path: 'src/a.ts', line: 3, text: 'const needle = 1;' }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([
      'C:/tools/rg',
      '--no-config',
      '--json',
      '--max-count',
      String(WORLD_READ_CAPS.grepMaxMatches + 1),
      '--glob',
      '*.ts',
      '--',
      'needle',
      '.',
    ]);
  });

  it('stops ripgrep as soon as the cap+1 match arrives', async () => {
    const dir = await tempDir();
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src/a.ts'), 'hit\n');
    const records = Array.from({ length: WORLD_READ_CAPS.grepMaxMatches + 1 }, (_, index) => JSON.stringify({
      type: 'match',
      data: { path: { text: './src/a.ts' }, line_number: index + 1, lines: { text: 'hit\n' } },
    }));
    const { ctx, handles } = scriptedWorld(() => ({ stdout: `${records.join('\n')}\n` }), { rg: true });
    const scoped = new World(ctx, { session: { header: { id: 'session' } } }, dir, path.join(await tempDir(), 'artifacts'), new AbortController().signal);

    await expect(scoped.read('grep', ['hit'])).rejects.toMatchObject({ code: 'WorldReadCapExceeded' });
    expect(handles).toHaveLength(1);
    expect(handles[0].terminate).toHaveBeenCalledTimes(1);
  });

  it('resolves @vscode/ripgrep from the dsh-tool-fs-search require base', async () => {
    const root = await tempDir();
    const searchPackage = path.join(root, 'node_modules', '@deepseek-ai', 'dsh-tool-fs-search', 'package.json');
    const ripgrepPackage = path.join(root, 'node_modules', '@vscode', 'ripgrep');
    await fs.mkdir(path.dirname(searchPackage), { recursive: true });
    await fs.mkdir(ripgrepPackage, { recursive: true });
    await fs.writeFile(searchPackage, JSON.stringify({ name: '@deepseek-ai/dsh-tool-fs-search', main: 'lib/index.js' }));
    await fs.writeFile(path.join(ripgrepPackage, 'package.json'), JSON.stringify({ name: '@vscode/ripgrep', main: 'index.js' }));
    await fs.writeFile(path.join(ripgrepPackage, 'index.js'), "module.exports = { rgPath: 'C:/fake/rg.exe' };\n");

    await expect(resolveBundledRipgrepPath(searchPackage)).resolves.toBe('C:/fake/rg.exe');
    // 另一个目录树里既没有 dsh-tool-fs-search 也没有 @vscode/ripgrep：解析出 undefined 而不是抛错。
    const bare = await tempDir();
    await expect(resolveBundledRipgrepPath(path.join(bare, 'package.json'))).resolves.toBeUndefined();
  });

  it('falls back to in-process grep when spawning ripgrep fails with ENOENT', async () => {
    const dir = await tempDir();
    await fs.writeFile(path.join(dir, 'sample.txt'), 'needle line\n');
    const ctx: any = {
      subprocess: {
        resolveExecutable: vi.fn(async () => 'rg'),
        spawn: vi.fn(() => {
          const err = Object.assign(new Error('spawn rg ENOENT'), { code: 'ENOENT' });
          return {
            stdout: Readable.from([]),
            stderr: Readable.from([]),
            done: Promise.reject(err),
            terminate: vi.fn(),
            waitForExit: vi.fn(async () => true),
          };
        }),
      },
      sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
      sandbox: { confine: async (argv: string[]) => ({ argv }) },
      fs: fakeFs(),
    };
    const instance = new World(ctx, { session: { header: { id: 'session' } } }, dir, path.join(dir, 'artifacts'), new AbortController().signal);
    await expect(instance.read('grep', ['needle'])).resolves.toEqual([
      { path: 'sample.txt', line: 1, text: 'needle line' },
    ]);
  });

  it('finds the unpacked ripgrep binary of the shipped runtime', async () => {
    const root = await tempDir();
    const packageName = `@vscode/ripgrep-${process.platform}-${process.arch}`;
    const binary = process.platform === 'win32' ? 'rg.exe' : 'rg';
    const rg = path.join(root, packageName, 'bin', binary);
    await fs.mkdir(path.dirname(rg), { recursive: true });
    await fs.writeFile(rg, 'fake');
    expect(findRuntimeRipgrep([root])).toBe(rg);
    // A root without the platform package is skipped instead of throwing.
    const other = await tempDir();
    expect(findRuntimeRipgrep([other, root])).toBe(rg);
    expect(findRuntimeRipgrep([other])).toBeUndefined();
  });

  it('derives runtime roots from resourcesPath and the executable location', () => {
    const roots = runtimeRipgrepRoots({
      resourcesPath: path.join('R:', 'bundle', 'resources'),
      execPath: path.join('E:', 'app', 'Harness.exe'),
    });
    expect(roots).toContain(path.join('R:', 'bundle', 'resources', 'app.asar.unpacked', 'dsh', 'node_modules'));
    expect(roots).toContain(path.join('R:', 'bundle', 'resources', 'app.asar.unpacked', 'node_modules'));
    expect(roots).toContain(path.join('E:', 'app', 'resources', 'app.asar.unpacked', 'dsh', 'node_modules'));
    expect(runtimeRipgrepRoots({ resourcesPath: '', execPath: '' })).toEqual([]);
  });
});

describe('git world reads', () => {
  const statusOutput = [
    '# branch.oid abcdef',
    '# branch.head feature/x',
    '1 .M N... 100644 100644 100644 aaa bbb sub/src/a.ts',
    '2 R. N... 100644 100644 100644 aaa bbb R100 sub/new.ts',
    'sub/old.ts',
    '? sub/untracked.ts',
    'u UU N... 100644 100644 100644 100644 aaa bbb ccc sub/conflict.ts',
    '',
  ].join('\0');

  it('reads status with porcelain v2 -z --branch and strips the subdirectory prefix', async () => {
    const { instance, calls } = scriptedWorld(argv => {
      const args = argv.slice(1);
      if (args[0] === 'rev-parse') return { stdout: 'sub/\n' };
      if (args[0] === 'status') return { stdout: statusOutput };
      return { stderr: `unexpected git ${args.join(' ')}`, exitCode: 2 };
    });

    await expect(instance.read('git-status', [])).resolves.toEqual({
      branch: 'feature/x',
      clean: false,
      staged: ['new.ts'],
      unstaged: ['conflict.ts', 'src/a.ts'],
      untracked: ['untracked.ts'],
    });
    expect(calls.map(argv => argv.slice(1))).toEqual([
      ['rev-parse', '--show-prefix'],
      ['status', '--porcelain=v2', '-z', '--branch', '--', '.'],
    ]);
  });

  it('reads changed files with --full-name for untracked paths and strips the prefix', async () => {
    const { instance, calls } = scriptedWorld(argv => {
      const args = argv.slice(1);
      if (args[0] === 'rev-parse') return { stdout: 'sub/\n' };
      if (args[0] === 'diff') return { stdout: 'sub/a.ts\0sub/b.ts\0' };
      if (args[0] === 'ls-files') return { stdout: 'sub/c.ts\0' };
      return { stderr: `unexpected git ${args.join(' ')}`, exitCode: 2 };
    });

    await expect(instance.read('git-changed-files', [])).resolves.toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(calls.map(argv => argv.slice(1))).toEqual([
      ['rev-parse', '--show-prefix'],
      ['diff', '--name-only', '-z', 'HEAD', '--', '.'],
      ['ls-files', '--others', '--exclude-standard', '-z', '--full-name', '--', '.'],
    ]);

    // 给了 base 时只有一条 diff：未跟踪文件与任何 ref 都无从比较。
    calls.length = 0;
    await expect(instance.read('git-changed-files', ['main'])).resolves.toEqual(['a.ts', 'b.ts']);
    expect(calls.map(argv => argv.slice(1))).toEqual([
      ['rev-parse', '--show-prefix'],
      ['diff', '--name-only', '-z', 'main', '--', '.'],
    ]);
  });

  it('diffs with --relative and accepts a deleted path without checking it exists', async () => {
    const patch = 'diff --git a/deleted.txt b/deleted.txt\ndeleted file mode 100644\n';
    const { instance, ctx, calls } = scriptedWorld(argv => {
      const args = argv.slice(1);
      if (args[0] === 'diff') return { stdout: patch };
      return { stderr: `unexpected git ${args.join(' ')}`, exitCode: 2 };
    });

    await expect(instance.read('git-diff', ['HEAD', 'deleted.txt'])).resolves.toBe(patch);
    expect(calls.map(argv => argv.slice(1))).toEqual([
      ['diff', '--no-ext-diff', '--relative', 'HEAD', '--', 'deleted.txt'],
    ]);
    // 已删除文件在磁盘上不存在：diff 绝不能先做存在性检查。
    expect(ctx.fs.readBytes).not.toHaveBeenCalled();
  });

  it('rejects an escaping git path before spawning anything', async () => {
    const { instance, calls } = scriptedWorld(() => ({ stdout: '' }));
    await expect(instance.read('git-diff', ['HEAD', '../outside.txt'])).rejects.toMatchObject({ code: 'DriverError' });
    await expect(instance.read('git-diff', ['-p', 'x'])).rejects.toMatchObject({ code: 'DriverError' });
    expect(calls).toHaveLength(0);
  });

  it('normalizes git failures into a catchable DriverError', async () => {
    const { instance } = scriptedWorld(argv => {
      const args = argv.slice(1);
      if (args[0] === 'rev-parse') return { stderr: 'fatal: not a git repository (or any of the parent directories)\n', exitCode: 128 };
      return { stdout: '' };
    });
    await expect(instance.read('git-status', [])).rejects.toMatchObject({ code: 'DriverError', message: expect.stringContaining('fatal: not a git repository') });
  });
});

describe('artifact publish caps', () => {
  const base = { runId: 'run-1', siteId: 'artifact#1', ordinal: 1 } as const;

  it('rejects a file over the 20 MiB artifact cap', async () => {
    expect(ARTIFACT_CAPS.maxFileBytes).toBe(20 * 1024 * 1024);
    const { instance } = await workspaceWith({ 'big.bin': Buffer.alloc(21 * 1024 * 1024, 7) });
    await expect(instance.publish({ ...base, op: 'file', id: 'big', version: 1, path: 'big.bin' }))
      .rejects.toMatchObject({ code: 'ArtifactTooLarge' });
  });

  it('publishes a small file with the artifact cap (not the read cap) on dsh-fs', async () => {
    const { instance, ctx } = await workspaceWith({ 'small.bin': Buffer.alloc(1024, 3) });
    const record = await instance.publish({ ...base, op: 'file', id: 'small', version: 1, path: 'small.bin' });
    expect(record).toMatchObject({ id: 'small', kind: 'file', version: 1, bytes: 1024, contentType: 'application/octet-stream', sourcePath: 'small.bin' });
    expect(record.uri).toMatch(/^dsh-workflow-artifact:/);
    expect(ctx.fs.readBytes).toHaveBeenLastCalledWith(expect.anything(), expect.any(AbortSignal), ARTIFACT_CAPS.maxFileBytes + 1);
  });

  it('rejects markdown over 256 KiB but keeps text/markdown for a small one', async () => {
    const { instance, artifacts } = await workspaceWith({});
    await expect(instance.publish({ ...base, op: 'markdown', id: 'doc', version: 1, content: 'x'.repeat(300 * 1024) }))
      .rejects.toMatchObject({ code: 'ArtifactTooLarge' });
    const record = await instance.publish({ ...base, op: 'markdown', id: 'doc', version: 1, content: '# hi' });
    expect(record).toMatchObject({ kind: 'markdown', contentType: 'text/markdown', bytes: 4 });
    // 字节确实落进了 artifact store（uri 是这次发布的落点），不是只回了一条记录。
    const stored = record.uri!.slice('dsh-workflow-artifact:'.length);
    expect(stored.endsWith('.md')).toBe(true);
    await expect(fs.readFile(path.join(artifacts, stored), 'utf8')).resolves.toBe('# hi');
  });

  it('prefers opts.contentType and maps xlsx through the official extension table', async () => {
    const { instance } = await workspaceWith({ 'data.txt': 'a,b\n', 'report.xlsx': 'x', 'blob.bin': 'y' });
    const csv = await instance.publish({ ...base, op: 'file', id: 'data', version: 1, path: 'data.txt', opts: { contentType: 'text/csv' } });
    expect(csv.contentType).toBe('text/csv');
    const xlsx = await instance.publish({ ...base, op: 'file', id: 'report', version: 1, path: 'report.xlsx' });
    expect(xlsx.contentType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    // 表外的扩展名不猜（没有 magic-byte 嗅探），给下载卡用的兜底类型。
    const unknown = await instance.publish({ ...base, op: 'file', id: 'blob', version: 1, path: 'blob.bin' });
    expect(unknown.contentType).toBe('application/octet-stream');
  });

  it('enforces title/description/id limits', async () => {
    const { instance } = await workspaceWith({ 'a.txt': 'a' });
    await expect(instance.publish({ ...base, op: 'markdown', id: 'doc', version: 1, content: 'x', opts: { title: 't'.repeat(ARTIFACT_CAPS.maxTitleLength + 1) } }))
      .rejects.toMatchObject({ code: 'ArtifactTooLarge' });
    await expect(instance.publish({ ...base, op: 'markdown', id: 'doc', version: 1, content: 'x', opts: { description: 'd'.repeat(ARTIFACT_CAPS.maxDescriptionLength + 1) } }))
      .rejects.toMatchObject({ code: 'ArtifactTooLarge' });
    await expect(instance.publish({ ...base, op: 'file', id: 'bad id!', version: 1, path: 'a.txt' }))
      .rejects.toMatchObject({ code: 'DriverError' });
    await expect(instance.publish({ ...base, op: 'file', id: 'x'.repeat(65), version: 1, path: 'a.txt' }))
      .rejects.toMatchObject({ code: 'DriverError' });
    await expect(instance.publish({ ...base, op: 'file', id: 'a', version: 1, path: 'a.txt', opts: { contentType: 'text/csv; charset=utf-8' } }))
      .rejects.toMatchObject({ code: 'DriverError' });
  });

  it('rejects a source outside the workspace and a missing source with the official codes', async () => {
    const root = await tempDir();
    const workspace = path.join(root, 'workspace');
    const outside = path.join(root, 'outside.txt');
    await fs.mkdir(workspace, { recursive: true });
    await fs.writeFile(path.join(workspace, 'inside.txt'), 'a');
    await fs.writeFile(outside, 'secret');
    const { ctx } = scriptedWorld(() => ({}));
    const instance = new World(ctx, { session: { header: { id: 'session' } } }, workspace, path.join(root, 'artifacts'), new AbortController().signal);
    await expect(instance.publish({ ...base, op: 'file', id: 'out', version: 1, path: '../outside.txt' }))
      .rejects.toMatchObject({ code: 'ArtifactPathOutsideWorkspace' });
    await expect(instance.publish({ ...base, op: 'file', id: 'gone', version: 1, path: 'gone.txt' }))
      .rejects.toMatchObject({ code: 'ArtifactSourceMissing' });
  });
});
