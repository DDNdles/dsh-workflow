import { createHash, randomUUID } from 'node:crypto';
import { WorkflowError, refToString, validate, type ActorRef, type ActorSessionSeed, type AskMessage, type InstanceRef, type PersonaSpec, type SessionRef, type SubmitVerdict, type WorkflowDriver, type WorkflowReportSink } from '@zcode/dynamic-workflow';
import { resolveChildAgentOptions, resolveChildDepth } from '@deepseek-ai/dsh-subagent';
import type { SqliteJournal } from '../journal/sqlite.js';
import type { World } from './world.js';

type Dsh = any;
interface ActorState {
  id: string;
  ref: ActorRef;
  persona: PersonaSpec;
  seed?: ActorSessionSeed;
  route: Record<string, string>;
  tail: Promise<void>;
  pending?: AskState;
}
interface AskState {
  actor: ActorState;
  instance: InstanceRef;
  message: AskMessage;
  controller: AbortController;
  accepted: boolean;
  cancelled: boolean;
  agent?: Dsh;
  activation?: Dsh;
  turn?: number;
  terminal?: Dsh;
  lastText: string;
  searchCount: number;
  totalTokens: number;
  staged?: { token: symbol; value: unknown };
  committed?: { value: unknown };
  ended: PromiseWithResolvers<Dsh>;
}

// DSH owns local child creation, residency, capacity, release, and cold resume.
export class NativeActorBackend {
  readonly name = 'dsh-workflow-actor';
  readonly capabilities = { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true };
  readonly inheritsParentContext = false;
  readonly seeds = new Map<string, ActorSessionSeed>();
  constructor(readonly ctx: Dsh) {}
  async prepareContinuable(request: Dsh) {
    const seed = this.seeds.get(request.sessionId);
    if (!seed) return {};
    const observation = await this.ctx.sessionQuery.observeSession(seed.sourceSessionId, { signal: request.signal, projectionMode: 'none' });
    try {
      if (seed.messageCount > observation.events.length) throw new Error('Actor seed boundary exceeds the source transcript');
      const prefix = observation.events.slice(0, seed.messageCount);
      if (prefix.length && prefix.at(-1)?.type !== 'turn/end') throw new Error('Actor seed is not a completed turn boundary');
      return prefix.length ? { seed: prefix } : {};
    } finally { observation[Symbol.dispose](); }
  }
}

const forbidden = ['CreateWorkflow', 'AmendWorkflow', 'ResumeWorkflowRun', 'FillWorkflowHole', 'SaveWorkflow', 'workflow', 'spawn_teammate', 'subagent', 'subagent_fork', 'ask_user_question', 'schedule_create'];

export class DshDriver implements WorkflowDriver {
  readonly actors = new Map<string, ActorState>();
  readonly asks = new Map<string, AskState>();
  readonly work = new Set<Promise<unknown>>();
  readonly routes: Record<string, Record<string, string>>;
  private readonly removeCreatedListener: () => void;
  constructor(
    readonly ctx: Dsh,
    readonly parent: Dsh,
    readonly runId: string,
    readonly journal: SqliteJournal,
    readonly sink: WorkflowReportSink,
    readonly world: World,
    readonly backend: NativeActorBackend,
    readonly onEvent: (event: any) => void,
    readonly onQuestion: (ask: AskState, question: string, signal: AbortSignal) => Promise<string>,
    readonly defaultRoute: Record<string, string> = {},
    routes: Record<string, Record<string, string>> = {},
  ) {
    this.routes = routes;
    this.removeCreatedListener = this.ctx.on('agent/created', ({ agent }: Dsh) => this.installAsk(agent));
  }

  async createActorSession(ref: ActorRef, persona: PersonaSpec, seed?: ActorSessionSeed): Promise<SessionRef> {
    const key = refToString(ref);
    const saved = this.journal.actorState<{ id: string }>(this.runId, key);
    const id = saved?.id ?? `dwfa-${createHash('sha256').update(`${this.runId}:${key}`).digest('hex').slice(0,32)}`;
    const route = seed?.resolvedModel ? this.parseRoute(seed.resolvedModel) : persona.model ? this.routes[persona.model] : this.defaultRoute;
    if (persona.model && !route) throw new Error(`Unresolved model ${persona.model}`);
    const actor: ActorState = { id, ref, persona, seed, route: route ?? {}, tail: Promise.resolve() };
    this.actors.set(id, actor);
    if (seed) this.backend.seeds.set(id, seed);
    this.journal.setActorState(this.runId, key, { id, ref, persona, seed, route: actor.route });
    return { id };
  }

  private parseRoute(value: string) {
    const [selection, reasoningEffort] = value.split('$');
    const slash = selection.indexOf('/');
    if (slash < 1) throw new Error('Invalid pinned model');
    return { provider: selection.slice(0, slash), model: selection.slice(slash + 1), ...(reasoningEffort ? { reasoningEffort } : {}) };
  }

