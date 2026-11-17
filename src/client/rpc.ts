/**
 * Remote call plumbing shared by the panel, the run tab and the chat approval detail.
 * Kept out of `index.tsx` so the approval detail can call the remote without importing
 * the module that registers it (a client-side import cycle).
 */

export class RemoteCallError extends Error {
  constructor(readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'RemoteCallError';
  }
}

export function unwrapRemote<T>(result: any): T {
  if (result && typeof result === 'object' && 'ok' in result) {
    if (result.ok) return result.value as T;
    const error = result.error ?? {};
    throw new RemoteCallError(error.code ?? 'workflow/error', error.message ?? 'Workflow request failed', error.details);
  }
  return result as T;
}

function remoteNamespace(ctx: any): any {
  try {
    const remote = (typeof ctx?.get === 'function' ? ctx.get('remote') : undefined) ?? ctx?.remote;
    return remote?.dshWorkflow;
  } catch {
    return undefined;
  }
}

/**
 * Remote call: prefer the generated `ctx.remote.dshWorkflow.<endpoint>` method and
 * unwrap `RemoteResult` before throwing `RemoteCallError`; fall back to the compat
 * `dshWorkflow/call` wrapper when the generated namespace is absent.
 */
export async function rpc(
  ctx: any,
  sessionId: string,
  endpoint: string,
  payload: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<any> {
  const args = sessionId ? { sessionId, ...payload } : { ...payload };
  const namespace = remoteNamespace(ctx);
  const method = namespace?.[endpoint];
  if (typeof method === 'function') return unwrapRemote(await method.call(namespace, args, signal));
  const response = await ctx.connection.rpc.call('/api', 'dshWorkflow/call', { args: { endpoint, payload: args } }, signal);
  return unwrapRemote(response);
}
