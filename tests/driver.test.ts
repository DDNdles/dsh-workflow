import { describe, expect, it, vi } from 'vitest';
import { InMemoryJournalStore } from '@zcode/dynamic-workflow';
import { compile } from '../src/core/compile.js';
import { startManagedRun } from '../src/runtime/managed.js';
import { AutoDriver } from '../vendor/zcode/dynamic-workflow-runtime/tests/auto-driver.js';
import {
  DshDriver,
  NativeActorBackend,
  WORKFLOW_STALL_NOTIFY_AFTER_MS,
  activationBackoffMs,
  transientBackoffMs,
} from '../src/driver/dsh.js';

/** 当前组合里真实存在的全局工具（dsh 的 restrict 只接受这些名字）。 */
const DEFAULT_RESTRICTABLE = [
  'read', 'read_image', 'glob', 'grep', 'bash', 'write', 'edit', 'patch', 'web_search', 'web_fetch', 'skill', 'todo',
  'CreateWorkflow', 'AmendWorkflow', 'FillWorkflowHole', 'SaveWorkflow', 'EvalWorkflowSnippet', 'ResumeWorkflowRun',
  'ResolveWorkflowQuestion', 'GetWorkflowRun', 'ListWorkflowRuns', 'ListSavedWorkflows',
  'EnterPlanMode', 'ExitPlanMode', 'ReadTopicResource', 'ask_user_question', 'subagent', 'subagent_fork', 'workflow',
];

interface TurnScript {
  /** 依次发出的工具调用（只发 pre-execute + result，不真正执行 handler）。 */
  tools?: (string | { name: string; sideEffectScope?: string; readOnly?: boolean })[];
  /** 直接调用 submit_result（与测试里调用 handler 一样，不经 pre-execute 管线）。 */
  submit?: unknown;
  /** turn/end 的错误形状（dsh `LlmError.failure` 的投影）。 */
  error?: { code?: string; message?: string; status?: number; providerRetryAfterMs?: number };
  text?: string;
  /** 在本轮结束时用给定工具名调用一次 guard，并记录裁决。 */
  checkGuard?: string;
  /** 改用本轮的 open turn；默认新开一轮。 */
  reuseTurn?: boolean;
}

interface MockActivation {
  childId: string;
  messageId: string;
  result: Promise<{ stopReason: string }>;
  dispose?: ReturnType<typeof vi.fn>;
}

