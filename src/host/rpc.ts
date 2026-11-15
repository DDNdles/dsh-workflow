import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';

declare module '@deepseek-ai/dsh-typert-protocol/types' {
  interface RemoteErrorDetailsMap { 'workflow/error': Record<string, unknown> }
}

type Result = { ok: true; value: unknown } | { ok: false; error: { code: 'workflow/error'; message: string; details: Record<string, unknown> } };
type Handler = (endpoint: string, payload: any, signal: AbortSignal, peer: any) => Promise<Result>;

export class WorkflowRpcService extends TypertRemoteService {
  constructor(ctx: any, private handler: Handler) {
    super(ctx, 'dshWorkflow');
  }

  // Desktop carries Remote calls through /api; standalone channels only reach Web hosts.
  @Remote
  async call(endpoint: string, payload: Record<string, unknown>, signal: AbortSignal) {
    const result = await this.handler(endpoint, payload, signal, this.ctx.invocation?.peer);
    if (!result.ok) throw new RemoteError(result.error.code, result.error.message, result.error.details);
    return result.value;
  }
}
