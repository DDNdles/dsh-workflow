import { describe, expect, it, vi } from 'vitest';
import { DshDriver, NativeActorBackend } from '../src/driver/dsh.js';

function setup() {
  const createdListeners: ((event: any) => unknown)[] = [];
  const scopes: any[] = [];
  const sessionEvents: any[] = [];
  const persisted = new Set<string>();
  const parent = {
    id: 'parent-session',
    options: { provider: 'test-provider', model: 'test-model' },
    session: { header: { id: 'parent-session', delegationDepth: 0 } },
  };
  const ctx: any = {
    on: vi.fn((name: string, listener: (event: any) => unknown) => {
      if (name === 'agent/created') createdListeners.push(listener);
      return () => { const at = createdListeners.indexOf(listener); if (at >= 0) createdListeners.splice(at, 1); };
    }),
    sessionPersistence: {
      stat: async (id: string) => persisted.has(id),
      flush: async () => undefined,
    },
    sessionQuery: {
      observeSession: async () => ({ events: sessionEvents, [Symbol.dispose]() {} }),
    },
    workingDirectory: { set: async () => undefined },
    subagents: {
      resolveMaxDepth: vi.fn(() => 1),
      startActivation: vi.fn(async (spec: any) => {
        expect(spec.provider).toBe('dsh-workflow-actor');
        expect(spec.childId).toMatch(/^dwfa-/);
        expect(spec.delivery).toBe('caller');
        expect(spec.request.maxDepth).toBe(1);
        const agent = await createAgent(spec.childId);
        persisted.add(spec.childId);
        await runTurn(agent, spec.request.prompt[0].text, false);
        return { childId: spec.childId, messageId: 'initial-message', result: Promise.resolve({ stopReason: 'completed' }), dispose: async () => undefined };
      }),
      sendMessage: vi.fn(async (_sender: any, id: string, content: any[]) => {
        const agent = await createAgent(id);
        await runTurn(agent, content[0].text, true);
        return `message-${scopes.length}`;
      }),
      drainChildren: vi.fn(async () => undefined),
    },
  };
  const journal: any = {
    actorState: () => undefined,
    setActorState: vi.fn(),
    getNode: () => undefined,
    putNode: vi.fn(),
  };
  const sink: any = {
    askWaiting: vi.fn(), askExecuting: vi.fn(), askProgress: vi.fn(), askStats: vi.fn(),
    askMutating: vi.fn(), askFailed: vi.fn(), askSubmitAttempted: vi.fn(), askTurnEnded: vi.fn(),
  };
  let driver: DshDriver;
  let turn = 0;
  async function createAgent(id: string) {
    const handlers = new Map<string, ((...args: any[]) => unknown)[]>();
    const tools = new Map<string, any>();
    const scope: any = {
      tools: {
        register: (definition: any) => tools.set(definition.name, definition),
        guard: vi.fn(),
        restrict: vi.fn(),
      },
      on: (name: string, handler: (...args: any[]) => unknown) => {
        const list = handlers.get(name) ?? [];
        list.push(handler); handlers.set(name, list);
      },
      systemPrompt: { section: vi.fn(), getSectionOrder: vi.fn(() => 1) },
      toolsByName: tools,
      emit: (name: string, ...args: any[]) => { for (const handler of handlers.get(name) ?? []) handler(...args); },
      sessionEvent: (event: any) => {
        sessionEvents.push(event);
        scope.emit('session/event', { id }, event);
      },
    };
    const agent = { id, ctx: scope, session: { header: { id } }, whenIdle: async () => undefined, cancel: vi.fn() };
    scopes.push(scope);
    for (const listener of [...createdListeners]) await listener({ agent });
    return agent;
  }
  async function runTurn(agent: any, prompt: string, resumed: boolean) {
    const scope = agent.ctx;
    turn += 1;
    scope.sessionEvent({ type: 'turn/start', data: { turn } });
    const shouldSubmit = resumed && prompt !== 'untyped task' || resumed && prompt.includes('Submit the typed result');
    if (shouldSubmit) {
      const tool = scope.toolsByName.get('submit_result');
      if (tool) {
        const result = prompt === 'different schema' ? { count: 3 } : { label: 'accepted' };
        const exec = { token: Symbol('tool'), concludeTurn: vi.fn() };
        await tool.execute({ result }, exec);
        scope.emit('tools/result', exec, { isError: false });
      }
    }
    scope.sessionEvent({ type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text: `answer to ${prompt}` }] }, usage: { totalTokens: 5 } } });
    scope.sessionEvent({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } });
  }
  driver = new DshDriver(
    ctx, parent, 'run-test', journal, sink,
    { cwd: 'C:/project', read: vi.fn(), publish: vi.fn() } as any,
    new NativeActorBackend(ctx), vi.fn(), vi.fn(async () => 'answer'), {},
  );
  return { driver, ctx, parent, journal, sink, scopes, persisted, get createdListenerCount() { return createdListeners.length; } };
}

