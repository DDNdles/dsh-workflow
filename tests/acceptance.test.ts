import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteJournal } from '../src/journal/sqlite.js';
import { WORKFLOW_TOOL_NAMES } from '../src/host/tool-contracts.js';
import {
  createApplyHost,
  loadRealApproval,
  markSkillLoaded,
  type ApplyHost,
} from './helpers/context.js';
import { holeScript, trivialScript, waitFor } from './helpers/fixtures.js';

const hosts: ApplyHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
});

async function host(): Promise<ApplyHost> {
  const created = await createApplyHost();
  hosts.push(created);
  return created;
}

let callSequence = 0;

/** 通过真实注册面执行一个模型工具：技能门、参数校验与 applyToolBudget 全部生效。 */
async function executeTool(
  h: ApplyHost,
  name: string,
  args: unknown,
  callId = `accept-${++callSequence}`,
  signal = new AbortController().signal,
): Promise<any> {
  const tool = h.tools.registered.get(name);
  if (tool?.execute === undefined) throw new Error(`tool ${name} is not registered`);
  return await tool.execute(args, { agent: h.agent, signal, callId });
}

async function waitForRun(
  h: ApplyHost,
  runId: string,
  predicate: (snapshot: any) => boolean,
  label: string,
  timeout = 20_000,
): Promise<any> {
  return waitFor(async () => {
    const snapshot = await executeTool(h, 'GetWorkflowRun', { run_id: runId });
    return predicate(snapshot) ? snapshot : undefined;
  }, { timeout, label });
}

function noticeTexts(h: ApplyHost): string[] {
  return h.notices.map(message => String((message as any)?.content?.[0]?.text ?? ''));
}

describe('apply-ready acceptance: the registered Create tool', () => {
  it('resolves the exact live parent agent from ctx.agents for a tool call', async () => {
    const h = await host();
    markSkillLoaded(h.ctx, h.agent);
    const agents = (h.ctx as any).agents as { get(id: string): unknown };
    const spy = vi.spyOn(agents, 'get');
    // Desktop hands `execute` a tool-scope facade; the workflow driver needs the live
    // Agent (its `session.header` is what startActivation reads).
    const facade = { ...h.agent, session: { ...h.agent.session, header: undefined } };
    const execute = h.tools.registered.get('CreateWorkflow')?.execute;
    if (execute === undefined) throw new Error('CreateWorkflow is not registered');
    const created = await execute(
      { name: 'accept-live-parent', script: trivialScript({ ok: true }) },
      { agent: facade, signal: new AbortController().signal, callId: 'live-parent' },
    );
    expect(spy).toHaveBeenCalledWith(h.agent.id);
    expect(created).toMatchObject({ ok: true, status: 'backgrounded' });
    spy.mockRestore();
  });

  it('starts a background run, returns ok/status/backgroundTaskId and writes the draft', async () => {
    const h = await host();
    markSkillLoaded(h.ctx, h.agent);
    const script = trivialScript({ ok: true });
    const created = await executeTool(h, 'CreateWorkflow', { name: 'accept-create', script });
    expect(created).toMatchObject({ ok: true, status: 'backgrounded' });
    expect(created.backgroundTaskId).toMatch(/^dwfrun-/);
    expect(created.response).toContain('Do not wait');
    expect(created.causalityGraph).toBeDefined();

    const runId = created.backgroundTaskId as string;
    const done = await waitForRun(h, runId, snapshot => snapshot.status === 'completed', 'create completion');
    expect(done.result).toBe(JSON.stringify({ ok: true }, null, 2));
    expect(done).not.toHaveProperty('scriptText');
    expect(done).not.toHaveProperty('approvals');
    expect(done.scriptPath).toContain('.dsh/workflow-drafts/');
    const draft = await fs.readFile(path.join(h.cwd, done.scriptPath), 'utf8');
    expect(draft).toBe(script);
  });
});

