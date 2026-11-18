import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteJournal } from '../src/journal/sqlite.js';
import { DshDriver, NativeActorBackend, ESCALATION_BUDGET_EXHAUSTED } from '../src/driver/dsh.js';
import { World } from '../src/driver/world.js';
import { needsApproval } from '../src/host/approval-policy.js';
import { compile } from '../src/core/compile.js';
import { dispatch } from '../src/host/dispatch.js';
import { deriveLabel, summarize } from '../src/host/snapshot.js';
import { collectSites, createWorkflowProgram, type RunRecord } from '@zcode/dynamic-workflow';
import {
  approvalBridge,
  createTestHost,
  scopeTool,
  waitForApproval,
  waitForRunStatus,
  type TestHost,
} from './helpers/context.js';
import {
  badScript,
  chartScript,
  createTempWorkspace,
  deferred,
  exists,
  holeScript,
  listFiles,
  readText,
  trivialScript,
  waitFor,
  worldRunScript,
  writeText,
} from './helpers/fixtures.js';

const hosts: TestHost[] = [];
const workspaces: Awaited<ReturnType<typeof createTempWorkspace>>[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
  for (const workspace of workspaces.splice(0)) await workspace.cleanup();
});

async function host(options?: Parameters<typeof createTestHost>[0]): Promise<TestHost> {
  const created = await createTestHost(options);
  hosts.push(created);
  return created;
}

/** 多会话/冷启动测试共用的工作区；由 afterEach 统一清理。 */
async function sharedWorkspace() {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  return workspace;
}

function runOf(host: TestHost, runId: string) {
  const run = host.service.journal.getRun(runId);
  if (!run) throw new Error(`run ${runId} missing`);
  return run;
}

async function waitForHole(host: TestHost, runId: string) {
  const found = await waitFor(async () => {
    const snapshot = await host.service.toolSnapshot(host.agent, runId);
    const hole = snapshot.holes?.find(candidate => candidate.state === 'waiting');
    return hole ? { snapshot, hole } : undefined;
  }, { timeout: 10_000, label: 'waiting hole' });
  if (found === undefined) throw new Error('waiting hole disappeared');
  return found;
}

describe('Create end to end', () => {
  it('writes the draft before compiling and returns diagnostics with a stable code', async () => {
    const h = await host();
    const result = await h.service.create(h.agent, { name: 'broken', script: badScript() }, new AbortController().signal);
    expect(result.ok).toBe(false);
    expect(result.status).toBeUndefined();
    expect(result.backgroundTaskId).toBeUndefined();
    expect(result.diagnostics.length).toBeGreaterThan(0);
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic).toEqual(expect.objectContaining({
        code: expect.any(Number), line: expect.any(Number), column: expect.any(Number), message: expect.any(String),
      }));
    }
    expect(result.response).toMatch(/errors/i);
    // 草稿必须在编译之前写：编不过也点名一个真实存在的文件。
    const drafts = await listFiles(path.join(h.cwd, '.dsh', 'workflow-drafts'), '.ts');
    expect(drafts.length).toBe(1);
    expect(await exists(drafts[0]!)).toBe(true);
    expect(result.response).toContain(path.relative(h.cwd, drafts[0]!).split(path.sep).join('/'));
    // 编不过不启动任何 run。
    expect(h.service.journal.listRuns()).toHaveLength(0);
    // 官方自修回路：编辑草稿，再用 path 提交。
    await fs.writeFile(drafts[0]!, trivialScript('fixed'));
    const fixed = await h.service.create(h.agent, { name: 'fixed', path: drafts[0]! }, new AbortController().signal);
    expect(fixed.ok).toBe(true);
    expect(fixed.status).toBe('backgrounded');
    expect(fixed.backgroundTaskId).toMatch(/^dwfrun-/);
    const snapshot = await h.service.toolSnapshot(h.agent, fixed.backgroundTaskId!);
    expect(snapshot.scriptPath).toBe(path.relative(h.cwd, drafts[0]!).split(path.sep).join('/'));
    await waitForRunStatus(h.service, fixed.backgroundTaskId!, 'completed');
  });

  it('returns backgrounded with backgroundTaskId === runId and a Get that names the same scriptPath', async () => {
    const h = await host();
    const result = await h.service.create(h.agent, { name: 'smoke', script: trivialScript({ ok: true }) }, new AbortController().signal);
    expect(result.ok).toBe(true);
    expect(result.status).toBe('backgrounded');
    expect(result.backgroundTaskId).toMatch(/^dwfrun-/);
    expect(result.response).toContain('Do not wait');
    expect(result.causalityGraph).toBeDefined();
    const runId = result.backgroundTaskId!;
    const snapshot = await h.service.toolSnapshot(h.agent, runId);
    expect(snapshot.runId).toBe(runId);
    expect(snapshot.scriptPath).toBeDefined();
    expect(snapshot.scriptPath).toContain('.dsh/workflow-drafts/');
    const run = runOf(h, runId);
    expect(run.scriptText).toBe(trivialScript({ ok: true }));
    // run-launched 事件带 scriptPath 与 holes（这里没有留白，所以只断言 scriptPath）。
    const launched = h.service.journal.listEvents(runId, { types: ['run-launched'], reportItems: { limit: 0 } })[0]!;
    expect(launched.event).toMatchObject({ type: 'run-launched' });
    const eventScriptPath = (launched.event as any).scriptPath as string;
    expect(eventScriptPath).toContain(path.join('.dsh', 'workflow-drafts'));
    expect(path.basename(eventScriptPath)).toBe(path.basename(snapshot.scriptPath!));
    await waitForRunStatus(h.service, runId, 'completed');
    const completed = await h.service.toolSnapshot(h.agent, runId);
    expect(completed.status).toBe('completed');
    expect(completed.usage.nodesObserved).toBe(0);
    expect(completed.result).toBe(JSON.stringify({ ok: true }, null, 2));
    // 完成通知走 createUserMessage（假包返回 role:'user' 的消息），不是手写对象。
    const notice = await waitFor(() => h.notices.find((message: any) => String(message?.content?.[0]?.text ?? '').includes(runId)), { label: 'completion notice' });
    expect(notice).toMatchObject({ role: 'user' });
  });

  it('records holes in run-launched and writes an Amend draft', async () => {
    const h = await host();
    const created = await h.service.create(h.agent, { name: 'holes', script: holeScript() }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    const launched = h.service.journal.listEvents(runId, { types: ['run-launched'], reportItems: { limit: 0 } })[0]!;
    expect(launched.event.type).toBe('run-launched');
    // run-launched.holes 是阶段表里的留白下标（types.ts:568），不是站点对象。
    expect((launched.event as any).holes).toEqual([expect.any(Number)]);
    const { snapshot: waitingSnapshot, hole } = await waitForHole(h, runId);
    expect(hole.name).toBe('pick one');
    expect(hole.siteId).toMatch(/^hole#/);
    expect(hole.type).toBe('string');
    expect(waitingSnapshot.status).toBe('running');
    // Amend 的内联脚本也必须先写草稿，并把 scriptPath 放进结果与 run-launched。
    const amended = await h.service.amend(h.agent, { run_id: runId, script: trivialScript('amended') }, new AbortController().signal);
    expect(amended.ok).toBe(true);
    const successor = amended.backgroundTaskId!;
    const snapshot = await h.service.toolSnapshot(h.agent, successor);
    expect(snapshot.scriptPath).toBeDefined();
    const successorLaunch = h.service.journal.listEvents(successor, { types: ['run-launched'], reportItems: { limit: 0 } })[0]!;
    expect((successorLaunch.event as any).scriptPath).toContain(path.join('.dsh', 'workflow-drafts'));
    await waitForRunStatus(h.service, successor, 'completed');
  });
});