async function drainDriver(driver: DshDriver) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await driver.drained();
    await new Promise(resolve => setTimeout(resolve, 0));
    if (driver.work.size === 0) return;
  }
  throw new Error('Workflow driver did not drain its queued actor work');
}

describe('DSH workflow actor lifecycle', () => {
  it('reuses one continuable child across changing ask schemas and a typed-result nudge', async () => {
    const host = setup();
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst', system: 'Analyze carefully.' });
    const first = { siteId: 'ask-one', ordinal: 1 };
    host.sink.askTurnEnded.mockImplementation((instance: any) => {
      if (instance.siteId === 'ask-one') host.driver.respondToSubmit(instance, { kind: 'nudge' });
    });
    host.sink.askSubmitAttempted.mockImplementation((instance: any) => host.driver.respondToSubmit(instance, { kind: 'accept' }));
    host.driver.startAsk(actor, first, { instructions: 'first task', typed: true, schema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false } });
    await drainDriver(host.driver);

    const second = { siteId: 'ask-two', ordinal: 1 };
    host.driver.startAsk(actor, second, { instructions: 'different schema', typed: true, schema: { type: 'object', properties: { count: { type: 'number' } }, required: ['count'], additionalProperties: false } });
    await drainDriver(host.driver);
    const third = { siteId: 'ask-three', ordinal: 1 };
    host.driver.startAsk(actor, third, { instructions: 'untyped task', typed: false });
    await drainDriver(host.driver);

    expect(host.ctx.subagents.startActivation).toHaveBeenCalledTimes(1);
    expect(host.ctx.subagents.sendMessage).toHaveBeenCalledTimes(3);
    expect(host.scopes).toHaveLength(4);
    expect(host.scopes.map((scope: any) => scope.toolsByName.get('submit_result').parameters.properties.result)).toEqual([
      { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false },
      { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false },
      { type: 'object', properties: { count: { type: 'number' } }, required: ['count'], additionalProperties: false },
      {},
    ]);
    expect(host.sink.askSubmitAttempted).toHaveBeenCalledTimes(2);
    expect(host.sink.askTurnEnded).toHaveBeenCalledTimes(2);
    expect(host.sink.askFailed).not.toHaveBeenCalled();
    host.driver.dispose();
    expect(host.createdListenerCount).toBe(0);
  });

  it('retains actor seed material across a rejected activation retry', async () => {
    const events = [{ type: 'turn/end' }];
    const backend = new NativeActorBackend({ sessionQuery: { observeSession: async () => ({ events, [Symbol.dispose]() {} }) } });
    backend.seeds.set('child', { sourceSessionId: 'source', messageCount: 1 } as any);
    const request = { sessionId: 'child', signal: new AbortController().signal };
    await expect(backend.prepareContinuable(request)).resolves.toEqual({ seed: events });
    await expect(backend.prepareContinuable(request)).resolves.toEqual({ seed: events });
  });
});
