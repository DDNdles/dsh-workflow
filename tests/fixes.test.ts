import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  collectSites,
  createWorkflowProgram,
  InMemoryJournalStore,
  WorkflowEngine,
  validate,
  type RunRecord,
} from '@zcode/dynamic-workflow';
import { compile } from '../src/core/compile.js';
import {
  DshDriver,
  NativeActorBackend,
  deriveToolTarget,
  inspectModelFailure,
  normalizeSubmitValue,
} from '../src/driver/dsh.js';
import {
  createWorkflowConcurrencyGovernor,
  createWorkflowRunSeatGate,
} from '../src/driver/concurrency-governor.js';
import { dispatch } from '../src/host/dispatch.js';
import {
  createWorkflowQuotaAutoResume,
  quotaResumeAt,
  WORKFLOW_QUOTA_RESUME_MARGIN_MS,
  WORKFLOW_QUOTA_RESUME_MIN_SPACING_MS,
} from '../src/host/quota-resume.js';
import { WorkflowService } from '../src/host/service.js';
import { parseSkill } from '../src/host/skill.js';
import { transformSkillBody } from '../src/host/skill-body.js';
import { indexEvents, projectHealth, rebuildHoles, rebuildUiHoles } from '../src/host/snapshot.js';

let root: string;
let cwd: string;
let home: string;
const services: WorkflowService[] = [];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwf-fixes-'));
  cwd = path.join(root, 'project');
  home = path.join(root, 'home');
  await fs.mkdir(cwd, { recursive: true });
  await fs.mkdir(home, { recursive: true });
});

afterEach(async () => {
  for (const service of services.splice(0)) await service.close().catch(() => undefined);
  await fs.rm(root, { recursive: true, force: true });
});

function baseContext(overrides: Record<string, unknown> = {}) {
  return {
    on: () => () => undefined,
    agents: { get: () => undefined },
    workingDirectory: { get: () => cwd, ensure: async () => cwd },
    llm: {
      listProviders: () => [{ id: 'provider-a', name: 'Provider A' }],
      listModels: async () => [{ id: 'model-a', name: 'Model A' }],
    },
    logger: { warn: vi.fn(), info: vi.fn() },
    ...overrides,
  };
}

function parentAgent(id = 'parent', extras: Record<string, unknown> = {}) {
  return {
    id,
    options: { provider: 'provider-a', model: 'model-a' },
    session: { header: { cwd, id, delegationDepth: 0 } },
    followup: vi.fn(),
    ...extras,
  };
}

function makeService(ctxOverrides: Record<string, unknown> = {}) {
  const service = new WorkflowService(baseContext(ctxOverrides), home);
  services.push(service);
  return service;
}

describe('Models catalog isolation and reasoning metadata', () => {
  it('isolates failing providers and returns reasoning efforts from resolveModelInfo', async () => {
    const service = makeService({
      llm: {
        listProviders: () => [
          { id: 'broken-provider', name: 'Broken' },
          { id: 'deepseek', name: 'DeepSeek' },
        ],
        listModels: async (id: string) => {
          if (id === 'broken-provider') throw new Error('missing api key');
          return [{ id: 'deepseek-reasoner', name: 'DeepSeek R1' }];
        },
        resolveModelInfo: async () => ({
          reasoning: {
            defaultEffort: 'medium',
            efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
          },
        }),
      },
    });
    const catalog = await service.models();
    expect(catalog).toEqual([
      {
        id: 'deepseek',
        name: 'DeepSeek',
        models: [
          {
            id: 'deepseek-reasoner',
            name: 'DeepSeek R1',
            reasoning: {
              defaultEffort: 'medium',
              efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
            },
          },
        ],
      },
    ]);
  });

  it('rejects removed saved RPC endpoints cleanly with workflow/not-found', async () => {
    const service = makeService();
    const allowAccess = { get: () => undefined };
    const peer = { principal: { kind: 'owner' }, interactions: 'answer' };
    const signal = new AbortController().signal;
    for (const removed of ['save', 'saved', 'savedGet', 'delete', 'runSaved']) {
      const res = await dispatch(allowAccess, service as any, removed, { sessionId: 'parent' }, signal, peer);
      expect(res, removed).toMatchObject({ ok: false, error: { code: 'workflow/not-found' } });
    }
  });
});

