import { Remote, RemoteError, TypertRemoteService, type RemoteErrorCode } from '@deepseek-ai/dsh-typert-protocol';
import type { WorkflowRpcHandler, WorkflowRpcResult } from './dispatch.js';

declare module '@deepseek-ai/dsh-typert-protocol/types' {
  interface RemoteErrorDetailsMap {
    'workflow/not-found': Record<string, unknown>;
    'workflow/conflict': Record<string, unknown>;
    'workflow/unauthorized': Record<string, unknown>;
    'workflow/error': Record<string, unknown>;
  }
}

type Payload = Record<string, unknown>;

/**
 * Desktop/Web 的工作流 Remote 面。每个操作一个命名端点，Gateway 因此能把
 * `dshWorkflow/stop`、`dshWorkflow/save` 等动作交给 remoteAccess 按端点授权；`call` 保留为
 * 兼容薄包装，内部同样按内层 endpoint 做插件侧检查。
 */
export class WorkflowRpcService extends TypertRemoteService {
  constructor(ctx: any, private handler: WorkflowRpcHandler) {
    super(ctx, 'dshWorkflow');
  }

  private async invoke(endpoint: string, payload: Payload, signal: AbortSignal): Promise<unknown> {
    const result: WorkflowRpcResult = await this.handler(endpoint, payload, signal, this.ctx.invocation?.peer);
    if (!result.ok) throw new RemoteError(result.error.code as RemoteErrorCode, result.error.message, result.error.details);
    return result.value;
  }

  // 兼容端点：旧桌面与旧客户端仍走 { endpoint, payload }，由 dispatch 按 endpoint 再授权。
  @Remote
  async call(endpoint: string, payload: Payload, signal: AbortSignal) {
    return this.invoke(endpoint, payload, signal);
  }

  @Remote
  async list(payload: Payload, signal: AbortSignal) {
    return this.invoke('list', payload, signal);
  }

  @Remote
  async get(payload: Payload, signal: AbortSignal) {
    return this.invoke('get', payload, signal);
  }

  @Remote
  async wait(payload: Payload, signal: AbortSignal) {
    return this.invoke('wait', payload, signal);
  }

  @Remote
  async approve(payload: Payload, signal: AbortSignal) {
    return this.invoke('approve', payload, signal);
  }

  @Remote
  async create(payload: Payload, signal: AbortSignal) {
    return this.invoke('create', payload, signal);
  }

  @Remote
  async runSaved(payload: Payload, signal: AbortSignal) {
    return this.invoke('runSaved', payload, signal);
  }

  @Remote
  async stop(payload: Payload, signal: AbortSignal) {
    return this.invoke('stop', payload, signal);
  }

  @Remote
  async resume(payload: Payload, signal: AbortSignal) {
    return this.invoke('resume', payload, signal);
  }

  @Remote
  async amend(payload: Payload, signal: AbortSignal) {
    return this.invoke('amend', payload, signal);
  }

  @Remote
  async fill(payload: Payload, signal: AbortSignal) {
    return this.invoke('fill', payload, signal);
  }

  @Remote
  async answer(payload: Payload, signal: AbortSignal) {
    return this.invoke('answer', payload, signal);
  }

  @Remote
  async saved(payload: Payload, signal: AbortSignal) {
    return this.invoke('saved', payload, signal);
  }

  @Remote
  async savedGet(payload: Payload, signal: AbortSignal) {
    return this.invoke('savedGet', payload, signal);
  }

  @Remote
  async save(payload: Payload, signal: AbortSignal) {
    return this.invoke('save', payload, signal);
  }

  @Remote
  async delete(payload: Payload, signal: AbortSignal) {
    return this.invoke('delete', payload, signal);
  }

  @Remote
  async models(payload: Payload, signal: AbortSignal) {
    return this.invoke('models', payload, signal);
  }

  @Remote
  async artifact(payload: Payload, signal: AbortSignal) {
    return this.invoke('artifact', payload, signal);
  }

  @Remote
  async transcript(payload: Payload, signal: AbortSignal) {
    return this.invoke('transcript', payload, signal);
  }

  @Remote
  async reports(payload: Payload, signal: AbortSignal) {
    return this.invoke('reports', payload, signal);
  }

  @Remote
  async approvalPreview(payload: Payload, signal: AbortSignal) {
    return this.invoke('approvalPreview', payload, signal);
  }

  @Remote
  async subscribe(payload: Payload, signal: AbortSignal) {
    return this.invoke('subscribe', payload, signal);
  }

  @Remote
  async unsubscribe(payload: Payload, signal: AbortSignal) {
    return this.invoke('unsubscribe', payload, signal);
  }

  @Remote
  async settings(payload: Payload, signal: AbortSignal) {
    return this.invoke('settings', payload, signal);
  }

  @Remote
  async updateSettings(payload: Payload, signal: AbortSignal) {
    return this.invoke('updateSettings', payload, signal);
  }

  @Remote
  async configureRun(payload: Payload, signal: AbortSignal) {
    return this.invoke('configureRun', payload, signal);
  }

  @Remote
  async configureActor(payload: Payload, signal: AbortSignal) {
    return this.invoke('configureActor', payload, signal);
  }
}