function setup(options: {
  restrictable?: string[];
  stallAfterMs?: number;
  holdDispose?: boolean;
  preinstalled?: string[];
  releaseFace?: 'activation' | 'service';
  /** 同时可用的 activation 席位（模拟 dsh 的 maxActiveSubagents）；超出的 startActivation 被拒。 */
  activationCapacity?: number;
  /** 每次 activation 在跑 turn 前先占住席位若干毫秒，保证并发起步的 actor 会真的撞上容量。 */
  activationDelayMs?: number;
  /** 模拟真实 dsh 插件作用域：读未 inject 的 `workflowStallAfterMs` 会抛错。 */
  throwingStallAccess?: boolean;
  /** 模拟真实 dsh：对未知会话 id 调 `sessionPersistence.stat` 会抛 `.id` 读取错误。 */
  statThrows?: boolean;
} = {}) {
  const createdListeners: ((event: any) => unknown)[] = [];
  const agents = new Map<string, any>();
  const scopes: any[] = [];
  const persisted = new Set<string>();
  const scripts: TurnScript[] = [];
  const activations: { activation: MockActivation; dispose: ReturnType<typeof vi.fn>; release: () => void }[] = [];
  const guardVerdicts: (string | undefined)[] = [];
  const sessionEvents = new Map<string, any[]>();
  const restrictable = new Set(options.restrictable ?? DEFAULT_RESTRICTABLE);
  let turn = 0;
  let autoRun = true;
  let failActivations = 0;
  let messages = 0;
  let disposeReleased = false;
  let activationsInFlight = 0;
  const releaseWaiters: (() => void)[] = [];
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
    logger: { warn: vi.fn(), info: vi.fn() },
    sessionPersistence: {
      stat: vi.fn(async (id: string) => {
        if (options.statThrows) throw new TypeError("Cannot read properties of undefined (reading 'id')");
        return persisted.has(id);
      }),
      flush: async () => undefined,
    },
    sessionQuery: {
      observeSession: async (id: string) => ({ events: [...(sessionEvents.get(id) ?? [])], [Symbol.dispose]() {} }),
    },
    workingDirectory: { set: async () => undefined },
    subagents: {
      resolveMaxDepth: vi.fn(() => 1),
      startActivation: vi.fn(async (spec: any) => {
        expect(spec.provider).toBe('dsh-workflow-actor');
        expect(spec.childId).toMatch(/^dwfa-/);
        expect(spec.delivery).toBe('caller');
        expect(spec.request.maxDepth).toBe(1);
        if (failActivations > 0) {
          failActivations -= 1;
          throw Object.assign(new Error('subagent limit reached'), { code: 'ACTIVATION_LIMIT_REACHED' });
        }
        if (options.activationCapacity !== undefined && activationsInFlight >= options.activationCapacity) {
          throw Object.assign(new Error('subagent capacity reached'), { code: 'ACTIVATION_LIMIT_REACHED' });
        }
        activationsInFlight += 1;
        try {
          if (options.activationDelayMs !== undefined) await new Promise(resolve => setTimeout(resolve, options.activationDelayMs));
          const agent = await createAgent(spec.childId);
          persisted.add(spec.childId);
          const script = autoRun ? scripts.shift() : undefined;
          if (script) await runTurn(agent, script);
          const stopReason = script?.error ? 'error' : 'completed';
          const dispose = vi.fn(async () => { if (options.holdDispose && !disposeReleased) await new Promise<void>(resolve => { releaseWaiters.push(resolve); }); });
          // 真实 dsh 的 activation 句柄没有 dispose：释放走 ctx.subagents.dispose(activation)。
          const activation: MockActivation = {
            childId: spec.childId, messageId: 'initial-message', result: Promise.resolve({ stopReason }),
            ...(options.releaseFace === 'service' ? {} : { dispose }),
          } as MockActivation;
          const entry = { activation, dispose, release: () => { disposeReleased = true; for (const resolve of releaseWaiters.splice(0)) resolve(); } };
          activations.push(entry);
          return activation;
        } finally {
          activationsInFlight -= 1;
        }
      }),
      sendMessage: vi.fn(async (_sender: any, id: string, content: any[]) => {
        const agent = agents.get(id) ?? await createAgent(id);
        persisted.add(id);
        const script = autoRun ? scripts.shift() : undefined;
        if (script) await runTurn(agent, script);
        messages += 1;
        return `message-${messages}`;
      }),
      dispose: vi.fn(async () => undefined),
      drainChildren: vi.fn(async () => undefined),
    },
  };
  const journal: any = {
    actorState: vi.fn(() => undefined),
    setActorState: vi.fn(),
    getActor: vi.fn(() => undefined),
    putActor: vi.fn(),
    getNode: vi.fn((run: string, site: string, ordinal: number) => ({ runId: run, siteId: site, ordinal, kind: 'ask', inputHash: 'hash', status: 'running' })),
    putNode: vi.fn(),
  };
  if (options.throwingStallAccess === true) {
    Object.defineProperty(ctx, 'workflowStallAfterMs', {
      get() { throw new Error('cannot get property "workflowStallAfterMs" without inject'); },
      configurable: true,
    });
  } else {
    ctx.workflowStallAfterMs = options.stallAfterMs;
  }
  const sink: any = {
    askWaiting: vi.fn(), askExecuting: vi.fn(), askProgress: vi.fn(), askStats: vi.fn(),
    askMutating: vi.fn(), askFailed: vi.fn(), askSubmitAttempted: vi.fn(), askTurnEnded: vi.fn(),
    stopRun: vi.fn(), runStalled: vi.fn(),
  };
  const onEvent = vi.fn();
  let onQuestionImpl: (state: any, question: string, signal: AbortSignal, context?: string) => Promise<string> = async () => 'main-agent answer';
  const driver = new DshDriver(
    ctx, parent, 'run-test', journal, sink,
    { cwd: 'C:/project', read: vi.fn(), publish: vi.fn() } as any,
    new NativeActorBackend(ctx), onEvent, (state, question, signal, context) => onQuestionImpl(state, question, signal, context), { provider: 'test-provider', model: 'test-model' },
  );

  function createScope(id: string) {
    const handlers = new Map<string, ((...args: any[]) => unknown)[]>();
    const tools = new Map<string, any>();
    const guards: ((exec: any) => unknown)[] = [];
    const restrictions: any[] = [];
    const scope: any = {
      tools: {
        // 与 dsh-tools 一致：同名 registration 抛错（除非旧 registration 先被 dispose）。
        register: (definition: any) => {
          if (tools.has(definition.name)) throw new Error(`tool "${definition.name}" is already registered in this scope`);
          tools.set(definition.name, definition);
          let active = true;
          return () => { if (active) { active = false; tools.delete(definition.name); } };
        },
        guard: (guard: (exec: any) => unknown) => { guards.push(guard); return () => undefined; },
        // 与 dsh-tools 一致：未知名抛错；调用方必须先用 view().restrictableNames 过滤。
        restrict: (filter: any) => {
          for (const name of [...(filter.deny ?? []), ...(filter.allow ?? [])]) {
            if (!restrictable.has(name)) throw new Error(`tools.restrict() names unknown global tool "${name}"`);
          }
          restrictions.push(filter);
          return () => undefined;
        },
        view: () => ({ restrictableNames: new Set(restrictable) }),
        get: (name: string) => tools.get(name),
      },
      on: (name: string, handler: (...args: any[]) => unknown) => {
        const list = handlers.get(name) ?? [];
        list.push(handler); handlers.set(name, list);
        return () => { const at = list.indexOf(handler); if (at >= 0) list.splice(at, 1); };
      },
      systemPrompt: { section: vi.fn(), getSectionOrder: vi.fn(() => 1) },
      toolsByName: tools,
      guards,
      restrictions,
      turnOpen: false,
      openTurn: 0,
      emit: (name: string, ...args: any[]) => { for (const handler of [...(handlers.get(name) ?? [])]) handler(...args); },
      sessionEvent: (event: any) => {
        const log = sessionEvents.get(id) ?? [];
        log.push(event); sessionEvents.set(id, log);
        scope.emit('session/event', { id }, event);
      },
    };
    scopes.push(scope);
    for (const name of options.preinstalled ?? []) tools.set(name, { name, parameters: {}, output: { schema: {}, render: () => [] }, execute: async () => undefined });
    return scope;
  }

  async function createAgent(id: string) {
    const existing = agents.get(id);
    if (existing) return existing;
    const scope = createScope(id);
    const agent: any = {
      id, ctx: scope, session: { header: { id } }, whenIdle: async () => undefined,
      cancel: vi.fn(() => {
        const activeTurn = scope.turnOpen ? scope.openTurn : undefined;
        scope.turnOpen = false;
        scope.sessionEvent({ type: 'turn/end', data: { turn: activeTurn, reason: { kind: 'aborted' } } });
      }),
    };
    agents.set(id, agent);
    for (const listener of [...createdListeners]) await listener({ agent });
    return agent;
  }

  function openTurn(agent: any) {
    const scope = agent.ctx;
    turn += 1;
    scope.turnOpen = true;
    scope.openTurn = turn;
    scope.sessionEvent({ type: 'turn/start', data: { turn } });
    scope.sessionEvent({ type: 'step/start', data: { turn, step: 1 } });
    return turn;
  }

  async function finishTurn(agent: any, script: TurnScript) {
    const scope = agent.ctx;
    const activeTurn = scope.openTurn;
    for (const entry of script.tools ?? []) {
      const spec = typeof entry === 'string' ? { name: entry } : entry;
      const exec: any = { name: spec.name, token: Symbol(spec.name) };
      if (spec.sideEffectScope !== undefined) exec.sideEffectScope = spec.sideEffectScope;
      if (spec.readOnly !== undefined) exec.readOnly = spec.readOnly;
      scope.emit('tools/pre-execute', exec, () => undefined);
      scope.emit('tools/result', exec, { isError: false });
    }
    if (script.checkGuard !== undefined) {
      const exec = { name: script.checkGuard };
      const verdict = scope.guards.map((guard: any) => guard(exec)).find((value: any) => value !== undefined);
      guardVerdicts.push(verdict);
    }
    if (script.submit !== undefined) {
      const tool = scope.toolsByName.get('submit_result');
      if (!tool) throw new Error('submit_result was not installed');
      const exec = { token: Symbol('submit'), concludeTurn: vi.fn() };
      const outcome = tool.execute({ result: script.submit }, exec);
      if (outcome instanceof Promise) await outcome;
      scope.emit('tools/result', exec, { isError: false });
    }
    scope.sessionEvent({
      type: 'assistant/message',
      data: { turn: activeTurn, message: { content: [{ type: 'text', text: script.text ?? `answer ${activeTurn}` }] }, usage: { totalTokens: 5 } },
    });
    scope.turnOpen = false;
    if (script.error) scope.sessionEvent({ type: 'turn/end', data: { turn: activeTurn, reason: { kind: 'error', error: script.error } } });
    else scope.sessionEvent({ type: 'turn/end', data: { turn: activeTurn, reason: { kind: 'completed' } } });
  }

  async function runTurn(agent: any, script: TurnScript) {
    if (!script.reuseTurn) openTurn(agent);
    await finishTurn(agent, script);
  }

  async function ensureAgent(id: string) {
    const agent = await createAgent(id);
    await new Promise(resolve => setTimeout(resolve, 0));
    return agent;
  }

  return {
    driver, ctx, parent, journal, sink, scopes, agents, persisted, scripts, activations, guardVerdicts, onEvent,
    get createdListenerCount() { return createdListeners.length; },
    set autoRun(value: boolean) { autoRun = value; },
    set failActivations(value: number) { failActivations = value; },
    set onQuestion(value: (state: any, question: string, signal: AbortSignal, context?: string) => Promise<string>) { onQuestionImpl = value; },
    push(script: TurnScript) { scripts.push(script); },
    ensureAgent,
    openTurn,
    finishTurn,
    runTurn,
    agent(id: string) { const agent = agents.get(id); if (!agent) throw new Error(`unknown agent ${id}`); return agent; },
    releaseActivations() { disposeReleased = true; for (const resolve of releaseWaiters.splice(0)) resolve(); },
  };
}