describe('P0-2: submit_result normalization matches engine normalizeSubmit', () => {
  const objectSchema = {
    type: 'object',
    properties: { label: { type: 'string' }, count: { type: 'number' } },
    required: ['label', 'count'],
    additionalProperties: false,
  };

  it('normalizes valid JSON-stringified objects, preserves valid strings, and reports path-level violations', () => {
    const parsed = normalizeSubmitValue(objectSchema, '{"label":"ok","count":3}');
    expect(parsed).toEqual({ value: { label: 'ok', count: 3 }, violations: [] });

    const badField = normalizeSubmitValue(objectSchema, '{"label":123,"count":3}');
    expect(badField.violations.length).toBeGreaterThan(0);
    expect(badField.violations[0]!.path).toContain('label');

    const stringVal = normalizeSubmitValue({ type: 'string' }, '42');
    expect(stringVal).toEqual({ value: '42', violations: [] });
  });

  it('settles a typed ask cleanly when the model submits a JSON string to DshDriver', async () => {
    const createdListeners: ((event: any) => unknown)[] = [];
    const sessionEvents = new Map<string, any[]>();
    let submittedConclude: ReturnType<typeof vi.fn> | undefined;
    let submittedOutcome: unknown;
    const parent = parentAgent('parent');

    const ctx: any = {
      on: (_name: string, listener: (event: any) => unknown) => {
        if (_name === 'agent/created') createdListeners.push(listener);
        return () => undefined;
      },
      logger: { warn: vi.fn(), info: vi.fn() },
      sessionPersistence: { stat: async () => undefined, flush: async () => undefined },
      sessionQuery: {
        observeSession: async (id: string) => ({ events: [...(sessionEvents.get(id) ?? [])], [Symbol.dispose]() {} }),
      },
      workingDirectory: { set: async () => undefined },
      subagents: {
        resolveMaxDepth: () => 1,
        startActivation: async (spec: any) => {
          const handlers = new Map<string, ((...args: any[]) => unknown)[]>();
          const tools = new Map<string, any>();
          const scope: any = {
            tools: {
              register: (def: any) => { tools.set(def.name, def); return () => tools.delete(def.name); },
              guard: () => () => undefined,
              restrict: () => () => undefined,
              view: () => ({ restrictableNames: new Set<string>() }),
            },
            on: (name: string, handler: (...args: any[]) => unknown) => {
              const list = handlers.get(name) ?? [];
              list.push(handler);
              handlers.set(name, list);
              return () => undefined;
            },
            systemPrompt: { section: vi.fn(), getSectionOrder: () => 1 },
            emit: (name: string, ...args: any[]) => {
              for (const h of handlers.get(name) ?? []) h(...args);
            },
            sessionEvent: (event: any) => {
              const list = sessionEvents.get(spec.childId) ?? [];
              list.push(event);
              sessionEvents.set(spec.childId, list);
              scope.emit('session/event', { id: spec.childId }, event);
            },
          };
          const agent = { id: spec.childId, ctx: scope, session: { header: { id: spec.childId } }, whenIdle: async () => undefined };
          for (const listener of createdListeners) await listener({ agent });
          scope.sessionEvent({ type: 'turn/start', data: { turn: 1 } });
          const submitTool = tools.get('submit_result');
          submittedConclude = vi.fn();
          const exec = { token: Symbol('submit'), concludeTurn: submittedConclude };
          submittedOutcome = await submitTool.execute({ result: '{"label":"from-string","count":7}' }, exec);
          scope.emit('tools/result', exec, { isError: false });
          scope.sessionEvent({
            type: 'assistant/message',
            data: { turn: 1, message: { content: [{ type: 'text', text: '' }] }, usage: { totalTokens: 12 } },
          });
          scope.sessionEvent({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
          return { childId: spec.childId, result: Promise.resolve({ stopReason: 'completed' }), dispose: async () => undefined };
        },
        sendMessage: vi.fn(),
        dispose: async () => undefined,
        drainChildren: async () => undefined,
      },
    };

    const journal = new InMemoryJournalStore();
    const journalAny = journal as any;
    journalAny.actorState = () => undefined;
    journalAny.setActorState = () => undefined;

    const compilation = compile('interface Out { label: string; count: number; }\nconst a = agent("worker");\nreturn await a.ask<Out>("work");');
    let driver!: DshDriver;
    let engine!: WorkflowEngine;
    const sink = new Proxy({} as any, { get: (_t, name) => (...args: unknown[]) => (engine as any)[name](...args) });
    driver = new DshDriver(
      ctx,
      parent,
      'run-norm',
      journalAny,
      sink,
      { cwd, read: vi.fn(), publish: vi.fn() } as any,
      new NativeActorBackend(ctx),
      () => undefined,
      async () => '',
      { provider: 'provider-a', model: 'model-a' },
    );
    engine = new WorkflowEngine({
      runId: 'run-norm',
      driver,
      caps: { maxConcurrency: 2 },
      validate: (schema, value) => validate(schema as any, value),
      askSpecs: compilation.askSpecs,
      sitePhases: compilation.sitePhases,
    });

    const actorId = engine.createActor('actor#1', 'worker');
    const askSiteId = [...compilation.askSpecs.keys()][0]!;
    const answer = await engine.ask(askSiteId, actorId, 'work');
    expect(answer).toEqual({ label: 'from-string', count: 7 });
    expect(submittedOutcome).toEqual({ accepted: true });
    expect(submittedConclude).toHaveBeenCalledOnce();
    driver.dispose();
    await driver.drained();
  });
});

describe('P0-3: drainActorChild clears disposed agent refs before next ask', () => {
  it('cold-resumes cleanly on Ask #3 after drainChildren disposes the child agent', async () => {
    const createdListeners: ((event: any) => unknown)[] = [];
    const liveAgents = new Map<string, any>();
    const sessionEvents = new Map<string, any[]>();
    const persisted = new Set<string>();
    const submittedSchemas: unknown[] = [];

    const createChild = async (id: string) => {
      const handlers = new Map<string, ((...args: any[]) => unknown)[]>();
      const tools = new Map<string, any>();
      const fiber = { state: 2 };
      const scope: any = {
        fiber,
        tools: {
          register: (def: any) => {
            if (fiber.state === 0) throw new Error('scope is disposed');
            if (tools.has(def.name)) throw new Error(`duplicate tool ${def.name}`);
            tools.set(def.name, def);
            return () => { tools.delete(def.name); };
          },
          guard: () => () => undefined,
          restrict: () => () => undefined,
          view: () => ({ restrictableNames: new Set<string>() }),
        },
        on: (name: string, handler: (...args: any[]) => unknown) => {
          const list = handlers.get(name) ?? [];
          list.push(handler);
          handlers.set(name, list);
          return () => undefined;
        },
        systemPrompt: { section: vi.fn(), getSectionOrder: () => 1 },
        toolsByName: tools,
        emit: (name: string, ...args: any[]) => {
          for (const h of handlers.get(name) ?? []) h(...args);
        },
        sessionEvent: (event: any) => {
          const list = sessionEvents.get(id) ?? [];
          list.push(event);
          sessionEvents.set(id, list);
          scope.emit('session/event', { id }, event);
        },
      };
      const agent = { id, ctx: scope, session: { header: { id } }, whenIdle: async () => undefined };
      liveAgents.set(id, agent);
      for (const listener of createdListeners) await listener({ agent });
      return agent;
    };

    const runTypedTurn = async (agent: any, payload: unknown, turnNum: number) => {
      const scope = agent.ctx;
      scope.sessionEvent({ type: 'turn/start', data: { turn: turnNum } });
      const tool = scope.toolsByName.get('submit_result');
      submittedSchemas.push(tool.parameters.properties.result);
      const exec = { token: Symbol('submit'), concludeTurn: vi.fn() };
      await tool.execute({ result: payload }, exec);
      scope.emit('tools/result', exec, { isError: false });
      scope.sessionEvent({ type: 'turn/end', data: { turn: turnNum, reason: { kind: 'completed' } } });
    };

    const payloads = [{ a: '1' }, { b: 2 }, { c: true }];
    let turnCounter = 0;

    const ctx: any = {
      agents: { get: (id: string) => liveAgents.get(id) },
      on: (name: string, listener: (event: any) => unknown) => {
        if (name === 'agent/created') createdListeners.push(listener);
        return () => undefined;
      },
      logger: { warn: vi.fn(), info: vi.fn() },
      sessionPersistence: {
        stat: async (id: string) => (persisted.has(id) ? { id } : undefined),
        flush: async () => undefined,
      },
      sessionQuery: {
        observeSession: async (id: string) => ({ events: [...(sessionEvents.get(id) ?? [])], [Symbol.dispose]() {} }),
      },
      workingDirectory: { set: async () => undefined },
      subagents: {
        resolveMaxDepth: () => 1,
        startActivation: async (spec: any) => {
          persisted.add(spec.childId);
          const agent = await createChild(spec.childId);
          turnCounter += 1;
          await runTypedTurn(agent, payloads.shift(), turnCounter);
          return { childId: spec.childId, result: Promise.resolve({ stopReason: 'completed' }), dispose: async () => undefined };
        },
        sendMessage: async (_sender: any, id: string) => {
          const agent = liveAgents.get(id) ?? await createChild(id);
          turnCounter += 1;
          await runTypedTurn(agent, payloads.shift(), turnCounter);
          return `msg-${turnCounter}`;
        },
        drainChildren: vi.fn(async (_parent: any, ids: string[]) => {
          for (const id of ids) {
            const agent = liveAgents.get(id);
            if (agent) agent.ctx.fiber.state = 0;
            liveAgents.delete(id);
          }
        }),
        dispose: async () => undefined,
      },
    };

    const journal: any = {
      actorState: () => undefined,
      setActorState: () => undefined,
      getActor: () => undefined,
      putActor: () => undefined,
      getNode: (run: string, site: string, ordinal: number) => ({ runId: run, siteId: site, ordinal, kind: 'ask', inputHash: 'h', status: 'running' }),
      putNode: vi.fn(),
    };
    const sink: any = {
      askWaiting: vi.fn(), askExecuting: vi.fn(), askProgress: vi.fn(), askStats: vi.fn(),
      askMutating: vi.fn(), askFailed: vi.fn(), askTurnEnded: vi.fn(), stopRun: vi.fn(), runStalled: vi.fn(),
      askSubmitAttempted: vi.fn((instance: any) => driver.respondToSubmit(instance, { kind: 'accept' })),
    };

    const driver = new DshDriver(
      ctx, parentAgent(), 'run-drain', journal, sink,
      { cwd, read: vi.fn(), publish: vi.fn() } as any,
      new NativeActorBackend(ctx), () => undefined, async () => '',
      { provider: 'provider-a', model: 'model-a' },
    );

    const actor = await driver.createActorSession({ siteId: 'actor', ordinal: 1 }, { name: 'worker' });
    const schemaA = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false };
    const schemaB = { type: 'object', properties: { b: { type: 'number' } }, required: ['b'], additionalProperties: false };
    const schemaC = { type: 'object', properties: { c: { type: 'boolean' } }, required: ['c'], additionalProperties: false };

    driver.startAsk(actor, { siteId: 'ask-1', ordinal: 1 }, { instructions: 'first', typed: true, schema: schemaA });
    await driver.drained();
    driver.startAsk(actor, { siteId: 'ask-2', ordinal: 1 }, { instructions: 'second', typed: true, schema: schemaB });
    await driver.drained();
    // After Ask #2, drainChildren disposed the child agent; Ask #3 must cold-resume cleanly without failing on disposed scope.
    driver.startAsk(actor, { siteId: 'ask-3', ordinal: 1 }, { instructions: 'third', typed: true, schema: schemaC });
    await driver.drained();

    expect(sink.askFailed).not.toHaveBeenCalled();
    expect(submittedSchemas).toEqual([schemaA, schemaB, schemaC]);
    driver.dispose();
    await driver.drained();
  });
});

describe('P0-4 & P1-8: rebuildHoles fast-path, lastTool.target, and health.stalledSince', () => {
  it('short-circuits rebuildHoles when no hole-reached events exist', () => {
    const service = makeService();
    const run: RunRecord = {
      runId: 'run-no-holes', parentSessionId: 'parent', cwd, caps: { maxConcurrency: 2 },
      spentTokens: 0, status: 'running', scriptText: 'return 1;', scriptHash: 'h', args: {},
    };
    const index = indexEvents([], 4);
    expect(rebuildHoles({
      journal: service.journal, active: new Map(), defaultConcurrency: 4,
      cwdOf: () => cwd, sessionIdOf: () => 'parent', liveQuestions: () => [],
    }, run, index)).toEqual([]);
    expect(rebuildUiHoles({
      journal: service.journal, active: new Map(), defaultConcurrency: 4,
      cwdOf: () => cwd, sessionIdOf: () => 'parent', liveQuestions: () => [],
    }, 'parent', run, index)).toEqual([]);
  });

  it('derives bounded lastTool.target and tracks health.stalledSince across stall/recovery', () => {
    expect(deriveToolTarget({ file_path: 'src/deep/folder/file.ts' })).toBe('src/deep/folder/file.ts');
    expect(deriveToolTarget(JSON.stringify({ command: 'npm test -- --watch\nsecond line' }))).toBe('npm test -- --watch');
    const longPath = `a/${'nested/'.repeat(20)}target-file.ts`;
    const tail = deriveToolTarget({ path: longPath })!;
    expect(tail.startsWith('…')).toBe(true);
    expect(tail.endsWith('target-file.ts')).toBe(true);
    expect(deriveToolTarget({ unrelated: 123 })).toBeUndefined();

    const stalledIndex = indexEvents([
      { sequence: 1, timeCreated: 10_000, event: { type: 'run-stalled', sinceMs: 3_000, reason: 'rate_limit' } },
    ], 4);
    const run: RunRecord = {
      runId: 'run-stalled', parentSessionId: 'parent', cwd, caps: { maxConcurrency: 4 },
      spentTokens: 0, status: 'running', scriptText: 'return 1;', scriptHash: 'h', args: {},
    };
    expect(projectHealth(run, stalledIndex, [], true).stalledSince).toBe(7_000);

    const recoveredIndex = indexEvents([
      { sequence: 1, timeCreated: 10_000, event: { type: 'run-stalled', sinceMs: 3_000, reason: 'rate_limit' } },
      { sequence: 2, timeCreated: 12_000, event: { type: 'node-progress', instance: { siteId: 'ask#1', ordinal: 1 }, turn: 1, toolCalls: 1 } },
    ], 4);
    expect(projectHealth(run, recoveredIndex, [], true).stalledSince).toBeUndefined();
  });
});

describe('P1-5 & P1-6: tail hole notification metadata and DSH skill adaptation', () => {
  it('rewrites ZCode-only tool names and ZCODE_SKILL_DIR in transformed skill body', async () => {
    const raw = await fs.readFile(new URL('../skills/dynamic-workflows/SKILL.md', import.meta.url), 'utf8');
    const body = transformSkillBody(parseSkill(raw).body);
    expect(body).not.toContain('${ZCODE_SKILL_DIR}');
    expect(body).not.toContain('`TaskOutput`');
    expect(body).not.toContain('`TaskStop`');
    expect(body).not.toContain('`ListModels`');
    expect(body).not.toContain('`AskUserQuestion`');
    expect(body).toContain('skills/dynamic-workflows/examples.md');
    expect(body).toContain('`job_output`');
    expect(body).toContain('`job_kill`');
    expect(body).toContain('`ask_user_question`');
    expect(body).toContain('`subagent`');
  });

  it('resolves newly spliced tail hole type and line from updated active.compilation', async () => {
    const service = makeService();
    const initialScript = 'phase("Start");\nreturn await hole<string>("step-1");';
    const splicedScript = 'phase("Start");\nreturn await hole<string>("step-1", async () => {\n  phase("Next");\n  const n = await hole<number>("step-2");\n  return String(n);\n});';
    const initialComp = compile(initialScript);
    const splicedComp = compile(splicedScript);
    const tailHole = collectSites(createWorkflowProgram(splicedScript)).holes.find(h => h.name === 'step-2')!;
    const followup = vi.fn();
    const owner = parentAgent('parent', { followup });

    // Launch with a stubbed executor that keeps the run open while we simulate fill + tail hole-reached.
    let releaseExecutor!: () => void;
    const hold = new Promise<void>(resolve => { releaseExecutor = resolve; });
    const prepared = {
      compilation: initialComp,
      args: {},
      meta: { graph: {}, modelBindings: {}, defaultRoute: { provider: 'provider-a', model: 'model-a' }, createdAt: Date.now() },
      name: 'Tail Hole Run',
      max: 2,
      defaultConcurrency: 4,
      holes: [],
      modelBindings: {},
    };
    const origRun = (await import('../src/driver/world.js')).DshProgramExecutor.prototype.run;
    const runSpy = vi.spyOn((await import('../src/driver/world.js')).DshProgramExecutor.prototype, 'run')
      .mockImplementation(async () => { await hold; });
    try {
      await (service as any).launch(owner, prepared, 'run-tail');
      const active = service.active.get('run-tail')!;
      active.compilation = splicedComp;
      active.driver.emit({
        type: 'hole-reached',
        instance: { siteId: tailHole.id, ordinal: 1 },
        name: 'step-2',
        prompt: 'Write step 2',
      });
      await vi.waitFor(() => expect(followup).toHaveBeenCalledOnce());
      const notice = followup.mock.calls[0]![0].content[0].text as string;
      expect(notice).toContain(`<hole-id>${tailHole.id}</hole-id>`);
      expect(notice).toContain('<type>number</type>');
      expect(notice).toContain(`<line>${tailHole.loc.line}</line>`);
      expect(notice).toContain('<before>Next</before>');
      active.controller.abort('user');
      releaseExecutor();
      await active.done;
    } finally {
      runSpy.mockRestore();
      void origRun;
    }
  });
});

describe('P2-10: in-flight ask quiescence writes messageBoundary for AmendWorkflow', () => {
  it('records messageBoundary when cancelled ask settles cleanly before quiescence deadline', async () => {
    const createdListeners: ((event: any) => unknown)[] = [];
    const sessionEvents = new Map<string, any[]>();
    let storedNode: any = { runId: 'run-q', siteId: 'ask#1', ordinal: 1, kind: 'ask', inputHash: 'h1', status: 'running', actorSiteId: 'actor#1', actorOrdinal: 1, actorSeq: 0 };

    const ctx: any = {
      on: (name: string, listener: (event: any) => unknown) => {
        if (name === 'agent/created') createdListeners.push(listener);
        return () => undefined;
      },
      logger: { warn: vi.fn(), info: vi.fn() },
      sessionPersistence: { stat: async () => undefined, flush: vi.fn(async () => undefined) },
      sessionQuery: {
        observeSession: async (id: string) => ({ events: [...(sessionEvents.get(id) ?? [])], [Symbol.dispose]() {} }),
      },
      workingDirectory: { set: async () => undefined },
      subagents: {
        resolveMaxDepth: () => 1,
        startActivation: async (spec: any) => {
          const handlers = new Map<string, ((...args: any[]) => unknown)[]>();
          const scope: any = {
            tools: { register: () => () => undefined, guard: () => () => undefined, restrict: () => () => undefined, view: () => ({ restrictableNames: new Set() }) },
            on: (name: string, handler: (...args: any[]) => unknown) => {
              const list = handlers.get(name) ?? [];
              list.push(handler);
              handlers.set(name, list);
              return () => undefined;
            },
            systemPrompt: { section: vi.fn(), getSectionOrder: () => 1 },
            emit: (name: string, ...args: any[]) => { for (const h of handlers.get(name) ?? []) h(...args); },
            sessionEvent: (event: any) => {
              const list = sessionEvents.get(spec.childId) ?? [];
              list.push(event);
              sessionEvents.set(spec.childId, list);
              scope.emit('session/event', { id: spec.childId }, event);
            },
          };
          const agent = {
            id: spec.childId, ctx: scope, session: { header: { id: spec.childId } },
            whenIdle: async () => undefined,
            cancel: () => {
              scope.sessionEvent({ type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } });
            },
          };
          for (const listener of createdListeners) await listener({ agent });
          scope.sessionEvent({ type: 'turn/start', data: { turn: 1 } });
          scope.sessionEvent({ type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'partial progress' }] } } });
          return { childId: spec.childId, result: new Promise(() => {}), dispose: async () => undefined };
        },
        drainChildren: async () => undefined,
      },
    };

    const journal: any = {
      actorState: () => undefined, setActorState: () => undefined, getActor: () => undefined, putActor: () => undefined,
      getNode: () => storedNode,
      putNode: vi.fn((node: any) => { storedNode = node; }),
    };
    const sink: any = {
      askWaiting: vi.fn(), askExecuting: vi.fn(), askProgress: vi.fn(), askStats: vi.fn(),
      askMutating: vi.fn(), askFailed: vi.fn(), askSubmitAttempted: vi.fn(), askTurnEnded: vi.fn(),
      stopRun: vi.fn(), runStalled: vi.fn(),
    };

    const driver = new DshDriver(
      ctx, parentAgent(), 'run-q', journal, sink,
      { cwd, read: vi.fn(), publish: vi.fn() } as any,
      new NativeActorBackend(ctx), () => undefined, async () => '',
      { provider: 'provider-a', model: 'model-a' }, {}, { quiesceMs: 500 },
    );

    const actor = await driver.createActorSession({ siteId: 'actor#1', ordinal: 1 }, { name: 'Worker' });
    driver.startAsk(actor, { siteId: 'ask#1', ordinal: 1 }, { instructions: 'long task', typed: false });
    await vi.waitFor(() => expect(sink.askExecuting).toHaveBeenCalledOnce());

    driver.cancelAsk({ siteId: 'ask#1', ordinal: 1 });
    await driver.drained();

    expect(storedNode.messageBoundary).toBe(3);
    driver.dispose();
  });
});

