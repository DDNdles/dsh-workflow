import { Context } from '@deepseek-ai/cordis';
import { TypertGatewayService } from '@deepseek-ai/dsh-api-gateway';
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowRpcService } from '../src/host/rpc.js';
import { dispatch, mapWorkflowError, type WorkflowHostService } from '../src/host/dispatch.js';
import { SessionClosedError } from '../src/host/service.js';

const contexts: Context[] = [];
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
});

const NAMED_ENDPOINTS = [
  'list', 'get', 'wait', 'approve', 'create', 'runSaved', 'stop', 'resume', 'amend', 'fill',
  'answer', 'saved', 'savedGet', 'save', 'delete', 'models', 'artifact', 'transcript',
  'reports', 'approvalPreview', 'subscribe', 'unsubscribe', 'settings', 'updateSettings',
  'configureRun', 'configureActor',
];

async function fixture(overrides: { decide?: (request: any) => any } = {}) {
  const ctx = new Context();
  contexts.push(ctx);
  ctx.plugin(TypertRegistry);
  const decide = vi.fn(overrides.decide ?? ((request: any) => request.principal.kind === 'owner'
    ? { kind: 'allow' }
    : { kind: 'deny', reason: 'not-owner' }));
  ctx.plugin({ apply(provider) {
    provider.reflect.provide('remoteAccess', { decide });
  } });
  ctx.plugin(TypertGatewayService, { websocketHeartbeatIntervalMs: 2000, streamInboxBytes: 262144, websocketCompression: 'none' });
  const handler = vi.fn(async (endpoint: string, payload: any, _signal: AbortSignal, _peer: any): Promise<any> => ({
    ok: true,
    value: { endpoint, payload },
  }));
  ctx.plugin({ apply(provider) { new WorkflowRpcService(provider, handler); } });
  await vi.waitFor(() => expect(ctx.get('typertGateway')).toBeDefined());
  const gateway = ctx.get('typertGateway')! as any;
  const signal = new AbortController().signal;
  const peer: any = { principal: { kind: 'owner' }, interactions: 'answer', signal };
  return { gateway, handler, signal, peer, decide };
}

describe('Desktop workflow Remote transport', () => {
  it('claims every named endpoint and keeps the call compatibility wrapper', async () => {
    const { gateway } = await fixture();
    expect(gateway.claimsEndpoint('dshWorkflow/call')).toBe(true);
    for (const endpoint of NAMED_ENDPOINTS) {
      expect(gateway.claimsEndpoint(`dshWorkflow/${endpoint}`), endpoint).toBe(true);
    }
  });

  it('dispatches a named endpoint with the payload and cancellation signal', async () => {
    const { gateway, handler, signal, peer } = await fixture();
    const response = await gateway.dispatchRpc('dshWorkflow/list', { args: { payload: { sessionId: 'parent' } } }, signal, peer);
    expect(response).toEqual({ ok: true, value: { endpoint: 'list', payload: { sessionId: 'parent' } } });
    expect(handler).toHaveBeenCalledWith('list', { sessionId: 'parent' }, signal, expect.objectContaining({ interactions: 'answer', principal: { kind: 'owner' } }));
  });

  it('dispatches the legacy call wrapper with its endpoint and payload', async () => {
    const { gateway, handler, signal, peer } = await fixture();
    const response = await gateway.dispatchRpc('dshWorkflow/call', { args: { endpoint: 'list', payload: { sessionId: 'parent' } } }, signal, peer);
    expect(response).toEqual({ ok: true, value: { endpoint: 'list', payload: { sessionId: 'parent' } } });
    expect(handler).toHaveBeenCalledWith('list', { sessionId: 'parent' }, signal, expect.objectContaining({ principal: { kind: 'owner' } }));
  });

  it('preserves workflow failures in the Connection response envelope', async () => {
    const { gateway, handler, signal, peer } = await fixture();
    handler.mockResolvedValue({ ok: false, error: { code: 'workflow/conflict', message: 'Workflow is already running', details: {} } });
    const response = await gateway.dispatchRpc('dshWorkflow/stop', { args: { payload: {} } }, signal, peer);
    expect(response).toMatchObject({ ok: false, error: { code: 'workflow/conflict', message: 'Workflow is already running' } });
  });

  it('rejects a non-owner before dispatching workflow operations', async () => {
    const { gateway, handler, signal, peer, decide } = await fixture();
    peer.principal = { kind: 'guest' };
    const response = await gateway.dispatchRpc('dshWorkflow/list', { args: { payload: {} } }, signal, peer);
    expect(response).toMatchObject({ ok: false, error: { code: 'remote-access/denied' } });
    expect(handler).not.toHaveBeenCalled();
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ action: 'dshWorkflow/list' }));
  });
});