  startAsk(session: SessionRef, instance: InstanceRef, message: AskMessage) {
    const actor = this.actors.get(session.id);
    if (!actor) throw new Error(`Unknown actor session ${session.id}`);
    const state: AskState = {
      actor, instance, message, controller: new AbortController(), accepted: false, cancelled: false,
      lastText: '', searchCount: 0, totalTokens: 0, ended: Promise.withResolvers<Dsh>(),
    };
    this.asks.set(refToString(instance), state);
    this.queue(state);
  }

  private queue(state: AskState) {
    const task = state.actor.tail.then(() => this.perform(state)).catch(error => {
      if (!state.cancelled) this.sink.askFailed(state.instance, new WorkflowError('DriverError', error instanceof Error ? error.message : String(error)));
    });
    state.actor.tail = task;
    this.work.add(task);
    void task.finally(() => this.work.delete(task));
  }

  private async perform(state: AskState) {
    const signal = state.controller.signal;
    signal.throwIfAborted();
    state.actor.pending = state;
    try {
      this.sink.askWaiting(state.instance, { cause: 'slot' });
      const stored = await this.ctx.sessionPersistence.stat(state.actor.id, { signal });
      if (stored) {
        await this.withCapacityRetry(() => this.ctx.subagents.sendMessage(
            this.parent,
            state.actor.id,
            [{ type: 'text', text: state.message.instructions }],
            { signal },
          ), state);
        await state.ended.promise;
        if (!state.agent) throw new Error('DSH did not publish the workflow actor before its turn started');
        await state.agent.whenIdle();
        await this.ctx.subagents.drainChildren(this.parent, [state.actor.id]);
      } else {
        const depth = resolveChildDepth(this.parent);
        const maxDepth = this.ctx.subagents.resolveMaxDepth();
        const activation: Dsh = await this.withCapacityRetry<Dsh>(() => this.ctx.subagents.startActivation({
          provider: this.backend.name,
          label: state.actor.persona.name ?? state.actor.id,
          childId: state.actor.id,
          delivery: 'caller',
          signal,
          request: {
            parent: this.parent,
            cwd: this.world.cwd,
            prompt: [{ type: 'text', text: state.message.instructions }],
            agentOptions: resolveChildAgentOptions(this.parent, state.actor.route, depth),
            ...(maxDepth === undefined ? {} : { maxDepth }),
          },
        }), state);
        state.activation = activation;
        const [terminal, result] = await Promise.all([state.ended.promise, activation.result]);
        if (result.stopReason !== 'completed') throw new Error(`Actor activation ended: ${result.stopReason}${result.diagnostic ? ` (${result.diagnostic})` : ''}`);
        await this.finishAsk(state, terminal);
      }
      if (stored) await this.finishAsk(state, state.terminal);
    } finally {
      if (state.actor.pending === state) state.actor.pending = undefined;
    }
  }