describe('P2-11: AIMD concurrency governor and SeatGate', () => {
  it('cuts cap on rate limit, honors Retry-After cooldown, recovers after 4 successes with waiters, and rotates runs fairly', async () => {
    let clock = 1_000;
    const timers: { at: number; fn: () => void; cancelled: boolean }[] = [];
    const governor = createWorkflowConcurrencyGovernor({
      defaultConcurrency: 4,
      now: () => clock,
      schedule: (fn, delay) => {
        const entry = { at: clock + delay, fn, cancelled: false };
        timers.push(entry);
        return () => { entry.cancelled = true; };
      },
    });

    const changes: any[] = [];
    governor.subscribe('run-1', change => changes.push(change));

    const t1 = governor.tryAdmit('run-1', 'p/m')!;
    const t2 = governor.tryAdmit('run-1', 'p/m')!;
    expect(t1).toBeDefined();
    expect(t2).toBeDefined();

    // First 429 cuts cap 4 -> floor(4 * 0.75) = 3 and sets cooldown 500ms.
    t1.throttled('rate_limited', 500);
    expect(governor.snapshot('p/m')?.cap).toBe(3);
    expect(changes.at(-1)).toMatchObject({ previous: 4, next: 3, reason: 'rate_limited', cooldownMs: 500 });

    // Second 429 from the SAME old epoch must NOT cut cap a second time!
    t2.throttled('rate_limited');
    expect(governor.snapshot('p/m')?.cap).toBe(3);

    // During cooldown, tryAdmit returns undefined; queued waiter wakes when cooldown expires.
    expect(governor.tryAdmit('run-1', 'p/m')).toBeUndefined();
    const ac = new AbortController();
    const waiting = governor.admit('run-1', 'p/m', ac.signal);
    clock = 1_600;
    for (const timer of timers.splice(0)) if (!timer.cancelled && timer.at <= clock) timer.fn();
    const afterCooldown = await waiting;
    afterCooldown.succeeded();

    // Fill all 3 seats + queue 3 waiters so waiters > 0 remains true when the 4th success lands -> cap recovers 3 -> 4!
    const s2 = governor.tryAdmit('run-1', 'p/m')!;
    const s3 = governor.tryAdmit('run-1', 'p/m')!;
    const s4 = governor.tryAdmit('run-1', 'p/m')!;
    const w1 = governor.admit('run-2', 'p/m', new AbortController().signal);
    const w2 = governor.admit('run-1', 'p/m', new AbortController().signal);
    const w3 = governor.admit('run-2', 'p/m', new AbortController().signal);
    s2.succeeded();
    s3.succeeded();
    s4.succeeded();
    const granted = await Promise.all([w1, w2, w3]);
    expect(governor.snapshot('p/m')?.cap).toBe(4);
    for (const ticket of granted) ticket.release();
    governor.dispose();
  });

  it('SeatGate parks excess working asks in FIFO order when limit is lowered and unparks on settlement or raise', async () => {
    const gate = createWorkflowRunSeatGate({ limit: 3 });
    gate.askStarted('a1', { siteId: 'ask', ordinal: 1 });
    gate.askStarted('a2', { siteId: 'ask', ordinal: 2 });
    gate.askStarted('a3', { siteId: 'ask', ordinal: 3 });

    // Lower live limit from 3 to 1.
    gate.setLimit(1);
    expect(gate.needsWait('a2')).toBe(true);

    const order: string[] = [];
    const p2 = gate.acquireSeat('a2', undefined).then(() => order.push('a2'));
    const p3 = gate.acquireSeat('a3', undefined).then(() => order.push('a3'));
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 2 });

    // Settling a1 frees the 1 seat -> unparks a2 (FIFO).
    gate.askSettled({ siteId: 'ask', ordinal: 1 });
    await p2;
    expect(order).toEqual(['a2']);
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 1 });

    // Raising limit to 2 immediately unparks a3.
    gate.setLimit(2);
    await p3;
    expect(order).toEqual(['a2', 'a3']);
    expect(gate.stats()).toEqual({ limit: 2, working: 2, parked: 0 });
  });
});