function fakeService(overrides: Partial<WorkflowHostService> = {}) {
  const service = {
    parent: vi.fn((sessionId: string) => ({ id: sessionId })),
    readParent: vi.fn((sessionId: string) => ({ id: sessionId })),
    cwd: vi.fn(async () => 'C:/project'),
    create: vi.fn(async () => ({ ok: true })),
    amend: vi.fn(async () => ({ ok: true })),
    fill: vi.fn(async () => ({ ok: true })),
    save: vi.fn(async () => ({ ok: true })),
    list: vi.fn(async () => ({ runs: [], cursor: 0, approvals: [] })),
    uiSnapshot: vi.fn(async () => ({ runId: 'run-1' })),
    toolSnapshot: vi.fn(async () => ({ runId: 'run-1' })),
    resume: vi.fn(async () => ({ ok: true })),
    answer: vi.fn(async () => ({ ok: true })),
    reportItems: vi.fn(async () => ({ items: [{ kind: 'chart' }] })),
    subscribePanel: vi.fn(() => 'sub-1'),
    unsubscribePanel: vi.fn(),
    stop: vi.fn(async () => ({ stopped: true })),
    wait: vi.fn(async () => 3),
    models: vi.fn(async () => []),
    artifact: vi.fn(async () => ({})),
    approvalPreview: vi.fn(() => ({ id: 'native-approval', operation: 'create' })),
    transcript: vi.fn(async () => ({ events: [] })),
    approve: vi.fn(() => ({ decided: true })),
    saved: {
      list: vi.fn(async () => ({ workflows: [], invalid: [] })),
      get: vi.fn(async () => ({ name: 'saved' })),
      save: vi.fn(async () => ({ name: 'saved' })),
      delete: vi.fn(async () => ({ deleted: true })),
    },
    runForProject: vi.fn(),
    close: vi.fn(),
    backend: {},
    setApprovalPort: vi.fn(),
    hasPanelSubscribers: vi.fn(() => false),
    presentApprovalRequest: vi.fn(async () => 'unavailable'),
    getSettings: vi.fn(() => ({ triggerMode: 'alwaysOn', approvalMode: 'ask', defaultSubagentPermission: 'inherit', defaultSubagentModel: '' })),
    settings: vi.fn(async () => ({ triggerMode: 'alwaysOn', approvalMode: 'ask', defaultSubagentPermission: 'inherit', defaultSubagentModel: '' })),
    updateSettings: vi.fn(async (patch: any) => ({ triggerMode: 'alwaysOn', approvalMode: 'ask', defaultSubagentPermission: 'inherit', defaultSubagentModel: '', ...patch })),
    configureRun: vi.fn(async () => ({ runId: 'run-1' })),
    configureActor: vi.fn(async () => ({ runId: 'run-1' })),
    activateSession: vi.fn(),
    syncSessionToolGate: vi.fn(),
    assertToolExecutionAllowed: vi.fn(),
    ...overrides,
  } as unknown as WorkflowHostService;
  return service;
}

const ownerPeer: any = { principal: { kind: 'owner' }, interactions: 'answer' };
const allowAccess = { get: (name: string) => name === 'remoteAccess' ? { decide: () => ({ kind: 'allow' }) } : undefined };