  private async withCapacityRetry<T>(operation: () => Promise<T>, state: AskState): Promise<T> {
    while (true) {
      state.controller.signal.throwIfAborted();
      try { return await operation(); }
      catch (error) {
        if ((error as Dsh)?.code !== 'ACTIVATION_LIMIT_REACHED') throw error;
        this.sink.askWaiting(state.instance, { cause: 'slot' });
        await new Promise<void>((resolve, reject) => {
          const signal = state.controller.signal;
          const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 250);
          const abort = () => { clearTimeout(timer); reject(signal.reason ?? new Error('Workflow actor cancelled')); };
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) abort();
        });
      }
    }
  }

  private async installAsk(agent: Dsh) {
    const actor = this.actors.get(agent.id);
    const state = actor?.pending;
    if (!actor || !state || state.cancelled) return;
    const scope = agent.ctx;
    state.agent = agent;
    scope.tools.restrict({ deny: forbidden });
    if (actor.persona.system) scope.systemPrompt.section({ name: 'deployment:persona-prefix', order: scope.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'), text: actor.persona.system });
    await this.ctx.workingDirectory.set(agent, this.world.cwd, state.controller.signal);
    scope.tools.register({
        name: 'submit_result', description: 'Submit the result of the current workflow task. The task identity is bound by the host.',
        parameters: { type: 'object', properties: { result: state.message.typed ? state.message.schema : {} }, required: ['result'], additionalProperties: false },
        output: { schema: { type: 'object', properties: { accepted: { type: 'boolean' } }, required: ['accepted'] }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }] },
        execute: async (args: { result: unknown }, exec: Dsh) => {
          if (!state.message.typed) throw new Error('This task expects a final text answer.');
          const violations = validate(state.message.schema as any, args.result);
          if (violations.length) {
            this.sink.askSubmitAttempted(state.instance, args.result);
            throw new Error(JSON.stringify(violations));
          }
          state.staged = { token: exec.token, value: args.result };
          exec.concludeTurn();
          return { accepted: true };
        },
      });
    scope.tools.register({
        name: 'escalate', description: 'Ask the main agent a question and wait for its answer.',
        parameters: { type: 'object', properties: { question: { type: 'string', minLength: 1, maxLength: 4000 } }, required: ['question'], additionalProperties: false },
        output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
        execute: async (args: { question: string }) => this.onQuestion(state, args.question, state.controller.signal),
      });
    scope.tools.guard((exec: Dsh) => {
        if (state.accepted || state.staged || state.committed) return 'The current workflow task has submitted its result.';
        if (/web_?search/i.test(exec.name) && state.searchCount >= (actor.persona.budget?.webSearch ?? 128)) return 'This workflow task has exhausted its WebSearch budget.';
      });
      scope.on('tools/result', (exec: Dsh, result: Dsh) => {
        if (state.staged && state.staged.token === exec.token) {
          const value = state.staged.value; state.staged = undefined;
          if (!result.isError) state.committed = { value };
        }
        if (/web_?search/i.test(exec.name)) state.searchCount += 1;
      });
      scope.on('tools/pre-execute', (exec: Dsh, next: () => unknown) => {
        if (!/^(read|glob|grep|web_search|web_fetch|submit_result|escalate|skill|read_image)$/.test(exec.name)) this.sink.askMutating(state.instance);
        this.sink.askProgress(state.instance, { turn: state.turn ?? 1, toolCalls: state.searchCount, lastTool: { name: exec.name } });
        return next();
      });
      scope.on('session/event', (_session: Dsh, event: Dsh) => {
        if (event.type === 'turn/start' && state.turn === undefined) { state.turn = event.data.turn; this.sink.askExecuting(state.instance); }
        if (event.type === 'assistant/message' && event.data.turn === state.turn) {
          const content = event.data.message?.content ?? [];
          const text = content.filter((part: Dsh) => part.type === 'text').map((part: Dsh) => part.text).join('\n');
          if (text) state.lastText = text;
          const usage = event.data.usage;
          if (usage) state.totalTokens += usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
        }
        if (event.type === 'turn/end' && event.data.turn === state.turn && state.turn !== undefined) {
          state.terminal = event.data.reason;
          state.ended.resolve(state.terminal);
        }
      });
      scope.systemPrompt.section({ name: 'workflow:task', order: 99, text: `You are ${actor.persona.name ?? 'a workflow subagent'}. Work on one task at a time in this persistent conversation. ${state.message.typed ? 'Finish by calling submit_result with the typed result.' : 'Finish with your final text answer.'} Use escalate to ask the main agent. Write for the user.` });
  }

  private async finishAsk(state: AskState, terminal: Dsh) {
    if (terminal?.kind !== 'completed') throw new Error(`Actor turn ended: ${JSON.stringify(terminal)}`);
    await this.ctx.sessionPersistence.flush();
    const observation = await this.ctx.sessionQuery.observeSession(state.actor.id, { signal: state.controller.signal, projectionMode: 'none' });
    try {
      const node = this.journal.getNode(this.runId, state.instance.siteId, state.instance.ordinal);
      if (node) this.journal.putNode({ ...node, messageBoundary: observation.events.length });
    } finally { observation[Symbol.dispose](); }
    this.sink.askStats(state.instance, { tokens: state.totalTokens, toolCalls: state.searchCount, turns: 1 });
    if (state.committed) this.sink.askSubmitAttempted(state.instance, state.committed.value);
    if (!state.cancelled && !state.accepted) this.sink.askTurnEnded(state.instance, state.lastText);
  }

  respondToSubmit(instance: InstanceRef, verdict: SubmitVerdict) {
    const state = this.asks.get(refToString(instance));
    if (!state) return;
    if (verdict.kind === 'accept') state.accepted = true;
    else if (verdict.kind === 'nudge') {
      state.message = { ...state.message, instructions: 'Submit the typed result of the previous task with submit_result. Do not repeat the work.' };
      state.turn = undefined;
      state.terminal = undefined;
      state.lastText = '';
      state.searchCount = 0;
      state.totalTokens = 0;
      state.staged = undefined;
      state.committed = undefined;
      state.ended = Promise.withResolvers<Dsh>();
      this.queue(state);
    }
  }
  cancelAsk(instance: InstanceRef) {
    const state = this.asks.get(refToString(instance));
    if (!state) return;
    state.cancelled = true; state.controller.abort();
    state.agent?.cancel({ kind: 'parent' });
    const cleanup = this.ctx.subagents.drainChildren(this.parent, [state.actor.id]).catch(() => undefined);
    this.work.add(cleanup);
    void cleanup.finally(() => this.work.delete(cleanup));
  }
  executeWorldRead(op: any, args: unknown[]) { return this.world.read(op, args); }
  executeArtifactPublish(request: any) { return this.world.publish(request); }
  emit(event: any) { this.onEvent(event); }
  dispose() {
    for (const state of this.asks.values()) if (!state.accepted) this.cancelAsk(state.instance);
    for (const actor of this.actors.values()) this.backend.seeds.delete(actor.id);
    this.removeCreatedListener();
  }
  async drained() { await Promise.allSettled([...this.work]); }
}