async function drain(driver: DshDriver) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await driver.drained();
    await new Promise(resolve => setTimeout(resolve, 0));
    if (driver.work.size === 0) return;
  }
  throw new Error('Workflow driver did not drain its queued actor work');
}

describe('DSH workflow actor identity', () => {
  it('writes sessionId and resolvedModel back to the journal actor record', async () => {
    const host = setup();
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    expect(host.journal.putActor).toHaveBeenLastCalledWith(expect.objectContaining({
      runId: 'run-test', siteId: 'actor', ordinal: 1, sessionId: actor.id, resolvedModel: 'test-provider/test-model',
    }));
    expect(host.journal.setActorState).toHaveBeenLastCalledWith('run-test', 'actor@1', expect.objectContaining({
      id: actor.id, resolvedModel: 'test-provider/test-model',
    }));

    const seeded = await host.driver.createActorSession(
      { siteId: 'actor', ordinal: 2 },
      { name: 'seeded' },
      { sourceSessionId: 'source-session', messageCount: 3, resolvedModel: 'seed-provider/seed-model' },
    );
    expect(host.journal.putActor).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionId: seeded.id, resolvedModel: 'seed-provider/seed-model',
    }));
    expect(host.journal.setActorState).toHaveBeenLastCalledWith('run-test', 'actor@2', expect.objectContaining({
      transcriptSourceSessionId: 'source-session',
    }));
    expect(host.driver.actors.get(seeded.id)?.transcriptSourceSessionId).toBe('source-session');
    expect(host.driver.actors.get(seeded.id)?.resolvedModel).toBe('seed-provider/seed-model');
    expect(host.driver.backend.seeds.get(seeded.id)).toMatchObject({ sourceSessionId: 'source-session', messageCount: 3 });
  });

  it('keeps the actor seed material available for an activation retry', async () => {
    const events = [{ type: 'turn/end' }];
    const backend = new NativeActorBackend({ sessionQuery: { observeSession: async () => ({ events, [Symbol.dispose]() {} }) } });
    backend.seeds.set('child', { sourceSessionId: 'source', messageCount: 1 } as any);
    const request = { sessionId: 'child', signal: new AbortController().signal };
    await expect(backend.prepareContinuable(request)).resolves.toEqual({ seed: events });
    await expect(backend.prepareContinuable(request)).resolves.toEqual({ seed: events });
  });
});

