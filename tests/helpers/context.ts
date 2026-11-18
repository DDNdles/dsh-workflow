import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import { Context } from '@deepseek-ai/cordis';
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry';
import { TypertGatewayService } from '@deepseek-ai/dsh-api-gateway';
import { WorkflowService } from '../../src/host/service.js';
import type { ApprovalPort, ApprovalPortRequest, HostApprovalOutcome } from '../../src/host/service-api.js';
import { assertSupportedJsonSchema, createTempWorkspace, waitFor, type TempWorkspace } from './fixtures.js';

export { assertSupportedJsonSchema };

/** dsh-user-approval 的四个结果 + 宿主可选的 session 扩展（service-api 的 ApprovalOutcome）。 */
export type TestApprovalOutcome = 'allowed-once' | 'allowed-session' | 'rejected' | 'cancelled' | 'unavailable';

export interface ApprovalRequestRecord extends ApprovalPortRequest {
  agent: any;
  toolName: string;
  callId?: string;
  reason?: string;
  signal: AbortSignal;
}

interface PendingApprovalAnswer {
  request: ApprovalRequestRecord;
  resolve: (outcome: TestApprovalOutcome) => void;
  reject: (error: unknown) => void;
}

/**
 * 假 ctx.approval：记录每一次 request，按队列/默认值回答。`available=false` 时 service 走
 * UI RPC 的内存 approvals Map（approve 端点）。
 *
 * `manual=true` 时 request 不立即回答：测试先拿到记录，再走
 * `presentApprovalRequest`/`approve` 的宿主桥接，最后用 `settle()` 结算端口——真实
 * dsh 的 waterfall 正是这种「请求挂起、answerer 稍后作答」的形状。
 */
export class FakeApproval {
  availableFlag = true;
  manual = false;
  outcome: TestApprovalOutcome = 'allowed-once';
  outcomes: TestApprovalOutcome[] = [];
  readonly requests: ApprovalRequestRecord[] = [];
  readonly pending: PendingApprovalAnswer[] = [];
  available(): boolean { return this.availableFlag; }
  request(request: ApprovalPortRequest): Promise<TestApprovalOutcome> {
    const record = request as ApprovalRequestRecord;
    this.requests.push(record);
    if (!this.manual) {
      const outcome = this.outcomes.shift() ?? this.outcome;
      return Promise.resolve(outcome);
    }
    return new Promise<TestApprovalOutcome>((resolve, reject) => {
      this.pending.push({ request: record, resolve, reject });
    });
  }
  /** 结算最早一条挂起的端口请求（manual 模式）。 */
  settle(outcome: TestApprovalOutcome = this.outcome): ApprovalRequestRecord {
    const next = this.pending.shift();
    if (next === undefined) throw new Error('FakeApproval.settle() called without a pending request');
    next.resolve(outcome);
    return next.request;
  }
  settleAll(outcome: TestApprovalOutcome): void {
    for (const entry of this.pending.splice(0)) entry.resolve(outcome);
  }
  /** 端口形状，直接交给 service.setApprovalPort。 */
  port(): ApprovalPort {
    return { available: () => this.available(), request: request => this.request(request) };
  }
  reset(): void {
    this.requests.length = 0;
    this.outcomes.length = 0;
    this.outcome = 'allowed-once';
    this.availableFlag = true;
    this.manual = false;
    this.pending.length = 0;
  }
}

export interface FakeToolDefinition {
  name: string;
  description?: string;
  parameters?: unknown;
  output?: { schema?: unknown; render?: (args: unknown, value: unknown) => unknown };
  execute?: (args: any, exec: any) => unknown;
}

/**
 * 严格假 dsh-tools：register 同名抛错、output.schema 走 assertSupportedJsonSchema 复刻；
 * restrict 对未注册的全局工具名抛错（官方 dsh-tools/lib/index.js:453-467 的行为）。
 */
export class FakeToolRegistry {
  readonly registered = new Map<string, FakeToolDefinition>();
  readonly globalNames: Set<string>;
  readonly restrictions: { deny?: string[]; allow?: string[] }[] = [];
  readonly guards: ((exec: any) => string | void)[] = [];
  readonly registrations: string[] = [];

  constructor(globalNames: Iterable<string>) {
    this.globalNames = new Set(globalNames);
  }

