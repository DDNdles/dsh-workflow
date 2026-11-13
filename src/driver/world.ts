import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import fg from 'fast-glob';
import { ARTIFACT_CAPS, WORLD_READ_CAPS, WorkflowError, type ArtifactPublishRequest, type ArtifactVersionRecord, type WorldReadOp } from '@zcode/dynamic-workflow';
import type { ProgramExecutor } from '../runtime/managed.js';

export class DshProgramExecutor implements ProgramExecutor {
  constructor(readonly ctx: any, readonly parent: any, readonly cwd: string) {}
  async value(program: string, bindings: any[], signal: AbortSignal, timeoutMs: number | null = null) {
    const policy = this.ctx.sandboxPolicy.resolve({ session: this.parent.session });
    const spec = this.ctx.ptcRuntime.resolve({ program, bindings, cwd: this.cwd, signal, timeoutMs, sandboxPolicy: policy });
    const result = await this.ctx.ptcRuntime.run(spec);
    if (result.error) throw new Error(`Managed process ${result.error.kind}: ${result.error.message ?? JSON.stringify(result.error)}`);
    return result.value;
  }
  async run(program: string, exchange: (message: any) => Promise<any>, signal: AbortSignal) {
    await this.value(program, [{ global: 'workflow', functions: { exchange } }], signal);
  }
}