describe('apply-ready acceptance: hole → Fill', () => {
  it('fills a real hole by site id and reports the filled state through Get', async () => {
    const h = await host();
    markSkillLoaded(h.ctx, h.agent);
    const script = [
      '// header',
      '// second line',
      'const decision = await hole<string>("pick one", "Choose a branch");',
      'return decision;',
    ].join('\n');
    const created = await executeTool(h, 'CreateWorkflow', { name: 'accept-hole', script });
    expect(created.ok, JSON.stringify(created.diagnostics)).toBe(true);
    const runId = created.backgroundTaskId as string;

    const waiting = await waitForRun(h, runId, snapshot => (snapshot.holes ?? []).some((hole: any) => hole.state === 'waiting'), 'waiting hole');
    const hole = waiting.holes.find((candidate: any) => candidate.state === 'waiting');
    expect(hole).toMatchObject({ siteId: expect.stringMatching(/^hole#/), name: 'pick one', type: 'string' });
    // 模型面 hole 仍是官方 strict 字段：UI-only 的 prompt/draftPath/line 不得泄漏。
    expect(hole).not.toHaveProperty('prompt');
    expect(hole).not.toHaveProperty('draftPath');
    expect(hole).not.toHaveProperty('line');

    // 留白通知要能兑现工具描述里的“读通知点名的草稿”：prompt、draftPath、line 全在。
    const notice = await waitFor(
      () => noticeTexts(h).find(text => text.includes(hole.siteId)),
      { label: 'hole notification' },
    );
    expect(notice).toContain('Choose a branch');
    expect(notice).toContain(waiting.scriptPath);
    expect(notice).toMatch(/(?:line\s*|:)3\b/);

    const filled = await executeTool(h, 'FillWorkflowHole', { run_id: runId, hole_id: hole.siteId, script: 'return "filled";' });
    expect(filled).toMatchObject({ ok: true, fill: { siteId: hole.siteId, name: 'pick one' } });
    expect(filled.causalityGraph).toBeDefined();

    const done = await waitForRun(h, runId, snapshot => snapshot.status === 'completed', 'filled run completion');
    expect(done.result).toBe('filled');
    expect(done.holes.find((candidate: any) => candidate.siteId === hole.siteId).state).toBe('filled');
  });
});

describe('apply-ready acceptance: Amend and Resume', () => {
  it('rejects same-byte path, starts a new run for changed bytes, and refuses to resume a superseded run', async () => {
    const h = await host();
    markSkillLoaded(h.ctx, h.agent);
    const script = holeScript('pick one', 'Choose a branch');
    const created = await executeTool(h, 'CreateWorkflow', { name: 'accept-amend', script });
    const runId = created.backgroundTaskId as string;
    const waiting = await waitForRun(h, runId, snapshot => (snapshot.holes ?? []).length > 0, 'hole for amend');
    const draftPath = waiting.scriptPath as string;

    const unchanged = await executeTool(h, 'AmendWorkflow', { run_id: runId, path: draftPath });
    expect(unchanged.ok).toBe(false);
    expect(unchanged.response).toContain('script_unchanged');

    await fs.writeFile(path.join(h.cwd, draftPath), `${script}\n// revised\n`, 'utf8');
    const amended = await executeTool(h, 'AmendWorkflow', { run_id: runId, path: draftPath });
    expect(amended).toMatchObject({ ok: true, status: 'backgrounded' });
    expect(amended.backgroundTaskId).not.toBe(runId);
    expect(amended.causalityGraph).toBeDefined();
    const successor = amended.backgroundTaskId as string;

    const superseded = await waitForRun(
      h, runId,
      snapshot => snapshot.status === 'stopped' && snapshot.stopReason === 'superseded',
      'superseded predecessor',
    );
    expect(superseded.supersededBy).toBe(successor);
    await expect(executeTool(h, 'ResumeWorkflowRun', { run_id: runId })).rejects.toThrow(/superseded/);
  });
});

describe('apply-ready acceptance: Save and Eval', () => {
  it('saves from script_path and reports the path plus overwritten on the second write', async () => {
    const h = await host();
    markSkillLoaded(h.ctx, h.agent);
    const body = trivialScript('saved-from-file');
    await fs.writeFile(path.join(h.cwd, 'save-body.ts'), body, 'utf8');
    const saved = await executeTool(h, 'SaveWorkflow', {
      name: 'accept-saved', description: 'acceptance fixture', scope: 'project', script_path: 'save-body.ts',
    });
    expect(saved.ok).toBe(true);
    expect(saved.path).toContain(path.join('.dsh', 'workflows', 'accept-saved.dwf.ts'));
    expect(saved.overwritten).toBeUndefined();
    const text = await fs.readFile(path.join(h.cwd, '.dsh', 'workflows', 'accept-saved.dwf.ts'), 'utf8');
    expect(text).toContain(body);

    const again = await executeTool(h, 'SaveWorkflow', {
      name: 'accept-saved', description: 'acceptance fixture', scope: 'project', script_path: 'save-body.ts',
    });
    expect(again.ok).toBe(true);
    expect(again.overwritten).toBe(true);
  });

  it('runs code with a wall clock and returns logs plus durationMs', async () => {
    const h = await host();
    markSkillLoaded(h.ctx, h.agent);
    const result = await executeTool(h, 'EvalWorkflowSnippet', { code: 'log("hello"); return 7;', timeoutMs: 5_000 });
    expect(result.ok, result.response).toBe(true);
    expect(result.logs).toEqual(['hello']);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.response).toContain('7');
  });
});

describe('apply-ready acceptance: the model-facing surface', () => {
  it('exposes exactly the ten tools, no UI-only tools, and skill-bearing descriptions', async () => {
    const h = await host();
    expect(h.fiber.state).toBe(2);
    expect(h.ctx.get('dshWorkflow')).toBeTruthy();
    expect((h.gateway as any).claimsEndpoint('dshWorkflow/call')).toBe(true);
    expect((h.gateway as any).claimsEndpoint('dshWorkflow/stop')).toBe(true);
    expect([...h.tools.registered.keys()].sort()).toEqual([...WORKFLOW_TOOL_NAMES].sort());
    expect(h.tools.registered.has('StopWorkflowRun')).toBe(false);
    expect(h.tools.registered.has('GetWorkflowRunRoster')).toBe(false);
    for (const [name, tool] of h.tools.registered) {
      expect(tool.description, name).toContain('dynamic-workflows');
    }
  });
});

describe('apply-ready acceptance: output budgets on the registered execute', () => {
  it('marks Get truncated at 400k and List truncated at 24k', async () => {
    const h = await host();
    const journal = new SqliteJournal(path.join(h.home, 'dsh-workflow', 'journal.sqlite'));
    try {
      journal.createRun({
        runId: 'seed-big', parentSessionId: h.agent.id, cwd: h.cwd, name: 'big result',
        caps: { maxConcurrency: 1 }, spentTokens: 0, status: 'completed',
        scriptText: 'return 1;', result: 'x'.repeat(500_000),
      });
      for (let index = 0; index < 50; index += 1) {
        journal.createRun({
          runId: `seed-${index}-${'r'.repeat(120)}`,
          parentSessionId: h.agent.id, cwd: h.cwd, name: '工'.repeat(80),
          caps: { maxConcurrency: 1 }, spentTokens: 0, status: 'completed', scriptText: 'return 1;',
        });
      }
    } finally {
      journal.close();
    }

    const get = await executeTool(h, 'GetWorkflowRun', { run_id: 'seed-big' });
    expect(get.result.length).toBe(500_000);
    expect(get.truncated).toBe(true);

    const list = await executeTool(h, 'ListWorkflowRuns', { limit: 50 });
    expect(list.runs).toHaveLength(50);
    expect(list.runs[0].runId).toBeTypeOf('string');
    expect(list.truncated).toBe(true);
  });
});

// ————————————————————————————— 真实 ctx.approval 的验收边界 —————————————————————————————
//
// `@deepseek-ai/dsh-user-approval` 不在仓库依赖中。包可解析时组合真实 ApprovalService
// 驱动一次 waterfall；不可解析时显式 skip，并把“真实 ctx.approval 未验收”写进测试名。

const realApproval = await loadRealApproval();

if (realApproval === undefined) {
  it.skip('真实 ctx.approval 未验收：@deepseek-ai/dsh-user-approval 不可解析，createApplyHost 只验证插件侧 ApprovalPort 契约', () => {});
} else {
  it('drives the real ApprovalService waterfall through ctx.approval.request', async () => {
    const { Context } = await import('@deepseek-ai/cordis');
    const ctx: any = new Context();
    const appended: { type: string; data: unknown }[] = [];
    const session = { append: (type: string, data: unknown) => { appended.push({ type, data }); } };
    ctx.provide('sessionProjections', {
      register: async () => ({ stateOf: () => ({ policy: null, turnOpen: true }) }),
    });
    ctx.provide('systemPrompt', { context: () => () => {}, getContextOrder: () => 0 });
    const fiber = ctx.plugin(realApproval.ApprovalService, { policy: 'ask' });
    await fiber;
    ctx.on('approval/request', async (request: any, next: any) => (
      request?.toolName === 'CreateWorkflow' ? 'allowed-once' : next()
    ));
    const outcome = await ctx.approval.request({
      agent: { session }, toolName: 'CreateWorkflow', callId: 'real-1', signal: new AbortController().signal,
    });
    expect(outcome).toBe('allowed-once');
    expect(appended.map(entry => entry.type)).toEqual(['approval/asked', 'approval/decided']);
    await fiber.dispose();
  });

  it('runs the plugin’s own Save approval through the real ApprovalService', async () => {
    const h = await createApplyHost({ realApproval });
    hosts.push(h);
    markSkillLoaded(h.ctx, h.agent);
    const asked: string[] = [];
    // 插件在 apply 里先挂了投影监听（无面板订阅者时 next()），这里才是真正的应答者。
    (h.ctx as any).on('approval/request', async (request: any) => {
      asked.push(String(request?.toolName));
      return 'allowed-once';
    });
    const saved = await executeTool(h, 'SaveWorkflow', {
      name: 'real-approval-save', description: 'real approval fixture', scope: 'project',
      script: trivialScript('real-approval-save'),
    });
    expect(saved.ok, saved.response).toBe(true);
    expect(saved.path).toContain('real-approval-save.dwf.ts');
    expect(asked).toEqual(['SaveWorkflow']);
  });

  it('rejects and cancels plugin approvals fail-closed through the real ApprovalService', async () => {
    const h = await createApplyHost({ realApproval });
    hosts.push(h);
    markSkillLoaded(h.ctx, h.agent);
    let mode: 'rejected' | 'wait' = 'rejected';
    (h.ctx as any).on('approval/request', async (request: any) => {
      if (mode === 'rejected') return 'rejected';
      return await new Promise<string>(resolve => {
        request.signal.addEventListener('abort', () => resolve('cancelled'), { once: true });
      });
    });

    await expect(executeTool(h, 'SaveWorkflow', {
      name: 'real-reject-save', description: 'reject fixture', scope: 'project',
      script: trivialScript('real-reject-save'),
    })).rejects.toThrow('Workflow declined by the user');

    mode = 'wait';
    const controller = new AbortController();
    const pending = executeTool(h, 'CreateWorkflow', {
      name: 'real-cancel-create', script: trivialScript('real-cancel-create'),
    }, 'accept-cancel', controller.signal);
    controller.abort(new Error('operator cancelled'));
    await expect(pending).rejects.toThrow();
  });
}