describe('DSH workflow actor lifecycle', () => {
  it('writes the transcript boundary after the engine settles the ask', async () => {
    const host = setup();
    // The real engine's settle path rebuilds the node record without messageBoundary
    // (putNode replaces the whole row). Simulate that wipe in the sink so a boundary
    // written before settlement is observable as lost.
    host.sink.askTurnEnded.mockImplementation(() => {
      const node = host.journal.getNode(host.driver.runId, 'ask-one', 1);
      if (node) host.journal.putNode({ ...node, messageBoundary: undefined });
    });
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.push({ text: 'done' });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'work', typed: false });
    await drain(host.driver);
    const boundaryIndex = host.journal.putNode.mock.calls.findIndex((call: any[]) => typeof call[0]?.messageBoundary === 'number');
    expect(boundaryIndex).toBeGreaterThanOrEqual(0);
    const boundaryOrder = host.journal.putNode.mock.invocationCallOrder[boundaryIndex];
    const settleOrder = host.sink.askTurnEnded.mock.invocationCallOrder[0];
    // Written after the settle call, so the engine's record rebuild cannot drop it.
    expect(boundaryOrder).toBeGreaterThan(settleOrder);
  });

  it('sends the flattened rc.3 activation fields alongside the rc.1 request', async () => {
    const host = setup();
    const original = host.ctx.subagents.startActivation.getMockImplementation();
    host.ctx.subagents.startActivation.mockImplementation(async (spec: any) => {
      // rc.3 reads spec.parent/spec.cwd/spec.agentOptions/spec.maxDepth directly;
      // rc.1 reads the same values under spec.request.
      expect(spec.parent).toBe(host.parent);
      expect(typeof spec.cwd).toBe('string');
      expect(spec.prompt).toEqual([{ type: 'text', text: 'work' }]);
      expect(spec.agentOptions).toBeDefined();
      expect(spec.maxDepth).toBe(1);
      expect(spec.request.parent).toBe(host.parent);
      return await original!(spec);
    });
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.push({ text: 'done' });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'work', typed: false });
    await drain(host.driver);
    expect(host.sink.askFailed).not.toHaveBeenCalled();
  });

  it('falls back to a fresh activation when the host stat rejects an unknown actor id', async () => {
    const host = setup({ statThrows: true });
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.push({ text: 'done' });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'work', typed: false });
    await drain(host.driver);
    // 新 actor 的确定性 id 在宿主里还没有会话：真实 dsh 的 stat 会对它抛
    // `Cannot read properties of undefined (reading 'id')`。driver 必须把它当成「没有旧会话」，
    // 而不是让整个 ask 以 DriverError 失败。
    expect(host.ctx.sessionPersistence.stat).toHaveBeenCalledOnce();
    expect(host.ctx.subagents.startActivation).toHaveBeenCalledOnce();
    expect(host.sink.askFailed).not.toHaveBeenCalled();
  });

  it('keeps one persistent agent across two sendMessage asks with different submit schemas', async () => {
    const host = setup();
    host.autoRun = true;
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    await host.ensureAgent(actor.id);
    host.persisted.add(actor.id);
    host.sink.askSubmitAttempted.mockImplementation((instance: any) => host.driver.respondToSubmit(instance, { kind: 'accept' }));

    const labelSchema = { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false };
    const countSchema = { type: 'object', properties: { count: { type: 'number' } }, required: ['count'], additionalProperties: false };
    host.push({ submit: { label: 'one' } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'first task', typed: true, schema: labelSchema });
    await drain(host.driver);

    const scope = host.agents.get(actor.id)!.ctx;
    expect(scope.toolsByName.get('submit_result').parameters.properties.result).toEqual(labelSchema);

    host.push({ submit: { count: 2 } });
    host.driver.startAsk(actor, { siteId: 'ask-two', ordinal: 1 }, { instructions: 'second task', typed: true, schema: countSchema });
    await drain(host.driver);

    expect(host.ctx.subagents.startActivation).not.toHaveBeenCalled();
    expect(host.ctx.subagents.sendMessage).toHaveBeenCalledTimes(2);
    expect(host.agents.size).toBe(1);
    expect(host.scopes).toHaveLength(1);
    // 第二次 ask 之前旧 registration 已 dispose，新 schema 真的注册进去了（mock 对同名抛错）。
    expect(scope.toolsByName.get('submit_result').parameters.properties.result).toEqual(countSchema);
    expect(host.sink.askSubmitAttempted).toHaveBeenCalledTimes(2);
    expect(host.sink.askFailed).not.toHaveBeenCalled();
    host.driver.dispose();
    await host.driver.drained();
    expect(host.createdListenerCount).toBe(0);
  });

  it('falls back to the generic submit schema when re-registration fails', async () => {
    const host = setup();
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.persisted.add(actor.id);
    const agent = await host.ensureAgent(actor.id);
    const scope = agent.ctx;
    host.sink.askSubmitAttempted.mockImplementation((instance: any) => host.driver.respondToSubmit(instance, { kind: 'accept' }));
    // 第一次 typed schema 注册成功，第二次（schema 不同的 ask）注册抛错，driver 必须退回 generic。
    const originalRegister = scope.tools.register;
    let calls = 0;
    scope.tools.register = (definition: any) => {
      calls += 1;
      if (calls === 2) throw new Error('simulated projection failure');
      return originalRegister(definition);
    };
    const labelSchema = { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false };
    const countSchema = { type: 'object', properties: { count: { type: 'number' } }, required: ['count'], additionalProperties: false };
    host.push({ submit: { label: 'one' } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'typed', typed: true, schema: labelSchema });
    await drain(host.driver);
    expect(scope.toolsByName.get('submit_result').parameters.properties.result).toEqual(labelSchema);

    host.push({ submit: { count: 2 } });
    host.driver.startAsk(actor, { siteId: 'ask-two', ordinal: 1 }, { instructions: 'typed again', typed: true, schema: countSchema });
    await drain(host.driver);

    expect(scope.toolsByName.get('submit_result').parameters.properties.result).toEqual({});
    expect(host.sink.askFailed).not.toHaveBeenCalled();
    expect(host.sink.askSubmitAttempted).toHaveBeenLastCalledWith(expect.anything(), { count: 2 });
  });

  it('allows three escalations per ask and answers the fourth with the upstream guidance', async () => {
    const host = setup();
    host.autoRun = false;
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.persisted.add(actor.id);
    const agent = await host.ensureAgent(actor.id);
    const pending: ((value: string) => void)[] = [];
    const asked: string[] = [];
    host.onQuestion = (_state, question) => { asked.push(question); return new Promise<string>(resolve => pending.push(resolve)); };
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'escalate', typed: false });
    await new Promise(resolve => setTimeout(resolve, 0));
    host.openTurn(agent);
    const scope = agent.ctx;
    const escalate = scope.toolsByName.get('escalate');
    const calls = [1, 2, 3].map(index => escalate.execute({ question: `question ${index}` }) as Promise<string>);
    const fourth = await escalate.execute({ question: 'fourth' });
    expect(asked).toEqual(['question 1', 'question 2', 'question 3']);
    // 上游文案逐字为 "at most 3 escalations per task"（workflow-driver-helpers.ts:87）。
    expect(fourth).toContain('at most 3 escalations per task');
    pending.forEach((resolve, index) => resolve(`answer ${index + 1}`));
    await expect(Promise.all(calls)).resolves.toEqual(['answer 1', 'answer 2', 'answer 3']);
    await host.finishTurn(agent, { text: 'done' });
    await drain(host.driver);
    expect(host.onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'ask-finished' }));
    expect(host.sink.askFailed).not.toHaveBeenCalled();
  });

  it('forwards optional escalate context to onQuestion', async () => {
    const host = setup();
    host.autoRun = false;
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.persisted.add(actor.id);
    const agent = await host.ensureAgent(actor.id);
    const seen: Array<{ question: string; context?: string }> = [];
    host.onQuestion = async (_state, question, _signal, context) => {
      seen.push({ question, ...(context === undefined ? {} : { context }) });
      return 'answer';
    };
    host.driver.startAsk(actor, { siteId: 'ask-ctx', ordinal: 1 }, { instructions: 'escalate', typed: false });
    await new Promise(resolve => setTimeout(resolve, 0));
    host.openTurn(agent);
    const escalate = agent.ctx.toolsByName.get('escalate');
    expect(escalate.parameters.properties).toHaveProperty('context');
    await expect(escalate.execute({ question: 'Which branch?', context: 'Tried branch A and hit 404.' })).resolves.toBe('answer');
    expect(seen).toEqual([{ question: 'Which branch?', context: 'Tried branch A and hit 404.' }]);
    await host.finishTurn(agent, { text: 'done' });
    await drain(host.driver);
  });

  it('counts read+bash as two world tool calls and keeps counts across a nudge', async () => {
    const host = setup();
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.persisted.add(actor.id);
    await host.ensureAgent(actor.id);
    let nudges = 0;
    host.sink.askTurnEnded.mockImplementation((instance: any) => {
      if (nudges === 0) { nudges += 1; host.driver.respondToSubmit(instance, { kind: 'nudge' }); }
    });
    host.sink.askSubmitAttempted.mockImplementation((instance: any) => host.driver.respondToSubmit(instance, { kind: 'accept' }));
    host.push({ tools: ['read', 'bash'] });
    host.push({ submit: { label: 'ok' }, text: 'submitted' });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, {
      instructions: 'work', typed: true, schema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false },
    });
    await drain(host.driver);
    const stats = host.sink.askStats.mock.calls.at(-1)![1];
    expect(stats).toEqual({ tokens: 10, toolCalls: 2, turns: 2, worldToolCalls: 2 });
    expect(host.sink.askFailed).not.toHaveBeenCalled();
  });

  it('keeps the WebSearch budget spent across a nudge instead of resetting it', async () => {
    const host = setup();
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst', budget: { webSearch: 1 } } as any);
    host.persisted.add(actor.id);
    await host.ensureAgent(actor.id);
    let nudges = 0;
    host.sink.askTurnEnded.mockImplementation((instance: any) => {
      if (nudges === 0) { nudges += 1; host.driver.respondToSubmit(instance, { kind: 'nudge' }); }
    });
    host.sink.askSubmitAttempted.mockImplementation((instance: any) => host.driver.respondToSubmit(instance, { kind: 'accept' }));
    host.push({ tools: ['web_search'] });
    host.push({ checkGuard: 'web_search', submit: { label: 'ok' } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, {
      instructions: 'search', typed: true, schema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false },
    });
    await drain(host.driver);
    expect(host.guardVerdicts.at(-1)).toContain('WebSearch budget');
    const stats = host.sink.askStats.mock.calls.at(-1)![1];
    expect(stats.tokens).toBe(10);
    expect(stats.toolCalls).toBe(1);
    expect(stats.worldToolCalls).toBe(1);
  });

  it('counts a write-only ask as one world tool call', async () => {
    const host = setup();
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.persisted.add(actor.id);
    await host.ensureAgent(actor.id);
    host.sink.askSubmitAttempted.mockImplementation((instance: any) => host.driver.respondToSubmit(instance, { kind: 'accept' }));
    host.push({ tools: ['write'], submit: { label: 'ok' } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, {
      instructions: 'write', typed: true, schema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false },
    });
    await drain(host.driver);
    expect(host.sink.askStats).toHaveBeenLastCalledWith(expect.anything(), { tokens: 5, toolCalls: 1, turns: 1, worldToolCalls: 1 });
  });

  it('classifies world tool calls by executor capability when it is present', async () => {
    const host = setup();
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.persisted.add(actor.id);
    await host.ensureAgent(actor.id);
    host.sink.askSubmitAttempted.mockImplementation((instance: any) => host.driver.respondToSubmit(instance, { kind: 'accept' }));
    host.push({
      tools: [{ name: 'custom_writer', sideEffectScope: 'workspace' }, { name: 'submit_result', sideEffectScope: 'session' }],
      submit: { label: 'ok' },
    });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, {
      instructions: 'capabilities', typed: true, schema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false },
    });
    await drain(host.driver);
    expect(host.sink.askStats).toHaveBeenLastCalledWith(expect.anything(), { tokens: 5, toolCalls: 2, turns: 1, worldToolCalls: 1 });
  });

  it('fails the ask when actor tool installation cannot complete', async () => {
    const host = setup({ preinstalled: ['escalate'] });
    host.autoRun = false;
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'work', typed: false });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host.sink.askFailed).toHaveBeenCalledTimes(1);
    expect(host.sink.askFailed.mock.calls[0][1].code).toBe('DriverError');
    expect(host.sink.askFailed.mock.calls[0][1].message).toContain('install the workflow actor tools');
    host.driver.cancelAsk({ siteId: 'ask-one', ordinal: 1 });
    await drain(host.driver);
  });

  it('denies workflow, plan, topic and interactive tools on the actor scope', async () => {
    const host = setup();
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.persisted.add(actor.id);
    await host.ensureAgent(actor.id);
    const scope = host.agents.get(actor.id)!.ctx;
    expect(scope.restrictions).toHaveLength(1);
    const deny: string[] = scope.restrictions[0].deny;
    expect(deny).toEqual(expect.arrayContaining([
      'CreateWorkflow', 'AmendWorkflow', 'FillWorkflowHole', 'SaveWorkflow', 'EvalWorkflowSnippet',
      'ResumeWorkflowRun', 'ResolveWorkflowQuestion', 'GetWorkflowRun', 'ListWorkflowRuns',
      'EnterPlanMode', 'ExitPlanMode', 'ReadTopicResource', 'ask_user_question', 'subagent',
    ]));
    // 「存在才加」：当前组合没有的工具名不能出现在 deny 里（dsh 的 restrict 会抛错）。
    expect(deny).not.toContain('spawn_teammate');
    expect(deny).not.toContain('schedule_create');
    expect(deny).not.toContain('AskUserQuestion');
  });

  it('releases activations on dispose and waits for them in drained', async () => {
    const host = setup({ holdDispose: true });
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.sink.askSubmitAttempted.mockImplementation((instance: any) => host.driver.respondToSubmit(instance, { kind: 'accept' }));
    host.push({ submit: { label: 'ok' } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, {
      instructions: 'work', typed: true, schema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false },
    });
    await drain(host.driver);
    const dispose = host.activations[0].dispose;
    host.driver.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    let settled = false;
    const drained = host.driver.drained().then(() => { settled = true; });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    host.releaseActivations();
    await drained;
    expect(settled).toBe(true);
    host.driver.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('releases through ctx.subagents.dispose when the activation handle has no disposer', async () => {
    const host = setup({ releaseFace: 'service' });
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.sink.askSubmitAttempted.mockImplementation((instance: any) => host.driver.respondToSubmit(instance, { kind: 'accept' }));
    host.push({ submit: { label: 'ok' } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, {
      instructions: 'work', typed: true, schema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false },
    });
    await drain(host.driver);
    host.driver.dispose();
    await host.driver.drained();
    expect(host.ctx.subagents.dispose).toHaveBeenCalledTimes(1);
    expect(host.ctx.subagents.dispose).toHaveBeenCalledWith(host.activations[0].activation);
  });

  it('runs ten concurrent actors through an eight-slot activation capacity', async () => {
    const host = setup({ activationCapacity: 8, activationDelayMs: 5 });
    host.sink.askSubmitAttempted.mockImplementation((instance: any) => host.driver.respondToSubmit(instance, { kind: 'accept' }));
    const schema = { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false };
    const actors = [];
    for (let index = 0; index < 10; index += 1) {
      actors.push(await host.driver.createActorSession({ siteId: 'actor', ordinal: index + 1 }, { name: `actor-${index}` }));
      host.push({ submit: { label: `ok-${index}` } });
    }
    for (let index = 0; index < actors.length; index += 1) {
      host.driver.startAsk(actors[index], { siteId: 'ask', ordinal: index + 1 }, { instructions: 'work', typed: true, schema });
    }
    await drain(host.driver);

    expect(host.sink.askFailed).not.toHaveBeenCalled();
    expect(host.sink.askStats).toHaveBeenCalledTimes(10);
    // 十个 actor 都真的起来了（容量拒绝后重试成功，而不是被静默丢掉）。
    expect(host.ctx.subagents.startActivation.mock.calls.length).toBeGreaterThanOrEqual(10);
    expect(host.activations).toHaveLength(10);
    // 容量等待按 attempt 上报、延迟与曲线一致；重试次数有限，不会无限刷 node-waiting。
    const capacityWaits = host.sink.askWaiting.mock.calls
      .map((call: any[]) => call[1])
      .filter((info: any) => info.cause === 'slot' && typeof info.attempt === 'number');
    expect(capacityWaits.length).toBeGreaterThan(0);
    expect(capacityWaits.every((info: any) => info.delayMs === activationBackoffMs(info.attempt))).toBe(true);
    expect(host.sink.askWaiting.mock.calls.length).toBeLessThanOrEqual(10 + 10 * 4);
  });
});