  register(definition: FakeToolDefinition): () => void {
    if (!definition || typeof definition.name !== 'string') throw new Error('tools.register() requires a name');
    if (this.registered.has(definition.name)) throw new Error(`tool "${definition.name}" is already registered in this scope`);
    if (definition.output === undefined || typeof definition.output.render !== 'function') {
      throw new Error(`tool "${definition.name}" must declare output { schema, render }`);
    }
    assertSupportedJsonSchema(definition.output.schema);
    this.registered.set(definition.name, definition);
    this.registrations.push(definition.name);
    return () => {
      const current = this.registered.get(definition.name);
      if (current === definition) this.registered.delete(definition.name);
    };
  }

  view(_scope: unknown): { restrictableNames: Set<string> } {
    return { restrictableNames: new Set(this.globalNames) };
  }

  get(name: string, _scope?: unknown): FakeToolDefinition | undefined {
    return this.registered.get(name);
  }

  restrict(filter: { deny?: string[]; allow?: string[] }, scope?: unknown): () => void {
    if (filter.deny === undefined && filter.allow === undefined) throw new Error('tools.restrict({}) is a no-op');
    const known = this.view(scope).restrictableNames;
    const unknown = [...(filter.allow ?? []), ...(filter.deny ?? [])].filter(name => !known.has(name));
    if (unknown.length > 0) {
      throw new Error(`tools.restrict() names unknown global tool${unknown.length > 1 ? 's' : ''} ${unknown.map(name => `"${name}"`).join(', ')}; known global tools: ${[...known].sort().join(', ')}`);
    }
    this.restrictions.push({ ...(filter.allow === undefined ? {} : { allow: [...filter.allow] }), ...(filter.deny === undefined ? {} : { deny: [...filter.deny] }) });
    return () => { /* restrictions are inspectable state only */ };
  }

  guard(predicate: (exec: any) => string | void): () => void {
    this.guards.push(predicate);
    return () => {
      const index = this.guards.indexOf(predicate);
      if (index >= 0) this.guards.splice(index, 1);
    };
  }

  denied(): string[] {
    return this.restrictions.flatMap(restriction => restriction.deny ?? []);
  }
}

/** 假 agent.ctx 上的工具面：每个 actor 一个 scope，共享全局名字表。 */
export class FakeScopeTools extends FakeToolRegistry {
  constructor(globalNames: Iterable<string>) { super(globalNames); }
}

export interface FakeAgentRecord {
  agent: any;
  emitter: EventEmitter;
  tools: FakeScopeTools;
  prompt: string;
  turns: number;
  disposed: boolean;
}

export interface FakeSubagentsOptions {
  /** true：同一 childId 的第二次 sendMessage 复用常驻 agent，不再发 agent/created。 */
  persistent?: boolean;
  /** 每次 turn 的钩子；默认只发 turn/start → assistant/message → turn/end。 */
  onTurn?: (record: FakeAgentRecord, turn: number) => void | Promise<void>;
}

/**
 * 假 ctx.subagents：startActivation 建 agent 并发 agent/created；sendMessage 在 persistent
 * 模式下复用 agent（不再发 agent/created），否则也建新 agent。turn 事件由 scheduleTurn 发出。
 */
export class FakeSubagents {
  readonly records = new Map<string, FakeAgentRecord>();
  readonly activations: { dispose: () => Promise<void>; disposed: boolean }[] = [];
  readonly prompts: string[] = [];
  readonly disposedIds: string[] = [];
  readonly turnErrors: unknown[] = [];
  readonly options: FakeSubagentsOptions;

  constructor(readonly ctx: Context, options: FakeSubagentsOptions = {}) {
    this.options = options;
  }

  registerProvider(): () => void { return () => {}; }
  resolveMaxDepth(): number { return 2; }
  async drainChildren(): Promise<void> {}

  async startActivation(request: any): Promise<any> {
    const prompt = request?.request?.prompt?.[0]?.text ?? '';
    const record = this.ensureRecord(String(request.childId), prompt);
    const activation = {
      disposed: false,
      dispose: async () => { activation.disposed = true; record.disposed = true; this.disposedIds.push(record.agent.id); },
    };
    this.activations.push(activation);
    this.ctx.emit('agent/created', { agent: record.agent } as never);
    this.scheduleTurn(record);
    return activation;
  }

