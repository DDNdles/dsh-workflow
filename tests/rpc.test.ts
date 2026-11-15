import { Context } from '@deepseek-ai/cordis';
import { TypertGatewayService } from '@deepseek-ai/dsh-api-gateway';
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowRpcService } from '../src/host/rpc.js';

const contexts: Context[] = [];
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
});

async function fixture() {
  const ctx = new Context();
  contexts.push(ctx);
  ctx.plugin(TypertRegistry);
  ctx.plugin({ apply(provider) {
    provider.reflect.provide('remoteAccess', { decide: () => ({ kind: 'deny', reason: 'not-owner' }) });
  } });
  ctx.plugin(TypertGatewayService, { websocketHeartbeatIntervalMs: 2000, streamInboxBytes: 262144, websocketCompression: 'none' });
  const handler = vi.fn(async (_endpoint, _payload, _signal, _peer): Promise<any> => ({ ok: true, value: { runs: [], cursor: 0 } }));
  ctx.plugin({ apply(provider) { new WorkflowRpcService(provider, handler); } });
  await vi.waitFor(() => expect(ctx.get('typertGateway')).toBeDefined());
  const gateway = ctx.get('typertGateway')!;
  const signal = new AbortController().signal;
  const peer: any = { principal: { kind: 'owner' }, interactions: 'answer', signal };
  return { gateway, handler, signal, peer };
}

describe('Desktop workflow Remote transport', () => {
  it('dispatches /api/dshWorkflow/call with the original Peer and cancellation signal', async () => {
    const { gateway, handler, signal, peer } = await fixture();
    expect(gateway.claimsEndpoint('dshWorkflow/call')).toBe(true);
    const response = await gateway.dispatchRpc('dshWorkflow/call', { args: { endpoint: 'list', payload: { sessionId: 'parent' } } }, signal, peer);
    expect(response).toEqual({ ok: true, value: { runs: [], cursor: 0 } });
    expect(handler).toHaveBeenCalledWith('list', { sessionId: 'parent' }, signal, expect.objectContaining({ interactions: 'answer', principal: { kind: 'owner' } }));
  });

  it('preserves workflow failures in the Connection response envelope', async () => {
    const { gateway, handler, signal, peer } = await fixture();
    handler.mockResolvedValue({ ok: false, error: { code: 'workflow/error', message: 'Peer cannot change workflows', details: {} } });
    const response = await gateway.dispatchRpc('dshWorkflow/call', { args: { endpoint: 'stop', payload: {} } }, signal, peer);
    expect(response).toMatchObject({ ok: false, error: { code: 'workflow/error', message: 'Peer cannot change workflows' } });
  });

  it('rejects a non-owner before dispatching workflow operations', async () => {
    const { gateway, handler, signal, peer } = await fixture();
    peer.principal = { kind: 'guest' };
    const response = await gateway.dispatchRpc('dshWorkflow/call', { args: { endpoint: 'list', payload: {} } }, signal, peer);
    expect(response).toMatchObject({ ok: false, error: { code: 'remote-access/denied' } });
    expect(handler).not.toHaveBeenCalled();
  });
});