describe('DSH workflow model failure policy', () => {
  it('exposes the documented backoff curves', () => {
    expect(transientBackoffMs(1, () => 0)).toBe(1000);
    expect(transientBackoffMs(1, () => 1)).toBe(2000);
    expect(transientBackoffMs(2, () => 0)).toBe(2000);
    expect(transientBackoffMs(6, () => 1)).toBe(60000);
    expect(activationBackoffMs(1)).toBe(250);
    expect(activationBackoffMs(2)).toBe(500);
    expect(activationBackoffMs(10)).toBe(8000);
  });

  it('redrives a rate-limited turn in the same session, honouring Retry-After', async () => {
    const host = setup();
    host.sink.askSubmitAttempted.mockImplementation((instance: any) => host.driver.respondToSubmit(instance, { kind: 'accept' }));
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.push({ error: { code: 'RATE_LIMIT', message: 'slow down', providerRetryAfterMs: 10 } });
    host.push({ submit: { label: 'ok' } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, {
      instructions: 'work', typed: true, schema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false },
    });
    await drain(host.driver);
    expect(host.sink.askWaiting).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      cause: 'backoff', attempt: 1, delayMs: 10, retryAfterMs: 10, reason: 'rate_limit',
    }));
    expect(host.ctx.subagents.sendMessage).toHaveBeenCalledTimes(1);
    expect(host.sink.askSubmitAttempted).toHaveBeenCalledTimes(1);
    // 一次瞬态重驱（transientAttempts=1）不等于一个 turn：turns 仍按真实的 turn/start 计数。
    expect(host.sink.askStats).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ turns: 2, toolCalls: 0, worldToolCalls: 0 }));
    expect(host.sink.askFailed).not.toHaveBeenCalled();
    expect(host.sink.stopRun).not.toHaveBeenCalled();
  });

  it('classifies an HTTP 429 rejection as transient from the status alone', async () => {
    const host = setup();
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.push({ error: { status: 429, message: 'too many requests' } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'work', typed: false });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(host.sink.askWaiting).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      cause: 'backoff', attempt: 1, reason: 'transient',
    }));
    expect(host.sink.askFailed).not.toHaveBeenCalled();
    expect(host.sink.stopRun).not.toHaveBeenCalled();
    host.driver.cancelAsk({ siteId: 'ask-one', ordinal: 1 });
    await drain(host.driver);
  });

  it('stops the run on an HTTP 401 rejection even without a provider code', async () => {
    const host = setup();
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.push({ error: { status: 401, message: 'unauthorized' } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'work', typed: false });
    await drain(host.driver);
    expect(host.sink.stopRun).toHaveBeenCalledTimes(1);
    expect(host.sink.stopRun.mock.calls[0][0]).toMatchObject({ code: 'ProviderStop', providerStop: { kind: 'auth', reason: 'http_401' } });
    expect(host.sink.askFailed).not.toHaveBeenCalled();
  });

  it('stops the run with ProviderStop on a permanent auth error', async () => {
    const host = setup();
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.push({ error: { code: 'AUTH', message: 'bad key', status: 401 } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'work', typed: false });
    await drain(host.driver);
    expect(host.sink.stopRun).toHaveBeenCalledTimes(1);
    const error = host.sink.stopRun.mock.calls[0][0];
    expect(error.code).toBe('ProviderStop');
    expect(error.providerStop).toMatchObject({ kind: 'auth', subagent: 'ask-one@1', subagentName: 'analyst' });
    expect(host.sink.askFailed).not.toHaveBeenCalled();
  });

  it('fails the ask with ContextLimit when the model rejects the request size', async () => {
    const host = setup();
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.push({ error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'too many tokens' } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'work', typed: false });
    await drain(host.driver);
    expect(host.sink.askFailed).toHaveBeenCalledTimes(1);
    expect(host.sink.askFailed.mock.calls[0][1].code).toBe('ContextLimit');
    expect(host.sink.stopRun).not.toHaveBeenCalled();
  });

  it('reports a stalled run when transient retries never reach a success', async () => {
    const host = setup({ stallAfterMs: 20 });
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.push({ error: { code: 'RATE_LIMIT', message: 'slow', providerRetryAfterMs: 200 } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'work', typed: false });
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(host.sink.runStalled).toHaveBeenCalledTimes(1);
    expect(host.sink.runStalled.mock.calls[0][0]).toMatchObject({ reason: 'rate_limit' });
    expect(host.sink.runStalled.mock.calls[0][0].sinceMs).toBeGreaterThanOrEqual(20);
    host.driver.cancelAsk({ siteId: 'ask-one', ordinal: 1 });
    await drain(host.driver);
    expect(host.onEvent).toHaveBeenCalledWith({
      type: 'ask-finished',
      instance: { siteId: 'actor', ordinal: 1 },
      ask: { siteId: 'ask-one', ordinal: 1 },
    });
    expect(host.sink.askFailed).not.toHaveBeenCalled();
    host.driver.dispose();
  });

  it('falls back to the default stall window when the host scope throws on the property', () => {
    const host = setup({ throwingStallAccess: true });
    expect((host.driver as any).stallAfterMs).toBe(WORKFLOW_STALL_NOTIFY_AFTER_MS);
    host.driver.dispose();
  });

  it('retries an activation capacity refusal with exponential wait', async () => {
    const host = setup();
    host.failActivations = 1;
    host.sink.askSubmitAttempted.mockImplementation((instance: any) => host.driver.respondToSubmit(instance, { kind: 'accept' }));
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.push({ submit: { label: 'ok' } });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, {
      instructions: 'work', typed: true, schema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false },
    });
    await drain(host.driver);
    expect(host.sink.askWaiting).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ cause: 'slot', attempt: 1, delayMs: 250 }));
    expect(host.sink.askFailed).not.toHaveBeenCalled();
    host.driver.dispose();
  });

  it('reports one slot wait per waiting segment instead of once per attempt', async () => {
    const host = setup();
    host.autoRun = false;
    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.persisted.add(actor.id);
    await host.ensureAgent(actor.id);
    // 宿主在本轮 turn 从未真正开始（没有 turn/start）时结束该轮：等待段是连续的，
    // 重新入队的那次 performOnce 不能再报一条一模一样的 slot 等待。
    host.ctx.subagents.sendMessage.mockImplementation(async (_sender: any, id: string) => {
      host.agent(id).ctx.sessionEvent({ type: 'turn/end', data: { reason: { kind: 'completed' } } });
      return 'message';
    });
    let nudges = 0;
    host.sink.askTurnEnded.mockImplementation((instance: any) => {
      if (nudges === 0) { nudges += 1; host.driver.respondToSubmit(instance, { kind: 'nudge' }); }
    });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, {
      instructions: 'work', typed: true, schema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false },
    });
    await drain(host.driver);

    expect(host.sink.askExecuting).not.toHaveBeenCalled();
    const slotWaits = host.sink.askWaiting.mock.calls
      .map((call: any[]) => call[1])
      .filter((info: any) => info.cause === 'slot');
    expect(slotWaits).toEqual([{ cause: 'slot' }]);
    // 两次 perform 都真的跑了（nudge 后重驱），只是等待观察没有重复。
    expect(host.sink.askStats).toHaveBeenCalledTimes(2);
    expect(host.sink.askFailed).not.toHaveBeenCalled();
  });
});