  async sendMessage(_parent: any, id: string, parts: any[], _options?: any): Promise<void> {
    const text = Array.isArray(parts) ? parts.map(part => part?.text ?? '').join('\n') : '';
    const existing = this.records.get(id);
    const record = existing ?? this.ensureRecord(id, text);
    record.prompt = text;
    this.prompts.push(text);
    if (existing === undefined || this.options.persistent !== true) {
      this.ctx.emit('agent/created', { agent: record.agent } as never);
    }
    this.scheduleTurn(record);
  }

  private ensureRecord(id: string, prompt: string): FakeAgentRecord {
    const existing = this.records.get(id);
    if (existing) return existing;
    const emitter = new EventEmitter();
    const tools = new FakeScopeTools(this.ctx.get('tools')?.globalNames ?? []);
    const record: FakeAgentRecord = {
      agent: {
        id,
        session: { id, header: { cwd: this.ctx.get('workingDirectory')?.defaultDirectory ?? process.cwd() } },
        ctx: {
          tools,
          systemPrompt: { section() {}, getSectionOrder() { return 0; } },
          on: (event: string, listener: (...args: any[]) => void) => { emitter.on(event, listener); return () => emitter.off(event, listener); },
          emit: (event: string, ...args: any[]) => emitter.emit(event, ...args),
        },
        whenIdle: async () => {},
        cancel() {},
        concludeTurn() {},
        followup() {},
      },
      emitter,
      tools,
      prompt,
      turns: 0,
      disposed: false,
    };
    this.records.set(id, record);
    return record;
  }

  /** 一次 turn 的默认剧本；测试可在 onTurn 里替换（例如先提交 typed result）。 */
  private scheduleTurn(record: FakeAgentRecord): void {
    setTimeout(() => {
      if (record.disposed) return;
      void this.playTurn(record).catch(error => {
        this.turnErrors.push(error);
        console.error('[FakeSubagents] turn failed:', error);
      });
    }, 5);
  }

  private async playTurn(record: FakeAgentRecord): Promise<void> {
    // installAsk 是异步的：等它把 escalate/监听装好再发 turn 事件，否则 turn/end 会丢。
    await waitFor(() => record.tools.registered.has('escalate'), { timeout: 5_000, label: 'actor tool installation' });
    record.turns += 1;
    const turn = record.turns;
    record.agent.ctx.emit('session/event', record.agent.session, { type: 'turn/start', data: { turn } });
    if (this.options.onTurn) {
      await this.options.onTurn(record, turn);
    } else {
      record.agent.ctx.emit('session/event', record.agent.session, {
        type: 'assistant/message',
        data: { turn, message: { content: [{ type: 'text', text: 'done' }] }, usage: { totalTokens: 10 } },
      });
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } });
    }
  }
}

export interface TestHostOptions {
  tools?: { names?: string[] };
  approval?: { available?: boolean; outcome?: TestApprovalOutcome; outcomes?: TestApprovalOutcome[]; manual?: boolean };
  persistentAgent?: boolean;
  agentId?: string;
  /** 额外会话（per-owner reconcile 等跨 owner 测试用）；同 id 的 agent 会共享 cwd。 */
  agents?: string[];
  cwd?: string;
  home?: string;
  /** 预置的模型目录；默认一个 provider/model，用于 defaultRoute。 */
  llm?: { providerId?: string; modelId?: string; models?: { id: string; name?: string }[] };
  subagents?: FakeSubagentsOptions;
  /** 复用同一个临时工作区（跨会话/冷启动测试）。 */
  workspace?: TempWorkspace;
  /**
   * 用真实 `@deepseek-ai/dsh-user-approval` 的 ApprovalService 替换假 ctx.approval。
   * 传 `loadRealApproval()` 的返回值；只在该包可解析时使用（否则调用方显式 skip）。
   */
  realApproval?: { ApprovalService: any };
}

/** createTestHost / createApplyHost 共用的 Context 组装结果（不含 WorkflowService）。 */
export interface TestContextServices {
  ctx: Context;
  agent: any;
  agents: Map<string, any>;
  approval: FakeApproval;
  tools: FakeToolRegistry;
  subagents: FakeSubagents;
  workspace: TempWorkspace;
  cwd: string;
  home: string;
  notices: unknown[];
}

export interface TestHost extends TestContextServices {
  service: WorkflowService;
  dispose(): Promise<void>;
}