describe('Fill, Amend, Resume, Save, List', () => {
  it('fills a hole by site id, records the body in the journal and writes the fill file', async () => {
    const h = await host();
    const created = await h.service.create(h.agent, { name: 'fill', script: holeScript() }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    const { hole } = await waitForHole(h, runId);
    const result = await h.service.fill(h.agent, { runId, holeId: hole.siteId, script: 'return "filled";' }, new AbortController().signal);
    expect(result.ok).toBe(true);
    expect(result.fill).toMatchObject({ siteId: hole.siteId, name: 'pick one' });
    expect(result.fill?.line).toBeGreaterThan(0);
    const run = runOf(h, runId);
    expect(run.scriptText).toContain('return "filled";');
    const fillFiles = await listFiles(path.join(h.cwd, '.dsh', 'workflow-drafts'), '.ts');
    expect(fillFiles.some(file => path.basename(file).startsWith('fill-'))).toBe(true);
    await waitForRunStatus(h.service, runId, 'completed');
    const snapshot = await h.service.toolSnapshot(h.agent, runId);
    expect(snapshot.holes?.find(candidate => candidate.siteId === hole.siteId)?.state).toBe('filled');
    expect(snapshot.result).toBe('filled');
  });

  it('serializes two fills of the same run and keeps both bodies in the effective script', async () => {
    const h = await host();
    const script = [
      'const first = await hole<string>("first", "one");',
      'const second = await hole<string>("second", "two");',
      'return first + second;',
    ].join('\n');
    const created = await h.service.create(h.agent, { name: 'two holes', script }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    const { hole: firstHole } = await waitForHole(h, runId);
    const before = h.service.journal.listNodes(runId, { kinds: 'all', withResult: false });
    const sites = collectSites(createWorkflowProgram(script)).holes;
    const second = sites.find(site => site.name === 'second')!;
    const [a, b] = await Promise.all([
      h.service.fill(h.agent, { runId, holeId: firstHole.siteId, script: 'return "A";' }, new AbortController().signal),
      h.service.fill(h.agent, { runId, holeId: second.id, script: 'return "B";' }, new AbortController().signal),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    const run = runOf(h, runId);
    expect(run.scriptText).toContain('return "A";');
    expect(run.scriptText).toContain('return "B";');
    const filled = h.service.journal.listEvents(runId, { types: ['hole-filled'], reportItems: { limit: 0 } });
    expect(filled.length).toBe(2);
    expect(h.service.journal.listNodes(runId, { kinds: 'all', withResult: false }).length).toBeGreaterThanOrEqual(before.length);
    await waitForRunStatus(h.service, runId, 'completed');
    expect(runOf(h, runId).result).toBe('AB');
  });

  it('returns script_unchanged for an Amend path with the predecessor bytes', async () => {
    const h = await host();
    const script = trivialScript('same');
    const created = await h.service.create(h.agent, { name: 'same', script }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    await waitForRunStatus(h.service, runId, 'completed');
    const file = await writeText(h.cwd, 'same.dwf.ts', script);
    const result = await h.service.amend(h.agent, { run_id: runId, path: file }, new AbortController().signal);
    expect(result.ok).toBe(false);
    expect(result.response).toContain('script_unchanged');
  });

  it('retunes a live run without an approval and returns the full retuned block', async () => {
    const h = await host();
    const created = await h.service.create(h.agent, { name: 'retune', script: holeScript() }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    await waitForHole(h, runId);
    const previous = runOf(h, runId).caps.maxConcurrency;
    const before = h.approval.requests.length;
    const result = await h.service.amend(h.agent, { run_id: runId, max_concurrency: 2 }, new AbortController().signal);
    expect(result.ok).toBe(true);
    expect(result.status).toBeUndefined();
    expect(result.retuned).toEqual({
      runId,
      maxConcurrency: 2,
      previous,
      defaultConcurrency: h.service.defaultConcurrency,
    });
    expect(h.approval.requests.length).toBe(before);
    expect(h.service.journal.getRun(runId)?.caps.maxConcurrency).toBe(2);
  });

  it('clears concurrency and the subagent model with Amend null', async () => {
    const h = await host();
    const created = await h.service.create(h.agent, {
      name: 'clear', script: trivialScript(1), max_concurrency: 3, subagent_model: 'test/model',
    }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    await waitForRunStatus(h.service, runId, 'completed');
    const result = await h.service.amend(h.agent, {
      run_id: runId, max_concurrency: null, subagent_model: null,
    }, new AbortController().signal);
    expect(result.ok).toBe(true);
    const successor = result.backgroundTaskId!;
    const run = runOf(h, successor);
    expect(run.caps.maxConcurrency).toBe(h.service.defaultConcurrency);
    const metadata = h.service.journal.metadata<any>(successor);
    expect(metadata.subagentModel).toBeUndefined();
    expect(metadata.defaultRoute).toEqual({ provider: 'test', model: 'model' });
    await waitForRunStatus(h.service, successor, 'completed');
  });

  it('refuses to resume a superseded run', async () => {
    const h = await host();
    // 只有还在飞的 run 被 amend 时才会落 stopped(superseded)；已完成的 run 只是被后继引用。
    const created = await h.service.create(h.agent, { name: 'supersede', script: holeScript() }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    await waitForHole(h, runId);
    const amended = await h.service.amend(h.agent, { run_id: runId, script: trivialScript(2) }, new AbortController().signal);
    expect(amended.ok).toBe(true);
    await waitFor(() => runOf(h, runId).stopReason === 'superseded', { label: 'superseded predecessor' });
    expect(runOf(h, runId).status).toBe('stopped');
    expect(runOf(h, runId).supersededBy).toBe(amended.backgroundTaskId);
    await expect(h.service.resume(h.agent, runId, new AbortController().signal)).rejects.toThrow(/superseded/i);
    await waitForRunStatus(h.service, amended.backgroundTaskId!, 'completed');
  });

  it('resumes a stopped run without an approval and returns backgrounded with the same id', async () => {
    const h = await host();
    const created = await h.service.create(h.agent, { name: 'resume', script: holeScript() }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    await waitForHole(h, runId);
    await h.service.stop(h.agent.id, runId, 'user');
    expect(runOf(h, runId).status).toBe('stopped');
    const before = h.approval.requests.length;
    const result = await h.service.resume(h.agent, runId, new AbortController().signal);
    expect(result).toEqual(expect.objectContaining({
      ok: true, runId, status: 'backgrounded', backgroundTaskId: runId,
    }));
    expect(result.response).toContain('Do not wait');
    expect(h.approval.requests.length).toBe(before);
    await waitForHole(h, runId);
  });

  it('saves with script_path, rejects a missing scope, and rejects the inline sentinel', async () => {
    const h = await host();
    const body = trivialScript('saved');
    const draft = await writeText(h.cwd, 'draft.ts', `/* zcode-workflow\ndescription: draft\n*/\n${body}`);
    const saved = await h.service.save(h.agent, {
      name: 'from-path', description: 'from a draft', scope: 'project', script_path: draft,
    }, new AbortController().signal);
    expect(saved.ok).toBe(true);
    expect(saved.path).toContain(path.join('.dsh', 'workflows', 'from-path.dwf.ts'));
    expect(saved.overwritten).toBeUndefined();
    const savedText = await readText(h.cwd, '.dsh/workflows/from-path.dwf.ts');
    expect(savedText).toContain(body);
    // script_path 的元数据块被剥掉，换成这次调用声明的字段。
    expect(savedText).toContain('description: from a draft');
    expect(savedText).not.toContain('description: draft');
    // 再存一次同名：overwritten 必须出现。
    const again = await h.service.save(h.agent, {
      name: 'from-path', description: 'again', scope: 'project', script: body,
    }, new AbortController().signal);
    expect(again.ok).toBe(true);
    expect(again.overwritten).toBe(true);
    // 缺 scope：服务层也拒绝（schema 之外的第二道）。
    await expect(h.service.save(h.agent, { name: 'x', description: 'x', script: body } as any, new AbortController().signal))
      .rejects.toThrow(/scope/i);
    // 内联 sentinel：专门的错误，不写盘。
    const sentinel = await h.service.save(h.agent, {
      name: 'inline', description: 'inline', scope: 'project', script: `/* zcode-workflow\ndescription: x\n*/\n${body}`,
    }, new AbortController().signal);
    expect(sentinel.ok).toBe(false);
    expect(sentinel.response).toContain('/* zcode-workflow');
    expect(sentinel.path).toContain(path.join('.dsh', 'workflows', 'inline.dwf.ts'));
    expect(await exists(path.join(h.cwd, '.dsh/workflows/inline.dwf.ts'))).toBe(false);
  });

  it('lists runs of the whole project cwd with ownership and UI-only fields', async () => {
    const workspace = await sharedWorkspace();
    const a = await host({ workspace, agentId: 'session-a' });
    const b = await host({ workspace, agentId: 'session-b' });
    const createdA = await a.service.create(a.agent, { name: 'from-a', script: holeScript() }, new AbortController().signal);
    const createdB = await b.service.create(b.agent, { name: 'from-b', script: holeScript() }, new AbortController().signal);
    const toolRows = await b.service.list(b.agent, { projection: 'tool' }) as any;
    expect(toolRows.runs).toHaveLength(2);
    const byId = new Map<string, any>(toolRows.runs.map((row: any) => [String(row.runId), row]));
    expect(byId.get(createdA.backgroundTaskId!)?.ownedByThisSession).toBe(false);
    expect(byId.get(createdB.backgroundTaskId!)?.ownedByThisSession).toBe(true);
    expect(byId.get(createdA.backgroundTaskId!)?.label).toBe('from-a');
    expect(byId.get(createdA.backgroundTaskId!)?.labelSource).toBe('name');
    // 工具投影必须剥掉 UI-only 字段。
    expect(byId.get(createdA.backgroundTaskId!)).not.toHaveProperty('progress');
    expect(byId.get(createdA.backgroundTaskId!)).not.toHaveProperty('actorsSummary');
    const uiRows = await b.service.list(b.agent, { projection: 'ui' }) as any;
    expect(uiRows.cursor).toBeGreaterThanOrEqual(0);
    expect(uiRows.approvals).toEqual([]);
    const uiA = uiRows.runs.find((row: any) => row.runId === createdA.backgroundTaskId);
    expect(uiA.progress).toEqual(expect.objectContaining({
      nodesObserved: expect.any(Number), nodesSettled: expect.any(Number),
      nodesRunning: expect.any(Number), nodesFailed: expect.any(Number),
    }));
    expect(Array.isArray(uiA.actorsSummary)).toBe(true);
    expect(uiA).toHaveProperty('pendingQuestionCount');
    expect(uiA).toHaveProperty('holeCount');
    await a.service.stop(a.agent.id, createdA.backgroundTaskId!);
    await b.service.stop(b.agent.id, createdB.backgroundTaskId!);
  });
});

// ————————————————————————————— 审批策略与 adjustment —————————————————————————————

describe('approval policy and adjustment', () => {
  it('keeps Save asking after a session-wide Create approval', async () => {
    const h = await host();
    h.approval.outcome = 'allowed-session';
    const created = await h.service.create(h.agent, { name: 'session', script: trivialScript(1) }, new AbortController().signal, { origin: 'tool', toolName: 'CreateWorkflow' });
    expect(created.ok).toBe(true);
    h.approval.outcome = 'allowed-once';
    const saved = await h.service.save(h.agent, {
      name: 'after-session', description: 'still asks', scope: 'project', script: trivialScript(2),
    }, new AbortController().signal, { origin: 'tool', toolName: 'SaveWorkflow' });
    expect(saved.ok).toBe(true);
    expect(h.approval.requests.map(request => request.toolName)).toEqual(['CreateWorkflow', 'SaveWorkflow']);
    await waitForRunStatus(h.service, created.backgroundTaskId!, 'completed');
  });

  it('asks for a Fill of a run the user stopped and skips it for an owned predecessor', async () => {
    const h = await host();
    const run = {
      runId: 'run-stopped', parentSessionId: h.agent.id, status: 'stopped' as const, stopReason: 'user' as const,
      caps: { maxConcurrency: 1 }, spentTokens: 0, scriptText: holeScript(), cwd: h.cwd,
    };
    const userStopped = needsApproval('fill', undefined, run, h.agent.id);
    expect(userStopped).toEqual({ ask: true, allowAlways: 'session' });
    const prepared = { script: holeScript() };
    await h.service.authorize(h.agent, { operation: 'fill' }, prepared, new AbortController().signal, {
      policy: userStopped, opts: { origin: 'tool', toolName: 'FillWorkflowHole' }, run,
    });
    expect(h.approval.requests.map(request => request.toolName)).toEqual(['FillWorkflowHole']);
    // 本会话、非用户停下、没有新 provider：免确认。
    expect(needsApproval('fill', undefined, { ...run, stopReason: undefined }, h.agent.id).ask).toBe(false);
    expect(needsApproval('fill', { introducesProviders: ['other'] }, { ...run, stopReason: undefined }, h.agent.id).ask).toBe(true);
    expect(needsApproval('fill', undefined, { ...run, stopReason: undefined, parentSessionId: 'someone-else' }, h.agent.id).ask).toBe(true);
  });

  it('asks once for a world.run snippet, never for a pure read, and never on compile failure', async () => {
    const h = await host();
    await writeText(h.cwd, 'input.txt', 'hello');
    const before = h.approval.requests.length;
    const compiledFailure = await h.service.snippet(h.agent, { code: 'const x: number = "no";' }, new AbortController().signal);
    expect(compiledFailure.ok).toBe(false);
    expect(compiledFailure.diagnostics.length).toBeGreaterThan(0);
    expect(h.approval.requests.length).toBe(before);

    const readOnly = await h.service.snippet(h.agent, { code: 'return await files.read("input.txt");' }, new AbortController().signal);
    expect(readOnly.ok).toBe(true);
    expect(readOnly.response).toBe('hello');
    expect(h.approval.requests.length).toBe(before);

    const world = await h.service.snippet(h.agent, { code: worldRunScript(), timeoutMs: 30_000 }, new AbortController().signal);
    expect(world.ok).toBe(true);
    expect(world.logs).toEqual([]);
    expect(world.durationMs).toBeGreaterThanOrEqual(0);
    expect(h.approval.requests.length).toBe(before + 1);
  });

  it('does not ask on Resume', async () => {
    const h = await host();
    const created = await h.service.create(h.agent, { name: 'resume-no-ask', script: holeScript() }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    await waitForHole(h, runId);
    await h.service.stop(h.agent.id, runId, 'user');
    const before = h.approval.requests.length;
    await h.service.resume(h.agent, runId, new AbortController().signal);
    expect(h.approval.requests.length).toBe(before);
    await waitForHole(h, runId);
  });

  it('applies an approve adjustment before the prepared workflow is resolved', async () => {
    const h = await host({ approval: { available: false } });
    const pending = h.service.create(h.agent, { name: 'adjust', script: trivialScript(1) }, new AbortController().signal, { origin: 'ui', toolName: 'CreateWorkflow' });
    const id = await waitForApproval(h.service, h.agent.id);
    const payload = (h.service.approvals.get(id) as any).payload;
    expect(payload).toMatchObject({ operation: 'create', allowAlways: 'session' });
    expect(payload.adjustable_settings).toEqual({ subagent_model: true, concurrency_ceiling: h.service.defaultConcurrency });
    await h.service.approve(h.agent.id, id, 'allow', undefined, { max_concurrency: 2, subagent_model: 'test/model' });
    const result = await pending;
    expect(result.ok).toBe(true);
    const run = runOf(h, result.backgroundTaskId!);
    expect(run.caps.maxConcurrency).toBe(2);
    const metadata = h.service.journal.metadata<any>(result.backgroundTaskId!);
    expect(metadata.subagentModel).toBe('test/model');
    await waitForRunStatus(h.service, result.backgroundTaskId!, 'completed');
  });

  it('hides Always-allow on the Save approval payload', async () => {
    const h = await host({ approval: { available: false } });
    const pending = h.service.save(h.agent, {
      name: 'save-payload', description: 'review', scope: 'project', script: trivialScript(1),
    }, new AbortController().signal, { origin: 'ui', toolName: 'SaveWorkflow' });
    const id = await waitForApproval(h.service, h.agent.id);
    expect((h.service.approvals.get(id) as any).payload.allowAlways).toBe(false);
    await h.service.approve(h.agent.id, id, 'allow');
    await expect(pending).resolves.toMatchObject({ ok: true });
  });
});

// ————————————————————————————— 驱动：持久 agent 与用量 —————————————————————————————

interface DriverHarness {
  driver: DshDriver;
  journal: SqliteJournal;
  sink: Record<string, ReturnType<typeof vi.fn>>;
  events: any[];
  onQuestion: ReturnType<typeof vi.fn>;
  actor: { siteId: string; ordinal: number };
  session: { id: string };
}

function driverHarness(h: TestHost, persona: any = { name: 'worker' }): DriverHarness {
  const journal = new SqliteJournal(':memory:');
  journal.createRun({
    runId: 'run-driver', parentSessionId: h.agent.id, cwd: h.cwd,
    caps: { maxConcurrency: 1 }, spentTokens: 0, status: 'running', scriptText: 'return 1;',
  });
  const sink: Record<string, ReturnType<typeof vi.fn>> = {
    askWaiting: vi.fn(), askExecuting: vi.fn(), askProgress: vi.fn(), askMutating: vi.fn(),
    askStats: vi.fn(), askTurnEnded: vi.fn(), askFailed: vi.fn(), askSubmitAttempted: vi.fn(),
    stopRun: vi.fn(), runStalled: vi.fn(),
  };
  const events: any[] = [];
  const onQuestion = vi.fn(async (_ask: any, question: string) => {
    journal.putQuestion(`q-${onQuestion.mock.calls.length}`, 'run-driver', { question, status: 'waiting' });
    return 'the answer';
  });
  const driver = new DshDriver(
    h.ctx, h.agent, 'run-driver', journal, sink as any,
    { cwd: h.cwd } as any, new NativeActorBackend(h.ctx),
    event => events.push(event), onQuestion,
    { provider: 'test', model: 'model' }, {},
  );
  return { driver, journal, sink, events, onQuestion, actor: { siteId: 'agent#1', ordinal: 0 }, session: { id: '' } };
}

async function startHarnessAsk(h: TestHost, harness: DriverHarness, persona: any, instance: any, message: any) {
  const session = await harness.driver.createActorSession(harness.actor, persona);
  harness.session = session;
  harness.driver.startAsk(session, instance, message);
  return session;
}

describe('driver persistent agents', () => {
  it('reuses one resident agent and swaps the submit schema for the second ask', async () => {
    const h = await host({ persistentAgent: true });
    h.subagents.options.onTurn = async record => {
      await waitFor(() => record.tools.registered.has('escalate'), { label: 'actor tools' });
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'assistant/message', data: { turn: record.turns, message: { content: [{ type: 'text', text: 'done' }] }, usage: { totalTokens: 5 } } });
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'turn/end', data: { turn: record.turns, reason: { kind: 'completed' } } });
    };
    const harness = driverHarness(h);
    const schemaA = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false };
    const schemaB = { type: 'object', properties: { b: { type: 'integer' } }, required: ['b'], additionalProperties: false };
    await startHarnessAsk(h, harness, { name: 'worker' }, { siteId: 'ask#1', ordinal: 0 }, { instructions: 'one', typed: true, schema: schemaA });
    await waitFor(() => harness.sink.askStats.mock.calls.length === 1, { label: 'first ask stats' });
    const record = h.subagents.records.get(harness.session.id)!;
    expect(scopeTool(record, 'submit_result')!.parameters).toMatchObject({ properties: { result: schemaA } });
    harness.driver.startAsk(harness.session, { siteId: 'ask#2', ordinal: 0 }, { instructions: 'two', typed: true, schema: schemaB });
    await waitFor(() => harness.sink.askStats.mock.calls.length === 2, { label: 'second ask stats' });
    // 第二次没有 agent/created：工具是就地重注册的，schema 已经是第二个。
    expect(h.subagents.records.size).toBe(1);
    expect(scopeTool(record, 'submit_result')!.parameters).toMatchObject({ properties: { result: schemaB } });
    expect(record.tools.registrations.filter(name => name === 'submit_result')).toHaveLength(2);
    expect(harness.sink.askFailed).not.toHaveBeenCalled();
    harness.driver.dispose();
    await harness.driver.drained();
    harness.journal.close();
  });

  it('counts read+bash as two tool calls and two world-touching calls', async () => {
    const h = await host();
    h.subagents.options.onTurn = async record => {
      await waitFor(() => record.tools.registered.has('escalate'), { label: 'actor tools' });
      record.agent.ctx.emit('tools/pre-execute', { name: 'read', token: Symbol('read') }, () => undefined);
      record.agent.ctx.emit('tools/pre-execute', { name: 'bash', token: Symbol('bash') }, () => undefined);
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'assistant/message', data: { turn: record.turns, message: { content: [{ type: 'text', text: 'ok' }] }, usage: { totalTokens: 12 } } });
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'turn/end', data: { turn: record.turns, reason: { kind: 'completed' } } });
    };
    const harness = driverHarness(h);
    await startHarnessAsk(h, harness, { name: 'worker' }, { siteId: 'ask#1', ordinal: 0 }, { instructions: 'work', typed: false });
    await waitFor(() => harness.sink.askStats.mock.calls.length === 1, { label: 'ask stats' });
    expect(harness.sink.askStats.mock.calls[0]![1]).toEqual({ tokens: 12, toolCalls: 2, turns: 1, worldToolCalls: 2 });
    // actor 工具面减法表覆盖编排、内省、提问与嵌套代理。
    const record = h.subagents.records.get(harness.session.id)!;
    for (const name of [
      'CreateWorkflow', 'AmendWorkflow', 'FillWorkflowHole', 'SaveWorkflow', 'EvalWorkflowSnippet',
      'ResumeWorkflowRun', 'ResolveWorkflowQuestion', 'GetWorkflowRun', 'ListWorkflowRuns',
      'subagent', 'ask_user_question',
    ]) {
      expect(record.tools.denied(), name).toContain(name);
    }
    harness.driver.dispose();
    await harness.driver.drained();
    harness.journal.close();
  });

  it('counts a write-only ask as world-touching', async () => {
    const h = await host();
    h.subagents.options.onTurn = async record => {
      await waitFor(() => record.tools.registered.has('escalate'), { label: 'actor tools' });
      record.agent.ctx.emit('tools/pre-execute', { name: 'write', token: Symbol('write') }, () => undefined);
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'assistant/message', data: { turn: record.turns, message: { content: [{ type: 'text', text: 'ok' }] }, usage: { totalTokens: 3 } } });
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'turn/end', data: { turn: record.turns, reason: { kind: 'completed' } } });
    };
    const harness = driverHarness(h);
    await startHarnessAsk(h, harness, { name: 'worker' }, { siteId: 'ask#1', ordinal: 0 }, { instructions: 'write', typed: false });
    await waitFor(() => harness.sink.askStats.mock.calls.length === 1, { label: 'ask stats' });
    expect(harness.sink.askStats.mock.calls[0]![1]).toMatchObject({ toolCalls: 1, worldToolCalls: 1 });
    harness.driver.dispose();
    await harness.driver.drained();
    harness.journal.close();
  });

  it('keeps tokens and the WebSearch budget across a nudge', async () => {
    const h = await host();
    let guardAfterNudge: string | void = undefined;
    h.subagents.options.onTurn = async record => {
      await waitFor(() => record.tools.registered.has('escalate'), { label: 'actor tools' });
      if (record.turns === 1) record.agent.ctx.emit('tools/result', { name: 'web_search', token: Symbol('search') }, { isError: false });
      if (record.turns === 2) guardAfterNudge = record.tools.guards[0]!({ name: 'web_search' });
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'assistant/message', data: { turn: record.turns, message: { content: [{ type: 'text', text: `turn ${record.turns}` }] }, usage: { totalTokens: record.turns === 1 ? 20 : 30 } } });
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'turn/end', data: { turn: record.turns, reason: { kind: 'completed' } } });
    };
    const harness = driverHarness(h);
    await startHarnessAsk(h, harness, { name: 'worker', budget: { webSearch: 1 } }, { siteId: 'ask#1', ordinal: 0 }, { instructions: 'work', typed: false });
    await waitFor(() => harness.sink.askStats.mock.calls.length === 1, { label: 'first stats' });
    expect(harness.sink.askStats.mock.calls[0]![1]).toMatchObject({ tokens: 20, turns: 1 });
    harness.driver.respondToSubmit({ siteId: 'ask#1', ordinal: 0 }, { kind: 'nudge' });
    await waitFor(() => harness.sink.askStats.mock.calls.length === 2, { label: 'second stats' });
    expect(harness.sink.askStats.mock.calls[1]![1]).toMatchObject({ tokens: 50, turns: 2 });
    // searchCount 没有被 nudge 归零：预算 1 已用完，第二次 turn 里 guard 仍然拒绝 WebSearch。
    expect(guardAfterNudge).toMatch(/budget/i);
    harness.driver.dispose();
    await harness.driver.drained();
    harness.journal.close();
  });

  it('stops parking after three escalations and returns the upstream budget text', async () => {
    const h = await host();
    const results: unknown[] = [];
    h.subagents.options.onTurn = async record => {
      await waitFor(() => record.tools.registered.has('escalate'), { label: 'actor tools' });
      const escalate = scopeTool(record, 'escalate')!;
      for (let index = 0; index < 4; index += 1) results.push(await escalate.execute!({ question: `question ${index}` }, {}));
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'assistant/message', data: { turn: record.turns, message: { content: [{ type: 'text', text: 'done' }] }, usage: { totalTokens: 1 } } });
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'turn/end', data: { turn: record.turns, reason: { kind: 'completed' } } });
    };
    const harness = driverHarness(h);
    await startHarnessAsk(h, harness, { name: 'worker' }, { siteId: 'ask#1', ordinal: 0 }, { instructions: 'work', typed: false });
    await waitFor(() => harness.sink.askStats.mock.calls.length === 1, { label: 'ask stats' });
    expect(results).toHaveLength(4);
    expect(results.slice(0, 3)).toEqual(['the answer', 'the answer', 'the answer']);
    expect(results[3]).toBe(ESCALATION_BUDGET_EXHAUSTED);
    // 上游逐字文案是 "at most 3 escalations per task"（workflow-driver-helpers.ts:87）。
    expect(String(results[3])).toMatch(/at most 3 escalations per (task|ask)/);
    expect(harness.onQuestion).toHaveBeenCalledTimes(3);
    expect(harness.journal.questions('run-driver')).toHaveLength(3);
    harness.driver.dispose();
    await harness.driver.drained();
    harness.journal.close();
  });

  it('disposes each activation and drained waits for the release work', async () => {
    const h = await host();
    const harness = driverHarness(h);
    await startHarnessAsk(h, harness, { name: 'worker' }, { siteId: 'ask#1', ordinal: 0 }, { instructions: 'work', typed: false });
    await waitFor(() => harness.sink.askStats.mock.calls.length === 1, { label: 'ask stats' });
    const activation = h.subagents.activations[0]!;
    const release = deferred<void>();
    let releaseStarted = false;
    activation.dispose = async () => { releaseStarted = true; await release.promise; activation.disposed = true; };
    harness.driver.dispose();
    const drained = harness.driver.drained();
    await waitFor(() => releaseStarted, { label: 'release started' });
    let finished = false;
    void drained.then(() => { finished = true; });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(finished).toBe(false);
    release.resolve();
    await drained;
    expect(finished).toBe(true);
    expect(activation.disposed).toBe(true);
    // dispose 幂等。
    harness.driver.dispose();
    await harness.driver.drained();
    harness.journal.close();
  });

  it('withdraws a parked question when the driver announces ask-finished', async () => {
    const h = await host();
    let parked: Promise<unknown> | undefined;
    h.subagents.options.onTurn = async record => {
      await waitFor(() => record.tools.registered.has('escalate'), { label: 'actor tools' });
      const escalate = scopeTool(record, 'escalate')!;
      parked = escalate.execute!({ question: 'need help' }, {}) as Promise<unknown>;
      // 提问先停驻，随后 turn 正常结束：finishAsk 会发 ask-finished 撤回它。
      await new Promise(resolve => setTimeout(resolve, 20));
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'assistant/message', data: { turn: record.turns, message: { content: [{ type: 'text', text: 'done' }] }, usage: { totalTokens: 5 } } });
      record.agent.ctx.emit('session/event', record.agent.session, { type: 'turn/end', data: { turn: record.turns, reason: { kind: 'completed' } } });
    };
    const created = await h.service.create(h.agent, {
      name: 'asks', script: 'const worker = agent("worker");\nreturn await worker.ask("say hi");',
    }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    await waitFor(() => h.service.journal.questions(runId).length === 1, { label: 'persisted question' });
    await waitForRunStatus(h.service, runId, 'completed');
    await waitFor(() => h.service.questions.size === 0, { label: 'withdrawn live question' });
    await parked?.catch(() => undefined);
    // journal 里保留历史，但 live=false；工具投影没有 waiting 问题。
    const after = await h.service.toolSnapshot(h.agent, runId);
    expect(after.pendingQuestions).toBeUndefined();
    const ui = await h.service.uiSnapshot(h.agent, runId);
    expect(ui.questions).toHaveLength(1);
    expect(ui.questions[0]).toMatchObject({ live: false, question: 'need help' });
  });
});