describe('workflow RPC dispatch', () => {
  it('projects list with the ui projection and forwards report/subscribe calls', async () => {
    const service = fakeService();
    const signal = new AbortController().signal;
    await expect(dispatch(allowAccess, service, 'list', { sessionId: 'parent', limit: 0 }, signal, ownerPeer))
      .resolves.toMatchObject({ ok: true, value: { runs: [] } });
    expect(service.list).toHaveBeenCalledWith({ id: 'parent' }, { limit: 0, projection: 'ui' });

    await expect(dispatch(allowAccess, service, 'reports', { sessionId: 'parent', runId: 'run-1', artifactId: 'art-1' }, signal, ownerPeer))
      .resolves.toEqual({ ok: true, value: { items: [{ kind: 'chart' }] } });
    expect(service.reportItems).toHaveBeenCalledWith({ id: 'parent' }, 'run-1', 'art-1');

    await expect(dispatch(allowAccess, service, 'subscribe', { sessionId: 'parent', peerId: 'peer-1' }, signal, ownerPeer))
      .resolves.toEqual({ ok: true, value: { id: 'sub-1' } });
    expect(service.subscribePanel).toHaveBeenCalledWith('peer-1');

    await expect(dispatch(allowAccess, service, 'unsubscribe', { sessionId: 'parent', id: 'sub-1' }, signal, ownerPeer))
      .resolves.toEqual({ ok: true, value: { unsubscribed: true } });
    expect(service.unsubscribePanel).toHaveBeenCalledWith('sub-1');
  });

  it('resolves a chat approval preview by session and call id', async () => {
    const service = fakeService();
    const signal = new AbortController().signal;
    await expect(dispatch(allowAccess, service, 'approvalPreview', { sessionId: 'parent', callId: 'call-9' }, signal, ownerPeer))
      .resolves.toEqual({ ok: true, value: { id: 'native-approval', operation: 'create' } });
    expect(service.approvalPreview).toHaveBeenCalledWith('parent', 'call-9');
  });

  it('marks UI-origin mutations and passes the tool name', async () => {
    const service = fakeService();
    const signal = new AbortController().signal;
    await dispatch(allowAccess, service, 'create', { sessionId: 'parent', input: { script: 'return 1;' } }, signal, ownerPeer);
    expect(service.create).toHaveBeenCalledWith({ id: 'parent' }, { script: 'return 1;' }, signal, expect.objectContaining({ origin: 'ui', toolName: 'CreateWorkflow' }));

    await dispatch(allowAccess, service, 'runSaved', { sessionId: 'parent', name: 'saved', scope: 'project', args: { x: 1 } }, signal, ownerPeer);
    expect(service.create).toHaveBeenLastCalledWith(
      { id: 'parent' },
      { saved: { name: 'saved', scope: 'project', args: { x: 1 } } },
      signal,
      expect.objectContaining({ origin: 'ui' }),
    );

    await dispatch(allowAccess, service, 'amend', { sessionId: 'parent', runId: 'run-1', input: { script: 'return 2;' } }, signal, ownerPeer);
    expect(service.amend).toHaveBeenCalledWith({ id: 'parent' }, { script: 'return 2;', run_id: 'run-1' }, signal, expect.objectContaining({ origin: 'ui', toolName: 'AmendWorkflow' }));

    await dispatch(allowAccess, service, 'fill', { sessionId: 'parent', runId: 'run-1', holeId: 'hole#1', script: 'return 1;' }, signal, ownerPeer);
    expect(service.fill).toHaveBeenCalledWith(
      { id: 'parent' },
      { runId: 'run-1', holeId: 'hole#1', script: 'return 1;' },
      signal,
      expect.objectContaining({ origin: 'ui', toolName: 'FillWorkflowHole' }),
    );

    await dispatch(allowAccess, service, 'save', { sessionId: 'parent', name: 'saved', description: 'd', scope: 'project', script: 'return 1;' }, signal, ownerPeer);
    expect(service.save).toHaveBeenCalledWith(
      { id: 'parent' },
      expect.objectContaining({ name: 'saved', scope: 'project' }),
      signal,
      expect.objectContaining({ origin: 'ui', toolName: 'SaveWorkflow' }),
    );
  });

  it('passes the session id to owner-keyed service methods and forwards approval adjustments', async () => {
    const service = fakeService();
    const signal = new AbortController().signal;
    const adjustment = { max_concurrency: 3 };
    await dispatch(allowAccess, service, 'approve', { sessionId: 'parent', id: 'a-1', decision: 'allow', adjustment }, signal, ownerPeer);
    expect(service.approve).toHaveBeenCalledWith('parent', 'a-1', 'allow', undefined, adjustment);

    await dispatch(allowAccess, service, 'stop', { sessionId: 'parent', runId: 'run-1' }, signal, ownerPeer);
    expect(service.stop).toHaveBeenCalledWith('parent', 'run-1', 'user');

    await dispatch(allowAccess, service, 'artifact', { sessionId: 'parent', runId: 'run-1', id: 'art-1', version: 2 }, signal, ownerPeer);
    expect(service.artifact).toHaveBeenCalledWith('parent', 'run-1', 'art-1', 2);

    await dispatch(allowAccess, service, 'transcript', { sessionId: 'parent', runId: 'run-1', actorId: 'sess-1' }, signal, ownerPeer);
    expect(service.transcript).toHaveBeenCalledWith('parent', 'run-1', 'sess-1');
  });

  it('requires an answer-capable peer for mutations', async () => {
    const service = fakeService();
    const response = await dispatch(allowAccess, service, 'stop', { sessionId: 'parent', runId: 'run-1' }, new AbortController().signal, { principal: { kind: 'owner' }, interactions: 'none' });
    expect(response).toMatchObject({ ok: false, error: { code: 'workflow/unauthorized' } });
    expect(service.stop).not.toHaveBeenCalled();
  });

  it('denies a non-owner through remoteAccess with the inner action', async () => {
    const service = fakeService();
    const decide = vi.fn(() => ({ kind: 'deny', reason: 'not-owner' }));
    const ctx = { get: (name: string) => name === 'remoteAccess' ? { decide } : undefined };
    const response = await dispatch(ctx, service, 'stop', { sessionId: 'parent', runId: 'run-1' }, new AbortController().signal, { principal: { kind: 'guest' }, interactions: 'answer' });
    expect(response).toMatchObject({ ok: false, error: { code: 'remote-access/denied', details: { action: 'dshWorkflow/stop', reason: 'not-owner' } } });
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ principal: { kind: 'guest' }, action: 'dshWorkflow/stop' }));
    expect(service.stop).not.toHaveBeenCalled();
  });

  it('maps service failures to the four workflow error codes', async () => {
    const service = fakeService({
      uiSnapshot: vi.fn(async () => { throw new Error('Workflow run is not owned by this session'); }),
      stop: vi.fn(async () => { throw new Error('Workflow is already running'); }),
      models: vi.fn(async () => { throw new Error('provider exploded'); }),
    } as any);
    const signal = new AbortController().signal;
    await expect(dispatch(allowAccess, service, 'get', { sessionId: 'parent', runId: 'run-1' }, signal, ownerPeer))
      .resolves.toMatchObject({ ok: false, error: { code: 'workflow/unauthorized' } });
    await expect(dispatch(allowAccess, service, 'stop', { sessionId: 'parent', runId: 'run-1' }, signal, ownerPeer))
      .resolves.toMatchObject({ ok: false, error: { code: 'workflow/conflict' } });
    await expect(dispatch(allowAccess, service, 'nope', {}, signal, ownerPeer))
      .resolves.toMatchObject({ ok: false, error: { code: 'workflow/not-found' } });
    await expect(dispatch(allowAccess, service, 'models', {}, signal, ownerPeer))
      .resolves.toMatchObject({ ok: false, error: { code: 'workflow/error', message: 'provider exploded' } });
  });

  it('authorizes every named endpoint with its own dshWorkflow/<endpoint> action', async () => {
    const signal = new AbortController().signal;
    for (const endpoint of NAMED_ENDPOINTS) {
      const ownerService = fakeService();
      const owner = await dispatch(allowAccess, ownerService, endpoint, { sessionId: 'parent' }, signal, ownerPeer);
      expect(owner.ok, `${endpoint} (owner)`).toBe(true);

      const guestService = fakeService();
      const decide = vi.fn(() => ({ kind: 'deny', reason: 'not-owner' }));
      const guestCtx = { get: (name: string) => name === 'remoteAccess' ? { decide } : undefined };
      const denied = await dispatch(guestCtx, guestService, endpoint, { sessionId: 'parent' }, signal, {
        principal: { kind: 'guest' }, interactions: 'answer',
      });
      expect(denied, `${endpoint} (guest)`).toMatchObject({
        ok: false,
        error: { code: 'remote-access/denied', details: { action: `dshWorkflow/${endpoint}`, reason: 'not-owner' } },
      });
      expect(decide).toHaveBeenCalledWith(expect.objectContaining({ action: `dshWorkflow/${endpoint}` }));
    }
  });

  it('requires an answer-capable peer for every mutating endpoint', async () => {
    const signal = new AbortController().signal;
    for (const endpoint of ['approve', 'create', 'runSaved', 'stop', 'resume', 'amend', 'fill', 'answer', 'save', 'delete', 'updateSettings', 'configureRun', 'configureActor']) {
      const service = fakeService();
      const response = await dispatch(allowAccess, service, endpoint, { sessionId: 'parent' }, signal, {
        principal: { kind: 'owner' }, interactions: 'none',
      });
      expect(response, endpoint).toMatchObject({ ok: false, error: { code: 'workflow/unauthorized' } });
    }
  });

  it('dispatches settings, updateSettings, configureRun and configureActor', async () => {
    const service = fakeService();
    const signal = new AbortController().signal;

    await expect(dispatch(allowAccess, service, 'settings', {}, signal, ownerPeer))
      .resolves.toMatchObject({ ok: true, value: { triggerMode: 'alwaysOn', approvalMode: 'ask' } });

    await expect(dispatch(allowAccess, service, 'updateSettings', { triggerMode: 'onDemand', approvalMode: 'alwaysAllow' }, signal, ownerPeer))
      .resolves.toMatchObject({ ok: true, value: { triggerMode: 'onDemand', approvalMode: 'alwaysAllow' } });
    expect(service.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ triggerMode: 'onDemand', approvalMode: 'alwaysAllow' }));

    await dispatch(allowAccess, service, 'configureRun', { sessionId: 'parent', runId: 'run-1', subagentPermission: 'read-only', maxConcurrency: 4 }, signal, ownerPeer);
    expect(service.configureRun).toHaveBeenCalledWith({ id: 'parent' }, expect.objectContaining({
      runId: 'run-1', subagentPermission: 'read-only', maxConcurrency: 4,
    }));

    await dispatch(allowAccess, service, 'configureActor', { sessionId: 'parent', runId: 'run-1', actorId: 'actor@1', model: 'provider-b/model-b', subagentPermission: 'workspace-write' }, signal, ownerPeer);
    expect(service.configureActor).toHaveBeenCalledWith({ id: 'parent' }, expect.objectContaining({
      runId: 'run-1', actorId: 'actor@1', model: 'provider-b/model-b', subagentPermission: 'workspace-write',
    }));
  });

  it('reads through a closed conversation but refuses to write to it', async () => {
    const signal = new AbortController().signal;
    // Desktop restores the run tab before the owning conversation is open: `parent` throws,
    // `readParent` degrades to the owner id so the journal read face still answers.
    const service = fakeService({
      parent: vi.fn(() => { throw new SessionClosedError('parent'); }),
      readParent: vi.fn((sessionId: string) => sessionId),
    } as any);

    await expect(dispatch(allowAccess, service, 'list', { sessionId: 'parent' }, signal, ownerPeer))
      .resolves.toMatchObject({ ok: true, value: { runs: [] } });
    expect(service.readParent).toHaveBeenCalledWith('parent');
    expect(service.list).toHaveBeenCalledWith('parent', { projection: 'ui' });
    await expect(dispatch(allowAccess, service, 'get', { sessionId: 'parent', runId: 'run-1' }, signal, ownerPeer))
      .resolves.toMatchObject({ ok: true });
    expect(service.uiSnapshot).toHaveBeenCalledWith('parent', 'run-1');

    await expect(dispatch(allowAccess, service, 'resume', { sessionId: 'parent', runId: 'run-1' }, signal, ownerPeer))
      .resolves.toMatchObject({ ok: false, error: { code: 'workflow/session-closed' } });
    expect(service.resume).not.toHaveBeenCalled();

    await expect(dispatch(allowAccess, service, 'configureRun', { sessionId: 'parent', runId: 'run-1', subagentPermission: 'read-only' }, signal, ownerPeer))
      .resolves.toMatchObject({ ok: true });
    expect(service.configureRun).toHaveBeenCalledWith('parent', expect.objectContaining({ runId: 'run-1', subagentPermission: 'read-only' }));

    await expect(dispatch(allowAccess, service, 'configureActor', { sessionId: 'parent', runId: 'run-1', actorId: 'a@1', subagentPermission: 'workspace-write' }, signal, ownerPeer))
      .resolves.toMatchObject({ ok: true });
    expect(service.configureActor).toHaveBeenCalledWith('parent', expect.objectContaining({ runId: 'run-1', actorId: 'a@1', subagentPermission: 'workspace-write' }));
  });

  it('maps the closed-session error by its code and by its legacy message', () => {
    expect(mapWorkflowError(new SessionClosedError('s1'))).toMatchObject({ code: 'workflow/session-closed' });
    expect(mapWorkflowError(new Error('The owning DSH session must be open')))
      .toMatchObject({ code: 'workflow/session-closed' });
    // Still unauthorized: a plain ownership failure is not a closed conversation.
    expect(mapWorkflowError(new Error('Workflow run is not owned by this session')))
      .toMatchObject({ code: 'workflow/unauthorized' });
  });
});