/** 组装 Cordis Context 与全部假 dsh 服务；不构造 WorkflowService（apply 会自己建一个）。 */
export async function buildTestContext(options: TestHostOptions = {}): Promise<TestContextServices> {
  const workspace = options.workspace ?? await createTempWorkspace();
  const cwd = options.cwd ?? workspace.cwd;
  const home = options.home ?? workspace.home;
  const agentId = options.agentId ?? `session-${Math.random().toString(36).slice(2, 10)}`;
  const notices: unknown[] = [];

  const ctx = new Context();
  const tools = new FakeToolRegistry(options.tools?.names ?? DEFAULT_GLOBAL_TOOL_NAMES);
  const approval = new FakeApproval();
  if (options.approval?.available !== undefined) approval.availableFlag = options.approval.available;
  if (options.approval?.outcome !== undefined) approval.outcome = options.approval.outcome;
  if (options.approval?.outcomes !== undefined) approval.outcomes = [...options.approval.outcomes];
  if (options.approval?.manual !== undefined) approval.manual = options.approval.manual;

  const providerId = options.llm?.providerId ?? 'test';
  const modelId = options.llm?.modelId ?? 'model';
  const modelList = options.llm?.models ?? [{ id: modelId, name: 'Model' }];

  const agent = {
    id: agentId,
    session: { id: agentId, header: { cwd } },
    options: { provider: providerId, model: modelId },
    followup(message: unknown) { notices.push(message); },
    whenIdle: async () => {},
    cancel() {},
  };

  const agents = new Map<string, any>([[agentId, agent]]);
  for (const extra of options.agents ?? []) {
    if (extra === agentId) continue;
    agents.set(extra, {
      id: extra,
      session: { id: extra, header: { cwd } },
      options: { provider: providerId, model: modelId },
      followup(message: unknown) { notices.push(message); },
      whenIdle: async () => {},
      cancel() {},
    });
  }
  const transcripts = new Map<string, any[]>();
  const workingDirectory = {
    defaultDirectory: cwd,
    get(target?: any) { return target?.session?.header?.cwd ?? cwd; },
    async ensure(_parent?: any) { return cwd; },
    async set(_agent: any, directory: string) { workingDirectory.defaultDirectory = directory; },
  };

  const subagents = new FakeSubagents(ctx, { persistent: options.persistentAgent === true, ...(options.subagents ?? {}) });

  ctx.provide('agents', { get: (id: string) => agents.get(id), list: () => [...agents.values()] });
  ctx.provide('llm', {
    listProviders: () => [{ id: providerId, name: 'Test provider' }],
    listModels: async () => modelList,
  });
  ctx.provide('workingDirectory', workingDirectory);
  ctx.provide('tools', tools);
  ctx.provide('skills', { register: () => () => {} });
  ctx.provide('commands', { register: () => () => {}, find: () => undefined });
  if (options.realApproval === undefined) {
    ctx.provide('approval', approval);
  } else {
    // 真实 ApprovalService 的审计面：每条 asked/decided 都落到 session.append；策略状态从
    // sessionProjections 读。两者在真 dsh 会话里都存在，这里只补最小可用的投影。
    for (const record of agents.values()) record.session.append = () => {};
    ctx.provide('sessionProjections', {
      register: async () => ({ stateOf: () => ({ policy: null, turnOpen: true }) }),
    });
    ctx.provide('systemPrompt', { context: () => () => {}, getContextOrder: () => 0 });
    await ctx.plugin(options.realApproval.ApprovalService, { policy: 'ask' });
  }
  ctx.provide('subagents', subagents);
  ctx.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
  // DshDriver 读这个宿主可调窗口；插件作用域的 Context 对未 provide 的属性会抛错。
  ctx.provide('workflowStallAfterMs', 20 * 60 * 1000);
  ctx.provide('sessionPersistence', {
    async stat(id: string) { return subagents.records.has(id) && options.persistentAgent === true ? { id } : undefined; },
    async flush() {},
  });
  ctx.provide('sessionQuery', {
    async observeSession(id: string) {
      return { events: transcripts.get(id) ?? [], [Symbol.dispose]() {} };
    },
  });
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access' }) });
  ctx.provide('sandbox', { confine: async (argv: string[]) => ({ argv }) });
  ctx.provide('fs', {
    async resolve(target: string) { return target; },
    async readBytes(target: string, _signal: AbortSignal | undefined, maxBytes: number) {
      const stat = await fs.stat(target);
      if (typeof maxBytes === 'number' && stat.size > maxBytes) {
        throw Object.assign(new Error(`file is ${stat.size} bytes, over ${maxBytes}`), { code: 'FS_TOO_LARGE' });
      }
      return new Uint8Array(await fs.readFile(target));
    },
    async readText(target: string) { return fs.readFile(target, 'utf8'); },
    async stat(target: string) { return fs.stat(target); },
    async writeFile(target: string, data: string | Uint8Array) { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, data); },
  });
  ctx.provide('subprocess', {
    async resolveExecutable(command: string) { return command === 'node' ? process.execPath : command; },
    spawn(request: { argv: string[]; cwd: string; signal?: AbortSignal; graceMs?: number }) {
      const child = spawn(request.argv[0]!, request.argv.slice(1), { cwd: request.cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (exitCode, signal) => resolve({ exitCode, signal }));
      });
      const abort = () => { child.kill(); };
      request.signal?.addEventListener('abort', abort, { once: true });
      return {
        stdout: child.stdout,
        stderr: child.stderr,
        done,
        waitForExit: () => done,
        terminate: () => { child.kill(); },
      };
    },
  });
  ctx.provide('ptcRuntime', {
    resolve(spec: unknown) { return spec; },
    async run(spec: any) {
      const names = (spec.bindings ?? []).map((binding: any) => binding.global);
      const values = (spec.bindings ?? []).map((binding: any) => binding.functions);
      const execute = vm.compileFunction(`return (async()=>{${spec.program}})();`, names, { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
      const value = await execute(...values);
      return { value };
    },
  });

  return { ctx, agent, agents, approval, tools, subagents, workspace, cwd, home, notices };
}

/**
 * 组装一个可跑真实 WorkflowService 的 Cordis Context：
 * - 严格假 dsh-tools（register/restrict/schema 校验）；
 * - 假 ctx.approval（记录请求，按配置回答）并挂到 service 的 ApprovalPort；
 * - 假 ctx.subagents（持久/非持久 agent、activation dispose、turn 事件）；
 * - 可执行的 ptcRuntime（vm 跑 guest program）、node:fs 文件面、node:child_process 子进程面。
 */
export async function createTestHost(options: TestHostOptions = {}): Promise<TestHost> {
  const base = await buildTestContext(options);
  const service = new WorkflowService(base.ctx, base.home);
  service.setApprovalPort(base.approval.port());

  let disposed = false;
  return {
    ...base,
    service,
    async dispose() {
      if (disposed) return;
      disposed = true;
      try { await service.close(); } catch { /* already closed */ }
      await base.ctx.fiber.dispose();
      if (options.workspace === undefined) await base.workspace.cleanup();
    },
  };
}

/** `createApplyHost` 的返回：插件自己创建的 WorkflowService 在 `ctx` 的 effect 里。 */
export interface ApplyHost extends TestContextServices {
  fiber: any;
  gateway: TypertGatewayService;
  plugin: any;
  dispose(): Promise<void>;
}

/**
 * 走真实 `src/host/index.ts` 的 apply：先组装假 dsh 服务，再补 TypertRegistry 与
 * TypertGatewayService（apply 的 inject 需要 `typertGateway`），最后 `ctx.plugin` 激活插件。
 *
 * 与 createTestHost 的区别：WorkflowService 由插件在 apply 里创建，测试不再另建一个，
 * 因此同一个 journal.sqlite 只有一个持有者。工具调用通过 `tools.registered.get(name)
 * .execute` 进入真实注册面（含技能门与 applyToolBudget）。
 */
export async function createApplyHost(options: TestHostOptions = {}): Promise<ApplyHost> {
  const base = await buildTestContext(options);
  new TypertRegistry(base.ctx);
  const gateway = new TypertGatewayService(base.ctx, {
    websocketHeartbeatIntervalMs: 2000,
    streamInboxBytes: 262144,
    websocketCompression: 'deflate',
  });
  const plugin = await import('../../src/host/index.js');
  const fiber = base.ctx.plugin(plugin, { dataDir: base.home });
  await fiber;
  if (fiber.state !== 2) throw new Error(`dsh-workflow entry did not activate (fiber state ${String(fiber.state)})`);

  let disposed = false;
  return {
    ...base,
    fiber,
    gateway,
    plugin,
    async dispose() {
      if (disposed) return;
      disposed = true;
      try { await fiber.dispose(); } catch { /* already disposed */ }
      if (options.workspace === undefined) await base.workspace.cleanup();
    },
  };
}

/** 模拟 Skill 工具成功加载 dynamic-workflows：插件据此打开本会话的技能门。 */
export function markSkillLoaded(ctx: Context, agent: any): void {
  ctx.emit('tools/result', {
    name: 'skill',
    arguments: { name: 'dynamic-workflows' },
    agent,
  } as never, { isError: false } as never);
}

/**
 * 动态探测真实 `@deepseek-ai/dsh-user-approval`。仓库不声明这个依赖；包可解析时
 * acceptance 用它组合真实 ApprovalService，否则显式 skip 并标注“真实 ctx.approval 未验收”。
 * 检出的 dsh 源码里带着真实包，所以再按 file URL 兜底一次：只有源码缺席才允许 skip；
 * 文件在、却加载失败，是测试环境的错，必须炸。
 */
export async function loadRealApproval(): Promise<any | undefined> {
  const specifier = ['@deepseek-ai', 'dsh-user-approval'].join('/');
  try {
    return await import(/* @vite-ignore */ specifier);
  } catch {
    const url = new URL('../../.research/dsh/dsh/node_modules/@deepseek-ai/dsh-user-approval/lib/index.js', import.meta.url);
    try {
      const module = await import(/* @vite-ignore */ url.href);
      return typeof module.ApprovalService === 'function' ? module : undefined;
    } catch (error) {
      try { await fs.access(url); } catch { return undefined; }
      throw error;
    }
  }
}

/** 官方 dsh 组合里真实存在的全局工具名（restrict 的 restrictableNames 的测试近似）。 */
export const DEFAULT_GLOBAL_TOOL_NAMES = [
  'read', 'read_image', 'glob', 'grep', 'bash', 'pwsh', 'write', 'edit', 'patch',
  'web_search', 'web_fetch', 'skill', 'subagent', 'subagent_fork', 'ask_user_question',
  'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'ReadTopicResource',
  'workflow', 'spawn_teammate', 'schedule_create',
  'CreateWorkflow', 'AmendWorkflow', 'FillWorkflowHole', 'SaveWorkflow', 'EvalWorkflowSnippet',
  'ResumeWorkflowRun', 'ResolveWorkflowQuestion', 'GetWorkflowRun', 'ListWorkflowRuns',
  'ListSavedWorkflows', 'StopWorkflowRun', 'GetWorkflowRunRoster', 'submit_result', 'escalate',
];

/** 宿主审批桥接的测试面：真实实现由 service-api 的 WorkflowHostService 冻结。 */
export interface HostApprovalBridge {
  presentApprovalRequest(request: unknown): Promise<HostApprovalOutcome>;
  hasPanelSubscribers(): boolean;
}

/**
 * 取 service 的宿主审批桥接；缺失时抛出明确错误（而不是把契约漂移伪装成通过）。
 */
export function approvalBridge(service: WorkflowService): HostApprovalBridge {
  const candidate = service as unknown as Partial<HostApprovalBridge>;
  if (typeof candidate.presentApprovalRequest !== 'function' || typeof candidate.hasPanelSubscribers !== 'function') {
    throw new Error('WorkflowService is missing the host approval bridge (presentApprovalRequest/hasPanelSubscribers)');
  }
  return candidate as HostApprovalBridge;
}

/** 等到 service 的 approvals Map 里出现一条 UI 审批，返回它的 id。 */
export async function waitForApproval(service: WorkflowService, owner: string, timeout = 5_000): Promise<string> {
  const id = await waitFor(() => {
    const first = [...(service.approvals as Map<string, { owner: string; id: string }>).values()].find(approval => approval.owner === owner);
    return first === undefined ? undefined : first.id;
  }, { timeout, label: 'workflow approval' });
  if (id === undefined) throw new Error('waitForApproval resolved without an approval id');
  return id;
}

/** 等到 journal 里某条 run 达到目标状态。 */
export async function waitForRunStatus(service: WorkflowService, runId: string, status: string, timeout = 10_000): Promise<void> {
  await waitFor(() => service.journal.getRun(runId)?.status === status, { timeout, label: `run ${runId} ${status}` });
}

/** 从 fake subagents 的 agent.ctx 上取出某工具定义。 */
export function scopeTool(record: FakeAgentRecord, name: string): FakeToolDefinition | undefined {
  return record.tools.registered.get(name);
}