// ————————————————————————————— World / artifact 上限与 git 语义 —————————————————————————————

async function git(cwd: string, args: string[]): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    execFile('git', args, { cwd, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve(stdout);
    });
  });
}

describe('world and artifact caps', () => {
  it('rejects a 21MiB file artifact and a 300KiB markdown artifact', async () => {
    const h = await host();
    const world = new World(h.ctx, h.agent, h.cwd, path.join(h.workspace.root, 'artifacts'), new AbortController().signal);
    await writeText(h.cwd, 'big.bin', Buffer.alloc(21 * 1024 * 1024, 7));
    await expect(world.publish({ op: 'file', path: 'big.bin', id: 'big', version: 1, runId: 'run', siteId: 'artifact#1', ordinal: 0 }))
      .rejects.toMatchObject({ code: 'ArtifactTooLarge' });
    await expect(world.publish({ op: 'markdown', content: 'x'.repeat(300 * 1024), id: 'long-md', version: 1, runId: 'run', siteId: 'artifact#1', ordinal: 0 }))
      .rejects.toMatchObject({ code: 'ArtifactTooLarge' });
  });

  it('maps xlsx to the spreadsheet MIME and honors an explicit contentType', async () => {
    const h = await host();
    const world = new World(h.ctx, h.agent, h.cwd, path.join(h.workspace.root, 'artifacts'), new AbortController().signal);
    await writeText(h.cwd, 'book.xlsx', Buffer.from('not really a spreadsheet'));
    const xlsx = await world.publish({ op: 'file', path: 'book.xlsx', id: 'book', version: 1, runId: 'run', siteId: 'artifact#1', ordinal: 0 });
    expect(xlsx.contentType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    await writeText(h.cwd, 'data.bin', 'a,b\n1,2\n');
    const csv = await world.publish({ op: 'file', path: 'data.bin', id: 'csv', version: 1, runId: 'run', siteId: 'artifact#1', ordinal: 0, opts: { contentType: 'text/csv' } });
    expect(csv.contentType).toBe('text/csv');
  });

  it('caps grep at 2000 total matches even inside one file', async () => {
    const h = await host();
    const world = new World(h.ctx, h.agent, h.cwd, path.join(h.workspace.root, 'artifacts'), new AbortController().signal);
    await writeText(h.cwd, 'hits.txt', Array.from({ length: 2_001 }, (_, index) => `needle ${index}`).join('\n'));
    await expect(world.read('grep', ['needle'])).rejects.toMatchObject({ code: 'WorldReadCapExceeded' });
  });

  it('reports git paths relative to a subdirectory cwd and diffs a deleted file', async () => {
    const workspace = await sharedWorkspace();
    const repo = workspace.cwd;
    const pkg = path.join(repo, 'pkg');
    await writeText(repo, 'pkg/a.txt', 'one\n');
    await writeText(repo, 'pkg/deleted.txt', 'bye\n');
    await git(repo, ['init']);
    await git(repo, ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'add', '.']);
    await git(repo, ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-m', 'init']);
    await writeText(repo, 'pkg/a.txt', 'one changed\n');
    await fs.unlink(path.join(pkg, 'deleted.txt'));
    await writeText(repo, 'pkg/new.txt', 'new\n');

    const h = await host({ workspace, cwd: pkg });
    const world = new World(h.ctx, h.agent, pkg, path.join(workspace.root, 'artifacts'), new AbortController().signal);
    const changed = await world.read('git-changed-files', []) as string[];
    expect(changed).toEqual(['a.txt', 'deleted.txt', 'new.txt']);
    const status = await world.read('git-status', []) as any;
    expect(status.unstaged).toContain('a.txt');
    expect(status.unstaged).toContain('deleted.txt');
    expect(status.untracked).toContain('new.txt');
    expect(typeof status.branch).toBe('string');
    const diff = await world.read('git-diff', ['HEAD']) as string;
    expect(diff).toContain('a/a.txt');
    expect(diff).toContain('b/a.txt');
    const deleted = await world.read('git-diff', ['HEAD', 'deleted.txt']) as string;
    expect(deleted).toContain('deleted file mode');
    expect(deleted).toContain('--- a/deleted.txt');
  });

  it('returns chart report items through reportItems', async () => {
    const h = await host();
    const created = await h.service.create(h.agent, { name: 'chart', script: chartScript() }, new AbortController().signal);
    expect(created.ok, JSON.stringify(created.diagnostics)).toBe(true);
    const runId = created.backgroundTaskId!;
    await waitForRunStatus(h.service, runId, 'completed');
    const snapshot = await h.service.toolSnapshot(h.agent, runId);
    const artifact = snapshot.artifacts?.find(candidate => candidate.id === 'throughput');
    expect(artifact).toMatchObject({ kind: 'chart', version: 1, itemCount: 2 });
    const report = await h.service.reportItems(h.agent, runId, 'throughput');
    expect(report.items).toHaveLength(2);
    expect(report.items[0]).toMatchObject({ label: 'a', value: 1 });
    expect(report.truncated).toBeUndefined();
    // UI 的 reports 端点走同一份条目。
    const rpc = await dispatch(h.ctx, h.service as any, 'reports', {
      sessionId: h.agent.id, runId, artifactId: 'throughput',
    }, new AbortController().signal, { principal: { kind: 'owner' }, interactions: 'answer' });
    expect(rpc).toMatchObject({ ok: true, value: { items: report.items } });
  });
});

// ————————————————————————————— 跨会话与冷启动 —————————————————————————————

describe('cross-session and cold start', () => {
  it('leaves another session run running and reconciles only its own parent session', async () => {
    const workspace = await sharedWorkspace();
    const a = await host({ workspace, agentId: 'session-a' });
    const b = await host({ workspace, agentId: 'session-b' });
    const created = await a.service.create(a.agent, { name: 'a-run', script: holeScript() }, new AbortController().signal);
    const aRun = created.backgroundTaskId!;
    await waitForHole(a, aRun);
    // 一条属于 B 的非终态残留行（模拟 B 上一次进程崩溃）。
    b.service.journal.createRun({
      runId: 'stale-b', parentSessionId: 'session-b', cwd: workspace.cwd, name: 'stale-b',
      caps: { maxConcurrency: 1 }, spentTokens: 0, status: 'running', scriptText: trivialScript(1),
    });
    const listed = await b.service.list(b.agent, { projection: 'tool' }) as any;
    expect(listed.runs.map((row: any) => row.runId)).toContain(aRun);
    // B 的收敛只处理自己的 parentSessionId。
    expect(b.service.journal.getRun('stale-b')).toMatchObject({ status: 'stopped', stopReason: 'interrupted' });
    expect(a.service.journal.getRun(aRun)?.status).toBe('running');
    const snapshot = await b.service.toolSnapshot(b.agent, aRun);
    expect(snapshot.status).toBe('running');
    expect(snapshot.ownedByThisSession).toBe(false);
  });

  it('reads a stopped(interrupted) run, its scriptPath and holes after the owner closed', async () => {
    const workspace = await sharedWorkspace();
    const a = await host({ workspace, agentId: 'session-a' });
    const script = [
      'const first = await hole<string>("first", "one");',
      'const second = await hole<string>("second", "two");',
      'return first + second;',
    ].join('\n');
    const created = await a.service.create(a.agent, { name: 'cold', script }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    const { hole: firstHole } = await waitForHole(a, runId);
    const filled = await a.service.fill(a.agent, { runId, holeId: firstHole.siteId, script: 'return "A";' }, new AbortController().signal);
    expect(filled.ok).toBe(true);
    const { hole: secondHole } = await waitForHole(a, runId);
    const b = await host({ workspace, agentId: 'session-b' });
    expect((await b.service.toolSnapshot(b.agent, runId)).status).toBe('running');
    await a.dispose();
    await waitFor(() => b.service.journal.getRun(runId)?.status === 'stopped', { label: 'interrupted run' });
    const stopped = await b.service.toolSnapshot(b.agent, runId);
    expect(stopped).toMatchObject({ status: 'stopped', stopReason: 'interrupted', scriptPath: expect.stringContaining('workflow-drafts') });
    expect(stopped.holes?.find(hole => hole.siteId === firstHole.siteId)?.state).toBe('filled');
    // 未补全的留白只有 run 重新停驻时才在投影里；resume 后它必须回来。
    await b.service.resume(b.agent, runId, new AbortController().signal);
    const resumed = await waitForHole(b, runId);
    expect(resumed.hole.siteId).toBe(secondHole.siteId);
    expect(resumed.hole.state).toBe('waiting');
    // 收尾由 afterEach 的 b.dispose() 完成（stop 是按 owner 校验的 RPC，不跨会话）。
  });

  it('shows an old persisted question as live=false after a cold start', async () => {
    const workspace = await sharedWorkspace();
    const a = await host({ workspace, agentId: 'session-a' });
    a.subagents.options.onTurn = async record => {
      await waitFor(() => record.tools.registered.has('escalate'), { label: 'actor tools' });
      const escalate = scopeTool(record, 'escalate')!;
      void (escalate.execute!({ question: 'still there?' }, {}) as Promise<unknown>).catch(() => undefined);
      // 不结束 turn：run 停在提问上，直到宿主关闭。
    };
    const created = await a.service.create(a.agent, {
      name: 'old-question', script: 'const worker = agent("worker");\nreturn await worker.ask("say hi");',
    }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    await waitFor(() => a.service.journal.questions(runId).length === 1, { label: 'persisted question' });
    await a.dispose();
    const b = await host({ workspace, agentId: 'session-b' });
    const snapshot = await b.service.uiSnapshot(b.agent, runId);
    expect(snapshot.status).toBe('stopped');
    expect(snapshot.questions).toHaveLength(1);
    expect(snapshot.questions[0]).toMatchObject({ live: false, question: 'still there?' });
    expect((await b.service.toolSnapshot(b.agent, runId)).pendingQuestions).toBeUndefined();
  });

  it('does not mark its own active run interrupted on a second create', async () => {
    const h = await host();
    const first = await h.service.create(h.agent, { name: 'first', script: holeScript() }, new AbortController().signal);
    const firstRun = first.backgroundTaskId!;
    await waitForHole(h, firstRun);
    const second = await h.service.create(h.agent, { name: 'second', script: trivialScript(2) }, new AbortController().signal);
    expect(h.service.journal.getRun(firstRun)?.status).toBe('running');
    await waitForRunStatus(h.service, second.backgroundTaskId!, 'completed');
    expect(h.service.journal.getRun(firstRun)?.status).toBe('running');
    await h.service.stop(h.agent.id, firstRun);
  });
});

// ————————————————————————————— label / summary / list limit —————————————————————————————

describe('label, summary and list limits', () => {
  const record = (overrides: Partial<RunRecord>): RunRecord => ({
    runId: 'run-label', caps: { maxConcurrency: 1 }, spentTokens: 0, status: 'completed',
    scriptText: '', ...overrides,
  });

  it('derives labels from name, first script line (CRLF/block comments) and runId', () => {
    expect(deriveLabel(record({ name: 'Named' }))).toEqual({ label: 'Named', labelSource: 'name' });
    expect(deriveLabel(record({ scriptText: '// leading comment\r\n/* block\r\nstill block */\r\nconst value = 1;\r\nreturn value;' })))
      .toEqual({ label: 'const value = 1;', labelSource: 'script' });
    expect(deriveLabel(record({ scriptText: '   \r\n\r\n' }))).toEqual({ label: 'run-label', labelSource: 'script' });
    const long = deriveLabel(record({ scriptText: `return "${'x'.repeat(120)}";` }));
    expect(long.label.length).toBe(80);
    expect(long.labelSource).toBe('script');
  });

  it('keeps summary deterministic, bounded and free of an approval dependency', async () => {
    const h = await host();
    const created = await h.service.create(h.agent, { name: 'summary', script: trivialScript({ ok: true }) }, new AbortController().signal);
    await waitForRunStatus(h.service, created.backgroundTaskId!, 'completed');
    const first = await h.service.toolSnapshot(h.agent, created.backgroundTaskId!);
    const second = await h.service.toolSnapshot(h.agent, created.backgroundTaskId!);
    expect(first.summary).toBe(second.summary);
    expect(first.summary.length).toBeLessThanOrEqual(400);
    expect(first.summary).toContain('Completed');
  });

  it('clamps list limits to 1..50 with a default of 20 and reports truncation', async () => {
    const h = await host();
    for (let index = 0; index < 60; index += 1) {
      h.service.journal.createRun({
        runId: `seed-${String(index).padStart(2, '0')}`, parentSessionId: h.agent.id, cwd: h.cwd,
        name: `seed ${index}`, caps: { maxConcurrency: 1 }, spentTokens: 0, status: 'completed', scriptText: trivialScript(index),
      });
    }
    const zero = await h.service.list(h.agent, { projection: 'tool', limit: 0 }) as any;
    expect(zero.runs).toHaveLength(1);
    expect(zero.truncated).toBe(true);
    const huge = await h.service.list(h.agent, { projection: 'tool', limit: 999 }) as any;
    expect(huge.runs).toHaveLength(50);
    expect(huge.truncated).toBe(true);
    const byDefault = await h.service.list(h.agent, { projection: 'tool' }) as any;
    expect(byDefault.runs).toHaveLength(20);
    expect(byDefault.truncated).toBe(true);
    const exact = await h.service.list(h.agent, { projection: 'tool', limit: 60 }) as any;
    expect(exact.runs).toHaveLength(50);
    expect(exact.truncated).toBe(true);
  });
});

// ————————————————————————————— 严格假 dsh-tools —————————————————————————————

describe('strict dsh-tools fake', () => {
  it('rejects duplicate names, unknown restrict names and unsupported schema keywords', async () => {
    const h = await host();
    const render = () => [{ type: 'text', text: 'ok' }];
    const definition = { name: 'probe', output: { schema: { type: 'object', properties: {} }, render }, execute: () => ({ ok: true }) };
    const dispose = h.tools.register(definition);
    expect(() => h.tools.register(definition)).toThrow(/already registered/);
    expect(() => h.tools.register({
      name: 'bad-schema',
      output: { schema: { type: 'object', properties: { value: { type: 'string', minLength: 1 } } }, render },
      execute: () => undefined,
    })).toThrow(/not a supported keyword/i);
    expect(() => h.tools.restrict({ deny: ['NotARealTool'] })).toThrow(/unknown global tool/);
    dispose();
    expect(() => h.tools.register(definition)).not.toThrow();
  });
});

// ————————————————————————————— 可选真实包 —————————————————————————————

describe('optional real dsh packages', () => {
  it('uses the real packages when resolvable and reports the contract-only fallback otherwise', async () => {
    const load = (specifier: string) => import(/* @vite-ignore */ specifier);
    const results = await Promise.allSettled([
      load(['@deepseek-ai', 'dsh-tools'].join('/')),
      load(['@deepseek-ai', 'dsh-user-approval'].join('/')),
    ]);
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failures.length === results.length) {
      for (const failure of failures) {
        console.info(`[integration] real dsh package unavailable; the fake only mirrors the contract: ${String(failure.reason)}`);
        expect(String(failure.reason)).toMatch(/Cannot find|ERR_MODULE_NOT_FOUND|Failed to resolve|Could not resolve/i);
      }
      return;
    }
    const [tools, approval] = results;
    if (tools.status === 'fulfilled') {
      const module = tools.value as any;
      expect(module.ToolRuntime ?? module.ToolsService).toBeDefined();
      expect(typeof module.assertSupportedJsonSchema).toBe('function');
    }
    if (approval.status === 'fulfilled') {
      const module = approval.value as any;
      expect(module.ApprovalService ?? module.default).toBeDefined();
    }
  });
});

// ————————————————————————————— 全链路与宿主审批桥接 —————————————————————————————

describe('create → fill → amend → resume chain', () => {
  it('carries one run from a waiting hole through fill, amend(path) and resume', async () => {
    const h = await host();
    const script = [
      '// header',
      '// second line',
      'const decision = await hole<string>("pick one", "Choose a branch");',
      'return decision;',
    ].join('\n');
    const created = await h.service.create(h.agent, { name: 'chain', script }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    expect(created).toMatchObject({ ok: true, status: 'backgrounded' });

    const waiting = await waitForHole(h, runId);
    expect(waiting.hole.siteId).toMatch(/^hole#/);
    const draftPath = (await h.service.toolSnapshot(h.agent, runId)).scriptPath!;
    expect(draftPath).toContain('.dsh/workflow-drafts/');
    const draftFile = path.join(h.cwd, draftPath);
    expect(await fs.readFile(draftFile, 'utf8')).toBe(script);
    // 留白通知必须点名 draft、prompt 与行号：模型没有别的渠道拿到它们。
    const notice = await waitFor(
      () => h.notices.map(message => String((message as any)?.content?.[0]?.text ?? '')).find(text => text.includes(waiting.hole.siteId)),
      { label: 'hole notification' },
    );
    expect(notice).toContain('Choose a branch');
    expect(notice).toContain(draftPath);
    expect(notice).toMatch(/(?:line\s*|:)3\b/);

    const filled = await h.service.fill(h.agent, { runId, holeId: waiting.hole.siteId, script: 'return "filled";' }, new AbortController().signal);
    expect(filled.ok).toBe(true);
    expect(filled.fill).toMatchObject({ siteId: waiting.hole.siteId, name: 'pick one' });
    await waitForRunStatus(h.service, runId, 'completed');
    const done = await h.service.toolSnapshot(h.agent, runId);
    expect(done.result).toBe('filled');
    expect(done.holes?.find(hole => hole.siteId === waiting.hole.siteId)?.state).toBe('filled');
    // 官方「The draft after a fill」：有效脚本原地写回 run 的草稿，scriptPath 不变。
    const filledDraft = await fs.readFile(draftFile, 'utf8');
    expect(filledDraft).toContain('return "filled";');
    expect((await h.service.toolSnapshot(h.agent, runId)).scriptPath).toBe(draftPath);

    // path 提交与草稿同字节：拒绝并给出 script_unchanged。
    const unchanged = await h.service.amend(h.agent, { run_id: runId, path: draftFile }, new AbortController().signal);
    expect(unchanged.ok).toBe(false);
    expect(unchanged.response).toContain('script_unchanged');

    // 改字节：新 run 接管，前驱只是被引用（已完成 run 不会被改写成 superseded）。
    await fs.writeFile(draftFile, `${script}\n// revised\n`, 'utf8');
    const amended = await h.service.amend(h.agent, { run_id: runId, path: draftFile }, new AbortController().signal);
    expect(amended.ok).toBe(true);
    expect(amended.status).toBe('backgrounded');
    expect(amended.backgroundTaskId).not.toBe(runId);
    expect(amended.causalityGraph).toBeDefined();
    const successor = amended.backgroundTaskId!;
    const successorHole = await waitForHole(h, successor);
    expect(successorHole.hole.siteId).toMatch(/^hole#/);

    // UI 投影：scriptText 是有效脚本；UiHole 带 prompt/draftPath/line（工具面保持 strict）。
    const ui = await h.service.uiSnapshot(h.agent, successor);
    expect(ui.scriptText).toContain('// revised');
    const uiHole = ui.holes?.find(hole => hole.siteId === successorHole.hole.siteId);
    expect(uiHole).toMatchObject({ prompt: 'Choose a branch', draftPath, line: 3 });

    // 用户停下后继，再 Resume：同一个 run id 原地续跑，留白重新到达。
    await h.service.stop(h.agent.id, successor, 'user');
    expect(runOf(h, successor)).toMatchObject({ status: 'stopped', stopReason: 'user' });
    const resumed = await h.service.resume(h.agent, successor, new AbortController().signal);
    expect(resumed).toMatchObject({ ok: true, runId: successor, status: 'backgrounded', backgroundTaskId: successor });
    const again = await waitForHole(h, successor);
    expect(again.hole.siteId).toBe(successorHole.hole.siteId);
  });
});

describe('per-owner reconciliation on one service', () => {
  it('reconciles each owner once instead of stopping after the first owner', async () => {
    const h = await host({ agentId: 'session-a', agents: ['session-b'] });
    const b = h.agents.get('session-b')!;
    h.service.journal.createRun({
      runId: 'stale-b', parentSessionId: 'session-b', cwd: h.cwd, name: 'stale-b',
      caps: { maxConcurrency: 1 }, spentTokens: 0, status: 'running', scriptText: trivialScript(1),
    });
    await h.service.list(h.agent, { projection: 'tool' });
    expect(h.service.journal.getRun('stale-b')).toMatchObject({ status: 'running' });
    await h.service.list(b, { projection: 'tool' });
    expect(h.service.journal.getRun('stale-b')).toMatchObject({ status: 'stopped', stopReason: 'interrupted' });
  });
});

describe('host approval bridge', () => {
  function bridge(h: TestHost) {
    return approvalBridge(h.service);
  }

  it('projects a dsh approval request to the panel and applies the approve adjustment', async () => {
    const h = await host({ approval: { manual: true } });
    const panel = bridge(h);
    expect(panel.hasPanelSubscribers()).toBe(false);
    h.service.subscribePanel('peer-1');
    expect(panel.hasPanelSubscribers()).toBe(true);

    const pending = h.service.create(h.agent, { name: 'bridge', script: trivialScript(1) }, new AbortController().signal, {
      origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-bridge',
    });
    const request = await waitFor(() => h.approval.requests[0], { label: 'approval port request' });
    expect(request).toMatchObject({ toolName: 'CreateWorkflow', callId: 'call-bridge' });
    expect(await panel.presentApprovalRequest({ toolName: 'CreateWorkflow', callId: 'missing' })).toBe('unavailable');

    const presented = panel.presentApprovalRequest(request);
    const id = await waitForApproval(h.service, h.agent.id);
    const payload = (h.service.approvals.get(id) as any).payload;
    expect(payload).toMatchObject({ operation: 'create', allowAlways: 'session' });
    expect(payload.script).toBe(trivialScript(1));
    await h.service.approve(h.agent.id, id, 'allow', undefined, { max_concurrency: 2 });
    await expect(presented).resolves.toBe('allowed-once');
    h.approval.settle('allowed-once');
    const created = await pending;
    expect(created.backgroundTaskId).toMatch(/^dwfrun-/);
    expect(runOf(h, created.backgroundTaskId!).caps.maxConcurrency).toBe(2);
    await waitForRunStatus(h.service, created.backgroundTaskId!, 'completed');
  });

  it('keys session grants by owner:operation and forwards Fill service-call options', async () => {
    const h = await host({ approval: { manual: true } });
    const panel = bridge(h);
    h.service.subscribePanel('peer-1');

    // 第一次 Create 用 session 决策：写入 `${owner}:create`，不是裸 owner。
    const first = h.service.create(h.agent, { name: 'session-grant', script: trivialScript(1) }, new AbortController().signal, {
      origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-create',
    });
    const createRequest = await waitFor(() => h.approval.requests[0], { label: 'create approval' });
    const presented = panel.presentApprovalRequest(createRequest);
    const id = await waitForApproval(h.service, h.agent.id);
    await h.service.approve(h.agent.id, id, 'session');
    await expect(presented).resolves.toBe('allowed-once');
    h.approval.settle('allowed-once');
    await first;
    expect(h.service.sessionAllowed.has(`${h.agent.id}:create`)).toBe(true);
    expect(h.service.sessionAllowed.has(h.agent.id)).toBe(false);

    // 用户停下的 run：Fill 必须重新问；确认窗的 script 是拼接后的有效脚本，graph 是新图。
    const script = 'const one = await hole<string>("first");\nreturn one;';
    const compilation = compile(script);
    const hole = collectSites(createWorkflowProgram(script)).holes[0]!;
    h.service.journal.createRun({
      runId: 'fill-ask', parentSessionId: h.agent.id, status: 'running', stopReason: 'user',
      scriptText: script, scriptHash: compilation.hash, caps: { maxConcurrency: 1 }, spentTokens: 0, cwd: h.cwd,
    });
    h.service.journal.setMetadata('fill-ask', {
      graph: { marker: 'old-graph' }, modelBindings: {}, defaultRoute: { provider: '', model: '' }, createdAt: Date.now(),
    });
    const fillHole = vi.fn(() => ({ ok: true }));
    (h.service.active as any).set('fill-ask', {
      engine: { fillHole, openHoles: () => [], filledHoles: () => [] },
      compilation, controller: new AbortController(), driver: {}, done: Promise.resolve(), parent: h.agent,
    });

    const filling = h.service.fill(h.agent, { runId: 'fill-ask', holeId: hole.id, script: 'return "patched";' }, new AbortController().signal, {
      origin: 'tool', toolName: 'FillWorkflowHole', toolCallId: 'call-fill',
    });
    const fillRequest = await waitFor(() => h.approval.requests.find(entry => entry.toolName === 'FillWorkflowHole'), { label: 'fill approval' });
    if (fillRequest === undefined) throw new Error('Fill approval request was not forwarded to the port');
    expect(fillRequest.callId).toBe('call-fill');
    const fillPresented = panel.presentApprovalRequest(fillRequest);
    const fillId = await waitForApproval(h.service, h.agent.id);
    const fillPayload = (h.service.approvals.get(fillId) as any).payload;
    expect(fillPayload).toMatchObject({ operation: 'fill', adjustable_settings: { subagent_model: false } });
    expect(fillPayload.script).toContain('return "patched";');
    expect(fillPayload.graph).not.toEqual({ marker: 'old-graph' });
    await h.service.approve(h.agent.id, fillId, 'allow');
    await expect(fillPresented).resolves.toBe('allowed-once');
    h.approval.settle('allowed-once');
    await expect(filling).resolves.toMatchObject({ ok: true, fill: { siteId: hole.id } });
    expect(fillHole).toHaveBeenCalledOnce();
  });

  it('settles pending host approvals when the service closes', async () => {
    const h = await host({ approval: { manual: true } });
    const panel = bridge(h);
    h.service.subscribePanel('peer-1');
    const pending = h.service.create(h.agent, { name: 'closing', script: trivialScript(1) }, new AbortController().signal, {
      origin: 'tool', toolName: 'CreateWorkflow', toolCallId: 'call-close',
    });
    // 先挂好拒绝断言，避免 close 之后的 unhandled rejection。
    const rejected = expect(pending).rejects.toThrow(/unloaded|declined|cancelled|closed|unavailable/i);
    const request = await waitFor(() => h.approval.requests[0], { label: 'approval port request' });
    const presented = panel.presentApprovalRequest(request);
    await waitForApproval(h.service, h.agent.id);
    await h.service.close();
    await expect(presented).resolves.toBe('cancelled');
    expect(h.service.hostPending.size).toBe(0);
    // 真实 dsh 在工具调用被取消时会撤回 waterfall 请求；这里显式结算端口，authorize 才能收尾。
    h.approval.settleAll('cancelled');
    await rejected;
  });
});

describe('Save approval payload and report truncation', () => {
  it('carries path/overwrite/shadowing and no adjustable model on the Save payload', async () => {
    const h = await host({ approval: { available: false } });
    await h.service.saved.save(h.cwd, 'dup', 'global', { description: 'global copy' }, trivialScript(1), false);
    const pending = h.service.save(h.agent, {
      name: 'dup', description: 'project copy', scope: 'project', script: trivialScript(2),
    }, new AbortController().signal, { origin: 'ui', toolName: 'SaveWorkflow' });
    const id = await waitForApproval(h.service, h.agent.id);
    const payload = (h.service.approvals.get(id) as any).payload;
    expect(payload).toMatchObject({
      operation: 'save',
      allowAlways: false,
      adjustable_settings: { subagent_model: false },
      overwrite: false,
      path: expect.stringContaining('.dsh/workflows/dup.dwf.ts'),
      shadowing: 'hides_global',
    });
    // save/fill/eval 的 adjustment 必须被忽略：传了也不改落点、不报错。
    await h.service.approve(h.agent.id, id, 'allow', undefined, { max_concurrency: 7 });
    await expect(pending).resolves.toMatchObject({ ok: true, scope: 'project' });
  });

  it('marks reportItems truncated at 256 entries for one preset artifact', async () => {
    const h = await host();
    const script = [
      'artifact.chart("many", { title: "Many", x: { field: "label" }, y: { field: "value" } });',
      ...Array.from({ length: 300 }, (_, index) => `report({ label: "l${index}", value: ${index} }, "many");`),
      'return "many";',
    ].join('\n');
    const created = await h.service.create(h.agent, { name: 'reports', script }, new AbortController().signal);
    expect(created.ok, JSON.stringify(created.diagnostics)).toBe(true);
    const runId = created.backgroundTaskId!;
    await waitForRunStatus(h.service, runId, 'completed');
    const snapshot = await h.service.toolSnapshot(h.agent, runId);
    expect(snapshot.artifacts?.find(artifact => artifact.id === 'many')).toMatchObject({ itemCount: 300 });
    const report = await h.service.reportItems(h.agent, runId, 'many');
    expect(report.items).toHaveLength(256);
    expect(report.truncated).toBe(true);
  });
});

describe('saved definitions and symlinked directories', () => {
  it('refuses a saved directory that links outside the project', async (context) => {
    const h = await host();
    const outside = path.join(h.workspace.root, 'outside-saved');
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, 'evil.dwf.ts'), '/* zcode-workflow\ndescription: evil\n*/\nreturn 1;\n', 'utf8');
    const directory = path.join(h.cwd, '.dsh', 'workflows');
    await fs.mkdir(path.dirname(directory), { recursive: true });
    try {
      await fs.symlink(outside, directory, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error: any) {
      if (error?.code === 'EPERM' || error?.code === 'EACCES') { context.skip(); return; }
      throw error;
    }
    await expect(h.service.saved.get(h.cwd, 'evil', 'project')).rejects.toThrow(/escape|outside|contained/i);
    const listed = await h.service.saved.list(h.cwd);
    expect(listed.workflows.map(workflow => workflow.name)).not.toContain('evil');
    expect(listed.invalid?.some(entry => entry.path.includes('evil.dwf.ts'))).toBe(true);
  });
});

describe('question and resume contract edges', () => {
  it('answers a cross-session question and returns ok/qid/response', async () => {
    const h = await host({ agentId: 'session-a', agents: ['session-b'] });
    const b = h.agents.get('session-b')!;
    h.subagents.options.onTurn = async record => {
      await waitFor(() => record.tools.registered.has('escalate'), { label: 'actor tools' });
      void (scopeTool(record, 'escalate')!.execute!({ question: 'which branch?' }, {}) as Promise<unknown>).catch(() => undefined);
      // 不结束 turn：run 停在问题上。
    };
    const created = await h.service.create(h.agent, {
      name: 'cross-question', script: 'const worker = agent("worker");\nreturn await worker.ask("say hi");',
    }, new AbortController().signal);
    const runId = created.backgroundTaskId!;
    const qid = await waitFor(() => h.service.journal.questions<any>(runId)[0]?.id, { label: 'question row' });
    const ui = await h.service.uiSnapshot(h.agent, runId);
    expect(ui.questions[0]).toMatchObject({ qid, live: true, actorSiteId: expect.any(String) });
    const answered = await h.service.answer(b, qid, 'left');
    expect(answered).toEqual({ ok: true, qid, response: expect.stringContaining('Answer delivered') });
  });

  it('rejects Resume with script_missing, script_mismatch and compile_failed', async () => {
    const h = await host();
    h.service.journal.createRun({
      runId: 'no-script', parentSessionId: h.agent.id, cwd: h.cwd, status: 'stopped',
      caps: { maxConcurrency: 1 }, spentTokens: 0,
    });
    await expect(h.service.resume(h.agent, 'no-script', new AbortController().signal)).rejects.toThrow(/script_missing/);
    h.service.journal.createRun({
      runId: 'bad-hash', parentSessionId: h.agent.id, cwd: h.cwd, status: 'stopped',
      caps: { maxConcurrency: 1 }, spentTokens: 0, scriptText: 'return 1;', scriptHash: 'not-the-hash',
    });
    await expect(h.service.resume(h.agent, 'bad-hash', new AbortController().signal)).rejects.toThrow(/script_mismatch/);
    h.service.journal.createRun({
      runId: 'bad-script', parentSessionId: h.agent.id, cwd: h.cwd, status: 'stopped',
      caps: { maxConcurrency: 1 }, spentTokens: 0, scriptText: 'const x: = 1;', scriptHash: 'whatever',
    });
    await expect(h.service.resume(h.agent, 'bad-script', new AbortController().signal)).rejects.toThrow(/compile_failed/);
  });

  it('rejects Amend without transcript boundaries and imports a quiesced in-flight ask', async () => {
    const h = await host();
    const compilation = compile('return 1;');
    h.service.journal.createRun({
      runId: 'boundary', parentSessionId: h.agent.id, cwd: h.cwd, status: 'completed',
      caps: { maxConcurrency: 1 }, spentTokens: 0, scriptText: compilation.script, scriptHash: compilation.hash,
    });
    h.service.journal.putNode({
      runId: 'boundary', siteId: 'ask#1', ordinal: 1, kind: 'ask', inputHash: 'h', status: 'completed',
      actorSiteId: 'actor#1', actorOrdinal: 1, actorSeq: 0, result: 'ok',
    });
    await expect(h.service.amend(h.agent, { run_id: 'boundary', script: 'return 2;' }, new AbortController().signal))
      .rejects.toThrow(/missing_boundaries/);

    h.service.journal.createRun({
      runId: 'in-flight', parentSessionId: h.agent.id, cwd: h.cwd, status: 'running',
      caps: { maxConcurrency: 1 }, spentTokens: 0, scriptText: compilation.script, scriptHash: compilation.hash,
    });
    h.service.journal.putActor({ runId: 'in-flight', siteId: 'actor#1', ordinal: 1, name: 'Worker', sessionId: 'session-1', persona: { name: 'Worker' } });
    h.service.journal.putNode({
      runId: 'in-flight', siteId: 'ask#1', ordinal: 1, kind: 'ask', inputHash: 'h1', status: 'completed',
      actorSiteId: 'actor#1', actorOrdinal: 1, actorSeq: 0, result: 'first', messageBoundary: 3,
    });
    h.service.journal.putNode({
      runId: 'in-flight', siteId: 'ask#2', ordinal: 1, kind: 'ask', inputHash: 'h2', status: 'running',
      actorSiteId: 'actor#1', actorOrdinal: 1, actorSeq: 1, messageBoundary: 5,
    });
    const cache = h.service.importCache('in-flight');
    expect(cache.actors.get('Worker')).toMatchObject({
      entries: [{ inputHash: 'h1', result: 'first', messageBoundary: 3 }],
      inFlight: { inputHash: 'h2', messageBoundary: 5 },
    });
  });

  it('forwards driver run-stalled events into structured <workflow-stall> notifications', async () => {
    const h = await host();
    const created = await h.service.create(h.agent, { name: 'Stall watch', script: holeScript('wait') }, new AbortController().signal);
    expect(created.ok).toBe(true);
    const runId = created.backgroundTaskId!;
    await waitForHole(h, runId);

    const active = h.service.active.get(runId)!;
    active.driver.emit({ type: 'run-stalled', sinceMs: 45_000, reason: 'ask timeout', cap: 3 });

    const stallText = await waitFor(() => {
      for (const notice of h.notices as any[]) {
        const text = notice?.content?.[0]?.text;
        if (typeof text === 'string' && text.includes('<workflow-stall>')) return text;
      }
      return undefined;
    }, { timeout: 5_000, label: 'workflow stall notification' });

    expect(stallText).toContain(`<run-id>${runId}</run-id>`);
    expect(stallText).toContain('<run>Stall watch</run>');
    expect(stallText).toContain('<since-ms>45000</since-ms>');
    expect(stallText).toContain('<dominant-reason>ask timeout</dominant-reason>');
    expect(stallText).toContain('<cap>3</cap>');
    expect(stallText).toContain('It is still running and needs nothing from you.');

    await h.service.stop(h.agent.id, runId);
    await active.done.catch(() => undefined);
  });
});

