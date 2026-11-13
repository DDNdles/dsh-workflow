import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { WORLD_READ_CAPS, WorkflowError } from '@zcode/dynamic-workflow';
import { World } from '../src/driver/world.js';

function worldWith(stdout: string, stderr = '', exitCode = 0) {
  const handle = {
    stdout: Readable.from([stdout]),
    stderr: Readable.from([stderr]),
    done: Promise.resolve({ exitCode, signal: null }),
    terminate: vi.fn(),
    waitForExit: vi.fn(async () => true),
  };
  const ctx: any = {
    subprocess: {
      resolveExecutable: vi.fn(async () => 'C:/tools/command.exe'),
      spawn: vi.fn(() => handle),
    },
    sandboxPolicy: { resolve: vi.fn(() => ({ mode: 'workspace-write', workspaceRoot: 'C:/workspace' })) },
    sandbox: { confine: vi.fn(async (argv: string[]) => ({ argv: ['C:/sandbox', ...argv] })) },
  };
  const parent: any = { session: { header: { id: 'session' } } };
  const instance = new World(ctx, parent, 'C:/workspace', 'C:/artifacts', new AbortController().signal);
  return { instance, ctx, handle };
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