describe('P2-12: Quota Auto-Resume', () => {
  it('extracts resetAt from quota errors in inspectModelFailure', () => {
    const explicit = inspectModelFailure({ code: 'QUOTA', message: 'quota hit', resetAt: 1_800_000_000_000 });
    expect(explicit).toMatchObject({ decision: 'stop', kind: 'quota', resetAt: 1_800_000_000_000 });

    const fromRetryAfter = inspectModelFailure({ code: 'QUOTA', message: 'quota hit', providerRetryAfterMs: 30_000 }, 1_000_000);
    expect(fromRetryAfter).toMatchObject({ decision: 'stop', kind: 'quota', resetAt: 1_030_000 });
  });

  it('auto-resumes after resetAt + 60s, skips non-advancing resetAt, and applies spacing', async () => {
    let clock = 1_000_000;
    const timers: { at: number; fn: () => void; cancelled: boolean }[] = [];
    let row: RunRecord = {
      runId: 'quota-run',
      parentSessionId: 'parent',
      cwd,
      caps: { maxConcurrency: 2 },
      spentTokens: 0,
      status: 'stopped',
      stopReason: 'provider',
      failure: {
        code: 'ProviderStop',
        message: 'quota exhausted',
        providerStop: { kind: 'quota', reason: 'quota', resetAt: 1_050_000 },
      },
      scriptText: 'return 1;',
      scriptHash: 'h',
      args: {},
    };
    expect(quotaResumeAt(row)).toBe(1_050_000 + WORKFLOW_QUOTA_RESUME_MARGIN_MS);

    const resumed: string[] = [];
    const controller = createWorkflowQuotaAutoResume({
      getRun: () => row,
      listRunsByOwner: () => [row],
      resumeRun: async (_owner, runId) => {
        resumed.push(runId);
        return { ok: true };
      },
      clock: {
        now: () => clock,
        schedule: (fn, delay) => {
          const entry = { at: clock + delay, fn, cancelled: false };
          timers.push(entry);
          return () => { entry.cancelled = true; };
        },
      },
    });

    const flushTimers = async () => {
      for (const timer of timers.splice(0)) {
        if (!timer.cancelled && timer.at <= clock) timer.fn();
      }
      await Promise.resolve();
      await Promise.resolve();
    };

    controller.considerRun('quota-run');
    expect(timers).toHaveLength(1);
    expect(timers[0]!.at).toBe(1_050_000 + WORKFLOW_QUOTA_RESUME_MARGIN_MS);

    // Advance past resetAt + margin -> auto-resumes!
    clock = 1_050_000 + WORKFLOW_QUOTA_RESUME_MARGIN_MS;
    await flushTimers();
    expect(resumed).toEqual(['quota-run']);

    // Same resetAt reported again -> anti-loop skips scheduling!
    controller.considerRun('quota-run');
    expect(timers).toHaveLength(0);

    // Slightly newer resetAt -> spacing pushes next resume at least MIN_SPACING_MS after previous start!
    row = {
      ...row,
      failure: {
        code: 'ProviderStop',
        message: 'quota exhausted again',
        providerStop: { kind: 'quota', reason: 'quota', resetAt: clock + 5_000 },
      },
    };
    controller.considerRun('quota-run');
    expect(timers).toHaveLength(1);
    expect(timers[0]!.at).toBe(clock + WORKFLOW_QUOTA_RESUME_MIN_SPACING_MS);

    controller.dispose();
  });
});
