/**
 * Test stand-in for `@deepseek-ai/dsh-home-paths`.
 *
 * Host tests pass an explicit `dataDir`, so `resolveDshHome` is only a fallback.
 * `DSH_HOME` wins when set; otherwise the returned directory stays inside the OS
 * temp tree and never touches the user's real `~/.dsh`.
 */
import os from 'node:os';
import path from 'node:path';

export function resolveDshHome(): string {
  return process.env.DSH_HOME ?? path.join(os.tmpdir(), 'dsh-workflow-test-home');
}