describe('DSH managed transport interruption', () => {
  it('records failure.code=Interrupted when the host aborts a managed run', async () => {
    const compilation = compile('return 1;');
    const journal = new InMemoryJournalStore();
    const controller = new AbortController();
    const executor = {
      run(_program: string, _exchange: any, signal: AbortSignal) {
        return new Promise<void>((_resolve, reject) => {
          if (signal.aborted) { reject(new Error('aborted')); return; }
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      },
    };
    const run = startManagedRun({
      compilation, runId: 'run-interrupted', caps: { maxConcurrency: 1 }, signal: controller.signal, executor,
      makeDriver: (sink: any) => { const driver = new AutoDriver(journal); driver.attach(sink); return driver; },
    });
    controller.abort('interrupted');
    const settlement = await run.settled;
    if (settlement.status !== 'stopped') throw new Error(`unexpected settlement ${settlement.status}`);
    expect(settlement.reason).toBe('interrupted');
    expect(settlement.error?.code).toBe('Interrupted');
    const record = journal.getRun('run-interrupted');
    expect(record?.status).toBe('stopped');
    expect(record?.stopReason).toBe('interrupted');
    expect(record?.failure?.code).toBe('Interrupted');
  });

  it('syncs cwd, sandbox/mode, and model/selection from main session and live run/actor controls', async () => {
    const createdListeners: ((payload: any) => unknown)[] = [];
    const sessionEventListeners: ((session: any, event: any) => unknown)[] = [];
    const cwdSets: { id: string; dir: string }[] = [];
    const childEvents: any[] = [];
    const childSelects: any[] = [];
    const parentSession = {
      id: 'parent-session',
      header: { id: 'parent-session', cwd: '/project/root', delegationDepth: 0 },
      events: [{ type: 'sandbox/mode', data: { mode: 'read-only' } }] as any[],
    };
    const parent: any = {
      id: 'parent-session',
      options: { provider: 'prov-a', model: 'model-1' },
      session: parentSession,
      model: { current: () => ({ provider: 'prov-a', model: 'model-1' }) },
    };
    const ctx: any = {
      on: vi.fn((name: string, listener: (...args: any[]) => unknown) => {
        if (name === 'agent/created') createdListeners.push(listener);
        if (name === 'session/event') sessionEventListeners.push(listener);
        return () => {};
      }),
      logger: { warn: vi.fn(), info: vi.fn() },
      workingDirectory: {
        get: (target: any) => target?.session?.header?.cwd,
        set: vi.fn(async (agent: any, dir: string) => {
          cwdSets.push({ id: agent.id, dir });
          if (agent?.session?.header) agent.session.header.cwd = dir;
        }),
      },
      sandboxPolicy: {
        overrideOf: (session: any) => {
          const ev = [...(session?.events ?? [])].reverse().find((e: any) => e.type === 'sandbox/mode');
          return ev?.data?.mode;
        },
        resolve: ({ session, mode }: any) => ({ mode: mode ?? 'workspace-write', sessionId: session?.id }),
      },
      sandbox: { confine: vi.fn(async (argv: string[]) => ({ argv })) },
      subprocess: { resolveExecutable: vi.fn(), spawn: vi.fn() },
      fs: {},
      sessionPersistence: { stat: vi.fn(async () => undefined), flush: async () => undefined },
      sessionQuery: { observeSession: async () => ({ events: [], [Symbol.dispose]() {} }) },
      subagents: {
        resolveMaxDepth: () => 1,
        startActivation: vi.fn(async () => ({ result: Promise.resolve({ stopReason: 'completed' }) })),
        drainChildren: vi.fn(async () => undefined),
      },
      workflowStallAfterMs: 60_000,
    };

    const { World } = await import('../src/driver/world.js');
    const { SqliteJournal } = await import('../src/journal/sqlite.js');
    const world = new World(ctx, parent, '/project/root', '/tmp/artifacts', new AbortController().signal, 'read-only');
    const journal = new SqliteJournal(':memory:');
    journal.createRun({
      runId: 'run-sync',
      parentSessionId: 'parent-session',
      cwd: '/project/root',
      caps: { maxConcurrency: 2 },
      spentTokens: 0,
      status: 'running',
      scriptText: 'return 1;',
      scriptHash: 'h',
      args: {},
    });
    const sink: any = {
      askTurnStarted: vi.fn(), askTurnEnded: vi.fn(), askStats: vi.fn(),
      askFailed: vi.fn(), askWaiting: vi.fn(), askExecuting: vi.fn(), askProgress: vi.fn(),
      askSubmitAttempted: vi.fn(), runStalled: vi.fn(),
    };
    const driver = new DshDriver(
      ctx,
      parent,
      'run-sync',
      journal as any,
      sink,
      world,
      new NativeActorBackend(ctx),
      vi.fn(),
      vi.fn(async () => ''),
      { provider: 'prov-a', model: 'model-1' },
      {},
      { subagentPermission: 'inherit', hasExplicitDefaultModel: false },
    );

    const sessionRef = await driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'reviewer' });
    const childAgent: any = {
      id: sessionRef.id,
      options: { provider: 'prov-a', model: 'model-1' },
      session: {
        id: sessionRef.id,
        header: { id: sessionRef.id },
        events: childEvents,
        append: vi.fn((type: string, data: any) => { childEvents.push({ type, data }); }),
      },
      model: {
        current: () => childSelects.at(-1) ?? { provider: 'prov-a', model: 'model-1' },
        select: vi.fn((sel: any) => { childSelects.push(sel); }),
      },
      whenIdle: async () => undefined,
      cancel: vi.fn(),
      ctx: {
        tools: { register: () => () => {}, guard: () => () => {}, restrict: () => () => {}, view: () => ({ restrictableNames: new Set() }), get: () => undefined },
        on: () => () => {},
        systemPrompt: { section: vi.fn(), getSectionOrder: () => 1 },
      },
    };
    driver.actors.get(sessionRef.id)!.agent = childAgent;
    for (const listener of createdListeners) await listener({ agent: childAgent });

    // Inherited cwd & parent's sandbox/mode ('read-only') on child creation.
    expect(cwdSets).toContainEqual({ id: sessionRef.id, dir: '/project/root' });
    expect(childEvents).toContainEqual({ type: 'sandbox/mode', data: { mode: 'read-only' } });

    // Main session permission preset switch propagates dynamically to world and resident child actors.
    parentSession.events.push({ type: 'permission/preset', data: { preset: 'danger-full-access' } });
    parentSession.events.push({ type: 'sandbox/mode', data: { mode: 'danger-full-access' } });
    for (const listener of sessionEventListeners) listener(parentSession, { type: 'sandbox/mode', data: { mode: 'danger-full-access' } });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(world.getSandboxMode()).toBe('danger-full-access');
    expect(childEvents.at(-1)).toEqual({ type: 'sandbox/mode', data: { mode: 'danger-full-access' } });

    // Main session model change & explicit per-actor override sync via agent.model.select + sandbox/mode.
    driver.configureActor(sessionRef.id, {
      route: { provider: 'prov-b', model: 'model-2' },
      resolvedModel: 'prov-b/model-2',
      sandboxMode: 'workspace-write',
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(childSelects.at(-1)).toEqual({ provider: 'prov-b', model: 'model-2' });
    expect(childEvents.at(-1)).toEqual({ type: 'sandbox/mode', data: { mode: 'workspace-write' } });
    driver.dispose();
  });

  it('handles missing ctx.subagents.drainChildren across reuse, cancelAsk, and releaseActor', async () => {
    const host = setup();
    delete host.ctx.subagents.drainChildren;

    const actor = await host.driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'analyst' });
    host.push({ text: 'first' });
    host.driver.startAsk(actor, { siteId: 'ask-one', ordinal: 1 }, { instructions: 'first', typed: false });
    await drain(host.driver);

    // Second ask reuses the persisted actor (sendMessage + post-idle drainActorChild branch).
    host.push({ text: 'second' });
    host.driver.startAsk(actor, { siteId: 'ask-two', ordinal: 1 }, { instructions: 'second', typed: false });
    await drain(host.driver);
    expect(host.sink.askTurnEnded).toHaveBeenCalledTimes(2);

    // Active ask cancellation hits cancelAsk -> drainActorChild without throwing.
    host.autoRun = false;
    host.driver.startAsk(actor, { siteId: 'ask-cancel', ordinal: 1 }, { instructions: 'cancel me', typed: false });
    await new Promise(resolve => setTimeout(resolve, 10));
    host.driver.cancelAsk({ siteId: 'ask-cancel', ordinal: 1 });
    await drain(host.driver);
    expect(host.onEvent).toHaveBeenCalledWith({
      type: 'ask-finished',
      instance: { siteId: 'actor', ordinal: 1 },
      ask: { siteId: 'ask-cancel', ordinal: 1 },
    });

    // Cold-recovered actor disposal hits releaseActor -> drainActorChild without throwing.
    host.driver.actors.get(actor.id)!.activation = undefined;
    host.driver.dispose();
    await drain(host.driver);
    expect(host.sink.askFailed).not.toHaveBeenCalled();
    expect(host.sink.stopRun).not.toHaveBeenCalled();
  });
});