export class World {
  constructor(readonly ctx: any, readonly parent: any, readonly cwd: string, readonly artifactRoot: string, readonly signal: AbortSignal) {}
  async local(relative: string) {
    if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)) throw new Error('Expected a workspace-relative path');
    const base = await fs.realpath(this.cwd);
    const target = await fs.realpath(path.resolve(base, relative));
    const diff = path.relative(base, target);
    if (diff.startsWith(`..${path.sep}`) || diff === '..' || path.isAbsolute(diff)) throw new Error('Path leaves the workflow workspace');
    return target;
  }
  async file(relative: string, cap = 8 * 1024 * 1024) {
    const target = await this.local(relative);
    const resolved = await this.ctx.fs.resolve(target, { cwd: this.cwd, signal: this.signal });
    const bytes: Uint8Array = await this.ctx.fs.readBytes(resolved, this.signal, cap + 1);
    if (bytes.length > cap) throw new WorkflowError('WorldReadCapExceeded', `File exceeds ${cap} bytes`);
    return Buffer.from(bytes);
  }
  async command(command: string, argv: string[] = [], options: any = {}) {
    if (typeof command !== 'string' || !command) throw new WorkflowError('DriverError', 'world.run: cmd must be a non-empty string.');
    if (!Array.isArray(argv) || argv.some(a => typeof a !== 'string')) throw new WorkflowError('DriverError', 'world.run: args must be an array of strings.');
    if (typeof options !== 'object' || options === null || Array.isArray(options)) throw new WorkflowError('DriverError', 'world.run: opts must be an options object.');
    const timeout = options.timeoutMs ?? WORLD_READ_CAPS.runDefaultTimeoutMs;
    if (!Number.isInteger(timeout) || timeout < 1) throw new WorkflowError('DriverError', `world.run: opts.timeoutMs must be an integer >= 1, got ${String(timeout)}.`);
    const output = options.output === undefined ? 'full' : options.output;
    let tail: number | undefined;
    const tailCap = Math.min(WORLD_READ_CAPS.runStdoutMaxBytes, WORLD_READ_CAPS.runStderrMaxBytes);
    if (output !== 'full' && output !== 'discard') {
      if (typeof output !== 'object' || output === null || Array.isArray(output) || Object.keys(output).length !== 1 || !Object.hasOwn(output, 'tail')) {
        throw new WorkflowError('DriverError', `world.run: opts.output must be "full", "discard", or { tail: n } with n from 1 to ${tailCap}.`);
      }
      tail = output.tail;
      if (typeof tail !== 'number' || !Number.isInteger(tail) || tail < 1 || tail > tailCap) throw new WorkflowError('DriverError', `world.run: opts.output.tail must be an integer from 1 to ${tailCap}.`);
    }
    const timeoutController = new AbortController();
    const deadline = performance.now() + timeout;
    let timeoutTimer: NodeJS.Timeout;
    const armTimeout = () => {
      const remaining = deadline - performance.now();
      if (remaining <= 0) timeoutController.abort(new Error('Workflow command timed out'));
      else timeoutTimer = setTimeout(armTimeout, Math.min(remaining, 2_147_483_647));
    };
    armTimeout();
    const signal = AbortSignal.any([this.signal, timeoutController.signal]);
    let overflow = '';
    try {
      signal.throwIfAborted();
      const executable = await this.ctx.subprocess.resolveExecutable(command, undefined, signal);
      const argvResolved = [executable, ...argv];
      const policy = this.ctx.sandboxPolicy.resolve({ session: this.parent.session });
      const confined = policy.mode === 'danger-full-access'
        ? argvResolved
        : (await this.ctx.sandbox.confine(argvResolved, policy, signal)).argv;
      signal.throwIfAborted();
      const handle = this.ctx.subprocess.spawn({
        argv: confined,
        cwd: this.cwd,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        graceMs: 2_000,
        signal,
      });
      if (!handle.stdout || !handle.stderr) {
        handle.terminate();
        await handle.waitForExit().catch(() => undefined);
        throw new Error('Managed subprocess provider did not provide output pipes');
      }
      const capture = (stream: NodeJS.ReadableStream, name: 'stdout' | 'stderr') => new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const keepTail = typeof tail === 'number' ? tail : undefined;
        const cap = output === 'discard' ? 0 : keepTail ?? (name === 'stdout' ? WORLD_READ_CAPS.runStdoutMaxBytes : WORLD_READ_CAPS.runStderrMaxBytes);
        let size = 0;
        stream.on('data', (chunk: Buffer | string) => {
          if (output === 'discard' || overflow) return;
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (keepTail === undefined && size + bytes.length > cap) {
            overflow = name;
            handle.terminate();
            return;
          }
          if (keepTail === undefined) {
            chunks.push(bytes);
            size += bytes.length;
            return;
          }
          chunks.push(bytes);
          size += bytes.length;
          while (size > keepTail && chunks.length) {
            const excess = size - keepTail;
            if (chunks[0].length <= excess) size -= chunks.shift()!.length;
            else { chunks[0] = chunks[0].subarray(excess); size -= excess; }
          }
        });
        stream.on('end', () => resolve(Buffer.concat(chunks, size).toString('utf8')));
        stream.on('error', reject);
      });
      let outcome: { exitCode: number | null; signal: NodeJS.Signals | null };
      let stdout: string;
      let stderr: string;
      try {
        const [finished, out, err] = await Promise.all([handle.done, capture(handle.stdout, 'stdout'), capture(handle.stderr, 'stderr')]);
        outcome = finished;
        stdout = out;
        stderr = err;
      } catch (error) {
        handle.terminate();
        await handle.waitForExit().catch(() => undefined);
        if (timeoutController.signal.aborted) throw new WorkflowError('DriverError', `world.run '${command}' timed out after ${timeout}ms. Raise opts.timeoutMs or narrow the work.`);
        this.signal.throwIfAborted();
        if (overflow) throw new WorkflowError('WorldReadCapExceeded', `world.run '${command}': ${overflow} exceeded its output cap. Pass opts.output: { tail: n } to keep the last n bytes, or "discard" if only the exit code matters.`);
        throw error;
      }
      if (timeoutController.signal.aborted) throw new WorkflowError('DriverError', `world.run '${command}' timed out after ${timeout}ms. Raise opts.timeoutMs or narrow the work.`);
      this.signal.throwIfAborted();
      if (outcome.signal !== null || outcome.exitCode === null) throw new WorkflowError('DriverError', `world.run '${command}' did not run to completion (${outcome.signal ?? 'unknown signal'}).`);
      if (overflow) throw new WorkflowError('WorldReadCapExceeded', `world.run '${command}': ${overflow} exceeded its output cap. Pass opts.output: { tail: n } to keep the last n bytes, or "discard" if only the exit code matters.`);
      return { exitCode: outcome.exitCode, stdout, stderr };
    } catch (error) {
      if (timeoutController.signal.aborted && !(error instanceof WorkflowError)) throw new WorkflowError('DriverError', `world.run '${command}' timed out after ${timeout}ms. Raise opts.timeoutMs or narrow the work.`);
      this.signal.throwIfAborted();
      throw error;
    } finally { clearTimeout(timeoutTimer!); }
  }
  async git(args: string[]) {
    const result = await this.command('git', args);
    if (result.exitCode !== 0) throw new Error(result.stderr || 'Git command failed');
    return result.stdout;
  }
  private base(value: unknown) {
    if (value === undefined) return 'HEAD';
    if (typeof value !== 'string' || !value || value.startsWith('-') || value.includes('..') || /[\0\r\n]/.test(value)) throw new Error('Expected one git ref');
    return value;
  }
  async read(op: WorldReadOp, args: unknown[]): Promise<unknown> {
    this.signal.throwIfAborted();
    if (op === 'read') return (await this.file(String(args[0]))).toString('utf8');
    if (op === 'glob') {
      const pattern = args[0];
      if (typeof pattern !== 'string' || path.isAbsolute(pattern) || pattern.split(/[\\/]/).includes('..')) throw new Error('Invalid workspace glob');
      const matches = await fg(pattern, { cwd: this.cwd, onlyFiles: true, followSymbolicLinks: false, dot: true, ignore: ['.git/**'] });
      if (matches.length > WORLD_READ_CAPS.globMaxFiles) throw new WorkflowError('WorldReadCapExceeded', 'glob exceeds 2000 files');
      return matches.sort();
    }
    if (op === 'grep') {
      if (typeof args[0] !== 'string' || (args[1] !== undefined && typeof args[1] !== 'string')) throw new Error('Invalid grep arguments');
      const command = ['--json', '--max-count', '2001', ...(args[1] ? ['--glob', String(args[1])] : []), '--', args[0], '.'];
      const result = await this.command('rg', command);
      if (result.exitCode > 1) throw new Error(result.stderr);
      const matches: { path: string; line: number; text: string }[] = [];
      let bytes = 2;
      for (const line of result.stdout.split('\n').filter(Boolean)) {
        const record = JSON.parse(line);
        if (record.type !== 'match') continue;
        const relative = String(record.data.path.text).replace(/^\.\//, '').replaceAll('\\','/');
        await this.local(relative);
        const match = { path: relative, line: record.data.line_number, text: record.data.lines.text.replace(/\r?\n$/, '') };
        bytes += Buffer.byteLength(JSON.stringify(match)) + 1;
        if (matches.length >= WORLD_READ_CAPS.grepMaxMatches || bytes > WORLD_READ_CAPS.grepMaxSerializedBytes) throw new WorkflowError('WorldReadCapExceeded', 'grep result limit exceeded');
        matches.push(match);
      }
      return matches;
    }
    if (op === 'run') {
      if (args.length < 1 || args.length > 3) throw new WorkflowError('DriverError', `world.run takes 1 to 3 arguments (cmd, args?, opts?), got ${args.length}.`);
      if (typeof args[0] !== 'string' || !args[0]) throw new WorkflowError('DriverError', 'world.run: cmd must be a non-empty string.');
      const argv = args[1] ?? [];
      if (!Array.isArray(argv) || argv.some(value => typeof value !== 'string')) throw new WorkflowError('DriverError', 'world.run: args must be an array of strings.');
      const options = args[2] ?? {};
      if (typeof options !== 'object' || options === null || Array.isArray(options)) throw new WorkflowError('DriverError', 'world.run: opts must be an options object.');
      return this.command(args[0], argv, options);
    }
    if (op === 'git-diff') {
      const relative = args[1];
      if (relative !== undefined) await this.local(String(relative));
      const diff = await this.git(['diff', '--no-ext-diff', this.base(args[0]), '--', relative === undefined ? '.' : String(relative)]);
      if (Buffer.byteLength(diff) > WORLD_READ_CAPS.gitDiffMaxBytes) throw new WorkflowError('WorldReadCapExceeded', 'git.diff exceeds 512 KiB');
      return diff;
    }
    if (op === 'git-changed-files') {
      const tracked = await this.git(['diff', '--name-only', '-z', this.base(args[0]), '--', '.']);
      const untracked = args[0] === undefined ? await this.git(['ls-files', '--others', '--exclude-standard', '-z', '--', '.']) : '';
      return [...new Set((tracked + untracked).split('\0').filter(Boolean))].sort();
    }
    if (op === 'git-status') {
      const records = (await this.git(['status', '--porcelain=v1', '-z', '--', '.'])).split('\0');
      const value: { branch?: string; clean: boolean; staged: string[]; unstaged: string[]; untracked: string[] } = { clean: true, staged: [], unstaged: [], untracked: [] };
      for (let i = 0; i < records.length; i++) {
        const record = records[i]; if (!record) continue;
        const status = record.slice(0,2), file = record.slice(3); value.clean = false;
        if (status === '??') value.untracked.push(file);
        else { if (status[0] !== ' ') value.staged.push(file); if (status[1] !== ' ') value.unstaged.push(file); if (/[RC]/.test(status)) i++; }
      }
      const branch = await this.git(['branch', '--show-current']);
      if (branch.trim()) value.branch = branch.trim();
      return value;
    }
    if (op === 'git-log') {
      const count = args[0] ?? WORLD_READ_CAPS.gitLogDefaultCount;
      if (!Number.isSafeInteger(count) || Number(count) < 1 || Number(count) > WORLD_READ_CAPS.gitLogMaxCount) throw new WorkflowError('WorldReadCapExceeded', 'git.log count must be 1..100');
      const records = await this.git(['log', `-${count}`, '--format=%H%x00%s%x00%an%x00%aI%x00']);
      const parts = records.split('\0'); const commits = [];
      for (let i = 0; i + 3 < parts.length; i += 4) commits.push({ hash: parts[i].trim(), subject: parts[i+1], author: parts[i+2], date: parts[i+3] });
      return commits;
    }
    throw new Error(`Unsupported world operation ${op}`);
  }
  async publish(request: ArtifactPublishRequest): Promise<ArtifactVersionRecord> {
    const options = request.opts && typeof request.opts === 'object' ? request.opts as Record<string, unknown> : {};
    const bytes = request.op === 'file' ? await this.file(request.path!, 64 * 1024 * 1024) : Buffer.from(request.content ?? '', 'utf8');
    if (bytes.length > 64 * 1024 * 1024) throw new Error('Artifact exceeds 64 MiB');
    const suffix = request.op === 'markdown' ? '.md' : path.extname(request.path ?? '').slice(0,20);
    const file = `${createHash('sha256').update(`${request.runId}:${request.id}:${request.version}`).digest('hex')}${suffix}`;
    await fs.mkdir(this.artifactRoot, { recursive: true });
    const destination = path.join(this.artifactRoot, file);
    await fs.writeFile(`${destination}.tmp`, bytes);
    await fs.rename(`${destination}.tmp`, destination);
    return { id: request.id, version: request.version, kind: request.op, ...(typeof options.title === 'string' ? { title: options.title } : {}), ...(typeof options.description === 'string' ? { description: options.description } : {}), bytes: bytes.length, contentType: request.op === 'markdown' ? 'text/markdown' : this.mime(suffix), uri: `dsh-workflow-artifact:${file}`, ...(request.op === 'file' ? { sourcePath: request.path } : {}), publishedAt: Date.now() };
  }
  private mime(suffix: string) { return ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.pdf': 'application/pdf', '.json': 'application/json', '.csv': 'text/csv', '.txt': 'text/plain' } as Record<string,string>)[suffix.toLowerCase()] ?? 'application/octet-stream'; }
}
