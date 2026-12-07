import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Context, Service } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from '../src/client/index.js';
import { RemoteCallError, WorkflowCommandIcon, buildTurnCardView, matchesCommandLabel, rpc, selectActiveRuns, sessionStoreFor, useAccess, __resetWorkflowStores, __resetLastRunTabs } from '../src/client/index.js';
import { ApprovalCard, ApprovalDetail, approvalAdjustment } from '../src/client/approval.js';
import { WorkflowTimeline, timelineRun, statusLabel } from '../src/client/timeline.js';
import { computeLedges } from '../src/client/timeline-geometry.js';
import { ZCODE_CSS } from '../src/client/styles.js';
import { DEEPSEEK_WHALE_PATH, WHALE_COLORS, WorkflowWhaleAvatar, agentColor } from '../src/client/whale-avatar.js';
import { WorkflowRunPhaseList } from '../src/client/spine.js';
import { WorkflowArtifactIndex, WorkflowArtifactRow, WorkflowArtifactStrip, ArtifactSheetGlyph } from '../src/client/artifacts-ui.js';
import { ArtifactContentView, ArtifactView, MarkdownText, applyArtifactItems, artifactTextContent, collectReportItems, isMarkdownArtifact, normalizeReportResponse, parseArtifactSpec } from '../src/client/artifacts.js';
import { nodeStatusLabel, RunDetail } from '../src/client/run-detail.js';
import { WorkflowSettingsSection, WorkflowSettingsView } from '../src/client/settings.js';
import { HoleList } from '../src/client/holes.js';
import { QuestionList } from '../src/client/questions.js';
import { ActorTranscript } from '../src/client/transcript.js';
import { WorkflowModelSelect, filterModelGroups, matchesModelQuery, normalizeModelGroups } from '../src/client/model-select.js';
import { activateTabKey, tabListTarget } from '../src/client/a11y.js';

const contexts: Context[] = [];

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
  vi.unstubAllGlobals();
  __resetWorkflowStores();
  client.__resetLastRunTabs();
});

function fixture(withTabs = true) {
  const ctx = new Context();
  contexts.push(ctx);
  const removeStyle = vi.fn();
  const appendStyle = vi.fn();
  vi.stubGlobal('document', {
    createElement: () => ({ dataset: {}, textContent: '', remove: removeStyle }),
    head: { append: appendStyle },
  });
  const registrations = new Map<string, { definition: any; component: any }>();
  const slots = {
    inject: (_name: string, register: () => () => void) => register(),
    register: (definition: { name: string; key?: string; id?: string }, component: any) => {
      const key = `${definition.name}:${definition.key ?? definition.id}`;
      registrations.set(key, { definition, component });
      return () => { registrations.delete(key); };
    },
  };
  const unregisterTab = vi.fn();
  const tabs = { register: vi.fn(() => unregisterTab) };
  const unregisterLocale = vi.fn();
  const locale = { bind: () => (key: string) => key, register: vi.fn(() => unregisterLocale) };
  const connectionCall = vi.fn(async () => ({ ok: true, value: null }));
  const services = {
    connection: { rpc: { call: connectionCall } }, locale, slots,
    sidebarRight: {}, uiWorkspace: {},
    ...(withTabs ? { sidebarRightTabs: tabs } : {}),
  };
  ctx.plugin({ apply(provider) {
    for (const [name, value] of Object.entries(services)) provider.reflect.provide(name, value);
  } });
  const fiber = ctx.plugin(client);
  return { ctx, fiber, tabs, locale, unregisterLocale, unregisterTab, registrations, appendStyle, removeStyle, connectionCall };
}

function fakeConnection(overrides: { list?: any; wait?: any } = {}) {
  const counters = { list: 0, wait: 0, aborted: false };
  const call = vi.fn(async (_api: string, endpoint: string, body: any, signal?: AbortSignal) => {
    expect(endpoint).toBe('dshWorkflow/call');
    const inner = body.args;
    if (inner.endpoint === 'list') {
      counters.list += 1;
      return { ok: true, value: overrides.list ?? { cursor: 0, runs: [], approvals: [] } };
    }
    if (inner.endpoint === 'wait') {
      counters.wait += 1;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => { counters.aborted = true; reject(new Error('aborted')); }, { once: true });
      });
    }
    return { ok: true, value: null };
  });
  const ctx = { get: () => undefined, connection: { rpc: { call } } };
  return { ctx, counters, call };
}

describe('Harness client activation', () => {
  it('activates under the real Cordis service guard and disposes its UI', async () => {
    const { fiber, tabs, locale, unregisterLocale, unregisterTab, registrations, appendStyle, removeStyle, connectionCall } = fixture();
    await vi.waitFor(() => expect(fiber.state).toBe(2));
    // Without WorkflowCenter, the client must not register a panel subscriber that hijacks DSH native approval/request.
    expect(connectionCall).not.toHaveBeenCalled();
    expect(tabs.register).toHaveBeenCalledOnce();
    expect(registrations.size).toBe(7);
    expect(registrations.has('main:dsh-workflow')).toBe(false);
    expect(registrations.has('sidebar.panellist:dsh-workflow')).toBe(false);
    expect(registrations.has('conversation.input.dock:dsh-workflow-dock')).toBe(true);
    expect(registrations.has('conversation.chat.turnTail:dsh-workflow-active-runs')).toBe(true);
    const turnTailDef = registrations.get('conversation.chat.turnTail:dsh-workflow-active-runs')?.definition;
    expect(Object.hasOwn(turnTailDef?.inject?.() ?? {}, 'sessionId')).toBe(false);
    expect(turnTailDef?.inject?.('session-1')?.sessionId).toBe('session-1');
    expect(registrations.has('conversation.approval.detail:dsh-workflow-approval-detail')).toBe(true);
    expect(registrations.get('conversation.approval.detail:dsh-workflow-approval-detail')?.definition.priority).toBe(-1);
    expect(registrations.has('sidebar.right.pane.tab:dsh-workflow-run')).toBe(true);
    expect(registrations.has('sidebar.right.pane.tab.title:dsh-workflow-run')).toBe(true);
    expect(registrations.has('settings.section:dsh-workflow')).toBe(true);
    expect(registrations.has('settings.section.icon:dsh-workflow')).toBe(true);
    expect(appendStyle).toHaveBeenCalledOnce();
    const styleSheet = (appendStyle.mock.calls as unknown as Array<[{ textContent?: string }]>)[0]?.[0]?.textContent;
    expect(styleSheet).toContain(':where(.dwf button,');
    expect(locale.register).toHaveBeenCalledWith('dsh-workflow', {
      de: expect.objectContaining({ 'view.runs': 'Läufe', 'session.select': 'Konversation', 'status.errored': 'Fehlgeschlagen' }),
      en: expect.objectContaining({ 'view.runs': 'Runs', 'session.select': 'Conversation', 'status.errored': 'Errored' }),
      es: expect.objectContaining({ 'view.runs': 'Ejecuciones', 'session.select': 'Conversación', 'status.errored': 'Con error' }),
      fr: expect.objectContaining({ 'view.runs': 'Exécutions', 'session.select': 'Conversation', 'status.errored': 'En erreur' }),
      ja: expect.objectContaining({ 'view.runs': '実行', 'session.select': '会話', 'status.errored': 'エラー' }),
      pt: expect.objectContaining({ 'view.runs': 'Execuções', 'session.select': 'Conversa', 'status.errored': 'Com erro' }),
      ru: expect.objectContaining({ 'view.runs': 'Запуски', 'session.select': 'Диалог', 'status.errored': 'Ошибка' }),
      zh: expect.objectContaining({ 'view.runs': '\u8fd0\u884c', 'session.select': '\u4f1a\u8bdd', 'status.errored': '\u51fa\u9519' }),
    });
    await fiber.dispose();
    expect(registrations.size).toBe(0);
    expect(unregisterTab).toHaveBeenCalledOnce();
    expect(removeStyle).toHaveBeenCalledOnce();
    expect(unregisterLocale).toHaveBeenCalledOnce();
  });

  it('waits for the right sidebar provider before activating', async () => {
    const { ctx, fiber, tabs, appendStyle } = fixture(false);
    await fiber.inertia;
    expect(fiber.state).toBe(0);
    expect(appendStyle).not.toHaveBeenCalled();
    ctx.plugin({ apply(provider) { provider.reflect.provide('sidebarRightTabs', tabs); } });
    await vi.waitFor(() => expect(fiber.state).toBe(2));
    expect(tabs.register).toHaveBeenCalledOnce();
  });
});

describe('rpc', () => {
  it('prefers the generated remote namespace and unwraps RemoteResult', async () => {
    const calls: any[] = [];
    const ctx = {
      get: (name: string) => name === 'remote' ? { dshWorkflow: { get: async (args: any) => { calls.push(args); return { ok: true, value: { runId: args.runId, sessionId: args.sessionId } }; } } } : undefined,
      connection: { rpc: { call: vi.fn() } },
    };
    await expect(rpc(ctx, 's1', 'get', { runId: 'r1' })).resolves.toEqual({ runId: 'r1', sessionId: 's1' });
    expect(calls).toEqual([{ sessionId: 's1', runId: 'r1' }]);
    expect(ctx.connection.rpc.call).not.toHaveBeenCalled();
  });

  it('throws RemoteCallError with the host code and details', async () => {
    const ctx = {
      get: () => ({ dshWorkflow: { stop: async () => ({ ok: false, error: { code: 'workflow/conflict', message: 'already stopped', details: { runId: 'r1' } } }) } }),
      connection: { rpc: { call: vi.fn() } },
    };
    const error = await rpc(ctx, 's1', 'stop', { runId: 'r1' }).catch(cause => cause);
    expect(error).toBeInstanceOf(RemoteCallError);
    expect(error.code).toBe('workflow/conflict');
    expect(error.message).toBe('already stopped');
    expect(error.details).toEqual({ runId: 'r1' });
  });

  it('falls back to the dshWorkflow/call compatibility endpoint', async () => {
    const call = vi.fn(async () => ({ ok: true, value: { cursor: 0, runs: [] } }));
    const ctx = { get: () => undefined, connection: { rpc: { call } } };
    await expect(rpc(ctx, 's1', 'list', { limit: 5 })).resolves.toEqual({ cursor: 0, runs: [] });
    expect(call).toHaveBeenCalledWith('/api', 'dshWorkflow/call', { args: { endpoint: 'list', payload: { sessionId: 's1', limit: 5 } } }, undefined);
  });

  it('derives access from the standard remote and session hooks', () => {
    const Probe = (props: any) => {
      const allowed = useAccess(props, 's1', 'stop');
      return React.createElement('span', null, allowed ? 'yes' : 'no');
    };
    const allowed = renderToStaticMarkup(React.createElement(Probe, {
      useRemoteAccess: (action: string) => action === 'dshWorkflow/stop',
      useSessionAccess: (id: string, action: string) => id === 's1' && action === 'dshWorkflow/stop',
    }));
    expect(allowed).toContain('yes');
    const denied = renderToStaticMarkup(React.createElement(Probe, {
      useRemoteAccess: () => true,
      useSessionAccess: () => false,
    }));
    expect(denied).toContain('no');
  });
});

describe('shared session polling', () => {
  it('runs exactly one list+wait loop for every subscriber of a session', async () => {
    __resetWorkflowStores();
    const { ctx, counters } = fakeConnection();
    const store = sessionStoreFor(ctx, 's1');
    store.retain();
    store.retain();
    expect(sessionStoreFor(ctx, 's1')).toBe(store);
    await vi.waitFor(() => expect(counters.list).toBe(1));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(counters.list).toBe(1);
    expect(counters.wait).toBe(1);
    store.release();
    store.release();
    await vi.waitFor(() => expect(counters.aborted).toBe(true));
    store.retain();
    await vi.waitFor(() => expect(counters.list).toBe(2));
    store.release();
  });
});

describe('turn card model', () => {
  const t = (key: string, params?: Record<string, unknown>) => {
    if (key === 'chat.progress') return `${params?.settled}/${params?.observed} steps`;
    if (key === 'status.errored') return 'Errored';
    return key;
  };

  it('reads progress, actors, chips and the last event from the list UI row', () => {
    const row = {
      runId: 'r1',
      label: 'Review run',
      status: 'running',
      progress: { nodesObserved: 5, nodesSettled: 3, nodesRunning: 1, nodesFailed: 0 },
      actorsSummary: [
        { name: 'planner', state: 'done' }, { name: 'coder', state: 'executing' },
        { name: 'tester', state: 'waiting' }, { name: 'a', state: 'idle' },
        { name: 'b', state: 'idle' }, { name: 'c', state: 'idle' }, { name: 'dropped', state: 'idle' },
      ],
      pendingQuestionCount: 2,
      holeCount: 1,
      lastEvent: { type: 'node-settled', at: 1700000000000 },
    };
    const view = buildTurnCardView(row, t);
    expect(view.progressLabel).toBe('3/5 steps');
    expect(view.actors).toHaveLength(6);
    expect(view.actors[1]).toEqual({ name: 'coder', state: 'executing' });
    expect(view.pendingQuestions).toBe(2);
    expect(view.holes).toBe(1);
    expect(view.lastEventType).toBe('node-settled');
    expect(view.error).toBe('');
  });

  it('shows the errored status as the card error when no message exists', () => {
    const view = buildTurnCardView({ runId: 'r2', status: 'errored', progress: { nodesObserved: 1, nodesSettled: 0 } }, t);
    expect(view.error).toBe('Errored');
  });

  it('keeps only live and resumable runs', () => {
    const runs = [
      { runId: 'a', status: 'running', updatedAt: 2 },
      { runId: 'b', status: 'completed', updatedAt: 5 },
      { runId: 'c', status: 'stopped', stopReason: 'superseded', updatedAt: 4 },
      { runId: 'd', status: 'stopped', stopReason: 'user', updatedAt: 1 },
      { runId: 'e', status: 'pending', updatedAt: 3 },
    ];
    expect(selectActiveRuns(runs).map(run => run.runId)).toEqual(['e', 'a', 'd']);
  });
});

describe('run tab identity', () => {
  it('falls back to the last remembered session and run when navigation params are gone', () => {
    client.rememberRun('s1', 'r1');
    expect(client.resolveRunTabIdentity(undefined, undefined, '')).toEqual({ sessionId: 's1', runId: 'r1' });
    expect(client.resolveRunTabIdentity({ sessionId: 's1', runId: 'r2' }, undefined, '')).toEqual({ sessionId: 's1', runId: 'r2' });
    expect(client.resolveRunTabIdentity(undefined, 's1', 'r3')).toEqual({ sessionId: 's1', runId: 'r3' });
    expect(client.resolveRunTabIdentity(undefined, 'other', '')).toEqual({ sessionId: 'other', runId: '' });
  });

  it('restores the remembered session and run from storage after a renderer reload', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, String(value)); },
      removeItem: (key: string) => { values.delete(key); },
      clear: () => values.clear(),
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() { return values.size; },
    });
    __resetLastRunTabs();
    client.rememberRun('s1', 'r1');
    expect(client.lastRunFor('s1')).toBe('r1');
    __resetLastRunTabs();
    expect(client.lastRunFor('s1'), 'the in-memory map must not be the only source').toBe('r1');
    expect(client.resolveRunTabIdentity(undefined, undefined, '')).toEqual({ sessionId: 's1', runId: 'r1' });
    expect(client.lastRunFor('s2')).toBe('');
    __resetLastRunTabs();
    values.clear();
  });
});

describe('accessible keyboard and screen-reader affordances', () => {
  it('moves tab focus with arrows, wraps, and supports Home/End', () => {
    expect(tabListTarget('ArrowRight', 0, 3)).toBe(1);
    expect(tabListTarget('ArrowRight', 2, 3)).toBe(0);
    expect(tabListTarget('ArrowLeft', 0, 3)).toBe(2);
    expect(tabListTarget('Home', 2, 3)).toBe(0);
    expect(tabListTarget('End', 0, 3)).toBe(2);
    expect(tabListTarget('Tab', 1, 3)).toBeUndefined();
    expect(tabListTarget('ArrowRight', -1, 3)).toBeUndefined();
  });

  it('activates the next tab and focuses its button on keydown', () => {
    let selected = '';
    const focused: number[] = [];
    const preventDefault = vi.fn();
    activateTabKey(
      { key: 'ArrowRight', preventDefault, currentTarget: { querySelectorAll: () => [{ focus: () => focused.push(0) }, { focus: () => focused.push(1) }] } },
      ['runs', 'saved'],
      'runs',
      key => { selected = key; },
    );
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(selected).toBe('saved');
    expect(focused).toEqual([1]);
  });

  it('does not hijack an unrelated key', () => {
    const preventDefault = vi.fn();
    activateTabKey({ key: 'Tab', preventDefault }, ['runs', 'saved'], 'runs', () => { throw new Error('must not select'); });
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('announces the run status through a polite live region', () => {
    const html = renderToStaticMarkup(React.createElement(RunDetail, {
      run: { runId: 'run-1', status: 'running' },
      snapshot: { nodes: [], usage: {} },
      t: (key: string) => key,
      rpc: async () => ({}),
      access: {},
    }));
    expect(html).toContain('data-testid="run-status-live"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('a11y.runStatus');
  });
});

describe('timeline mapping', () => {
  it('maps live questions to the pending-question shape the timeline model consumes', () => {
    const run = timelineRun({
      questions: [
        { qid: 'q1', actorSiteId: 'agent#1', actorOrdinal: 1, askedAt: 1, question: 'why?', context: 'ctx', live: true },
        { qid: 'q2', actorSiteId: 'agent#2', actorOrdinal: 1, askedAt: 2, question: 'old', live: false },
      ],
      holes: [{ siteId: 'hole#1', state: 'waiting' }],
    });
    expect(run.pendingQuestions).toEqual([{ qid: 'q1', actorSiteId: 'agent#1', actorOrdinal: 1, askedAt: 1, question: 'why?', context: 'ctx' }]);
    expect(run.holes).toEqual([{ siteId: 'hole#1', state: 'waiting' }]);
  });

  it('translates known statuses and falls back to the raw token', () => {
    expect(statusLabel('errored', (key: string) => key === 'status.errored' ? '出错' : key)).toBe('出错');
    expect(statusLabel('mystery', (key: string) => key)).toBe('mystery');
    expect(nodeStatusLabel({ phase: 'settled', outcome: 'failed' })).toBe('errored');
    expect(nodeStatusLabel({ phase: 'executing' })).toBe('running');
    expect(nodeStatusLabel({ phase: 'queued' })).toBe('pending');
  });
});

describe('artifact presets', () => {
  it('parses a chart spec and folds report items into points and a baseline', () => {
    const spec = parseArtifactSpec('chart', { type: 'line', x: 'round', y: ['latency'], baseline: 'budget' });
    expect(spec).toBeTruthy();
    const items = [
      { sequence: 1, siteId: 'agent#1', ordinal: 1, item: { round: 1, latency: 10, budget: 8 } },
      { sequence: 2, siteId: 'agent#1', ordinal: 1, item: { round: 2, latency: 6, budget: 8 } },
    ];
    const model = applyArtifactItems('chart', spec!, items);
    expect(model.kind).toBe('chart');
    if (model.kind === 'chart') {
      expect(model.points).toHaveLength(2);
      expect(model.points[1].values).toEqual([6]);
      expect(model.baseline).toMatchObject({ value: 8, label: 'budget' });
    }
  });

  it('collects report rows from stored snapshot events by artifact id', () => {
    const snapshot = {
      events: [
        { sequence: 4, timeCreated: 1, event: { type: 'report', artifactId: 'perf', item: { n: 1 }, instance: { siteId: 'agent#1', ordinal: 2 } } },
        { sequence: 5, timeCreated: 2, event: { type: 'report', artifactId: 'other', item: { n: 2 }, instance: { siteId: 'agent#1', ordinal: 2 } } },
      ],
    };
    expect(collectReportItems(snapshot, 'perf')).toEqual([{ sequence: 4, siteId: 'agent#1', ordinal: 2, item: { n: 1 } }]);
  });
});

describe('ApprovalCard', () => {
  const graph = {
    phases: [{ id: 'phase#1', name: 'Plan' }, { id: 'phase#2', name: 'Build' }],
    participants: [],
    steps: [{ id: 'ask#1', kind: 'ask', phase: 'phase#1', lane: 'agent#1', label: 'Ask' }],
    lanes: [{ id: 'agent#1', laneClass: 'agent' }],
    holes: [],
    phaseEdges: [{ from: 'phase#1', to: 'phase#2' }],
  };

  function render(approval: any) {
    return renderToStaticMarkup(React.createElement(ApprovalCard, {
      approval,
      t: (key: string) => key,
      rpc: async () => ({}),
      onChanged: () => {},
      onError: () => {},
    }));
  }

  it('renders the timeline instead of raw graph JSON', () => {
    const html = render({
      id: 'a1', operation: 'create', name: 'Demo', script: 'return 1;', graph,
      holes: [{ siteId: 'hole#1', name: 'Draft', type: 'function', state: 'waiting' }],
      maxConcurrency: 4, defaultConcurrency: 2, subagentModel: 'provider/model',
      adjustable_settings: { subagent_model: true }, allowAlways: 'session',
    });
    expect(html).toContain('data-testid="workflow-timeline"');
    expect(html).toContain('Plan');
    expect(html).toContain('Draft');
    expect(html).toContain('approval.allow');
    expect(html).toContain('>approval.allowSession<');
    expect(html).toContain('approval.adjust.concurrency');
    expect(html).toContain('provider/model');
    expect(html).not.toContain('phaseEdges');
    expect(html).not.toContain('&quot;phases&quot;');
  });

  it('hides Always allow when the operation asks every time', () => {
    const html = render({
      id: 'a2', operation: 'save', name: 'Save', script: 'return 1;', graph,
      holes: [], maxConcurrency: 1, defaultConcurrency: 1,
      adjustable_settings: { subagent_model: false }, allowAlways: false,
    });
    expect(html).not.toContain('>approval.allowSession<');
    expect(html).toContain('approval.allow');
  });

  it('shows only the script for a zero-step graph', () => {
    const html = render({
      id: 'a3', operation: 'create', name: 'Empty', script: 'return 1;',
      graph: { phases: [], participants: [], steps: [], lanes: [], holes: [], phaseEdges: [] },
      holes: [], maxConcurrency: 1, defaultConcurrency: 1, allowAlways: 'session',
    });
    expect(html).not.toContain('data-testid="workflow-timeline"');
    expect(html).toContain('approval.noStations');
    expect(html).toContain('return 1;');
  });

  it('does not throw when the graph is missing and keeps the script visible', () => {
    const html = render({
      id: 'a4', operation: 'create', name: 'No graph', script: 'return 2;',
      holes: [], maxConcurrency: 1, defaultConcurrency: 1, allowAlways: 'session',
    });
    expect(html).toContain('data-testid="approval-source"');
    expect(html).toContain('return 2;');
    expect(html).not.toContain('data-testid="workflow-timeline"');
  });
});

describe('ApprovalCard adjustable settings', () => {
  const graph = {
    phases: [{ id: 'phase#1', name: 'Plan' }],
    participants: [],
    steps: [{ id: 'ask#1', kind: 'ask', phase: 'phase#1', lane: 'agent#1', label: 'Ask' }],
    lanes: [{ id: 'agent#1', laneClass: 'agent' }],
    holes: [],
    phaseEdges: [],
  };

  function render(approval: any) {
    return renderToStaticMarkup(React.createElement(ApprovalCard, {
      approval,
      t: (key: string) => key,
      rpc: async () => ({}),
      onChanged: () => {},
      onError: () => {},
    }));
  }

  it('renders both controls only when the host marks them adjustable', () => {
    const adjustable = render({
      id: 'c1', operation: 'create', name: 'Create', script: 'return 1;', graph,
      holes: [], maxConcurrency: 2, defaultConcurrency: 2,
      adjustable_settings: { subagent_model: true, concurrency_ceiling: 2 }, allowAlways: 'session',
    });
    expect(adjustable).toContain('approval-concurrency-control');
    expect(adjustable).toContain('dwf-approval-model-input');

    const fixed = render({
      id: 'c2', operation: 'fill', name: 'Fill', script: 'return 1;', graph,
      holes: [], maxConcurrency: 3, defaultConcurrency: 3,
      adjustable_settings: { subagent_model: false }, allowAlways: false,
    });
    expect(fixed).not.toContain('approval-concurrency-control');
    expect(fixed).not.toContain('approval.adjust.increase');
    expect(fixed).not.toContain('dwf-approval-model-input');
    expect(fixed).toContain('approval-concurrency-readonly');
  });

  it('sends an adjustment only for adjustable fields that changed', () => {
    const create = {
      maxConcurrency: 2, defaultConcurrency: 2, subagentModel: 'provider/one',
      adjustable_settings: { subagent_model: true, concurrency_ceiling: 2 },
    };
    expect(approvalAdjustment(create, { concurrency: 5, model: 'provider/two' })).toEqual({
      max_concurrency: 5,
      subagent_model: 'provider/two',
    });
    expect(approvalAdjustment(create, { concurrency: 2, model: 'provider/one' })).toBeUndefined();
    const evalApproval = {
      maxConcurrency: 2, defaultConcurrency: 2,
      adjustable_settings: { subagent_model: false },
    };
    expect(approvalAdjustment(evalApproval, { concurrency: 9, model: 'provider/two' })).toBeUndefined();
  });
});

describe('native approval detail', () => {
  const graph = {
    phases: [{ id: 'phase#1', name: 'Plan' }],
    participants: [],
    steps: [{ id: 'ask#1', kind: 'ask', phase: 'phase#1', lane: 'agent#1', label: 'Ask' }],
    lanes: [{ id: 'agent#1', laneClass: 'agent' }],
    holes: [],
    phaseEdges: [],
  };

  it('renders the rich payload without its own allow/deny actions', () => {
    const html = renderToStaticMarkup(React.createElement(ApprovalCard, {
      approval: {
        id: 'native-1', operation: 'create', name: 'Native', script: 'return 1;', graph,
        holes: [], maxConcurrency: 2, defaultConcurrency: 2,
        adjustable_settings: { subagent_model: true, concurrency_ceiling: 2 },
        allowAlways: 'session', native: true,
      },
      t: (key: string) => key,
      rpc: async () => ({}),
      onChanged: () => {},
      onError: () => {},
    }));
    expect(html).toContain('data-variant="detail"');
    expect(html).toContain('data-testid="approval-graph"');
    expect(html).toContain('Plan');
    expect(html).toContain('approval.adjust.apply');
    expect(html).toContain('approval.nativeHint');
    expect(html).not.toContain('>approval.allow<');
    expect(html).not.toContain('approval.deny');
    expect(html).not.toContain('approval.allowSession');
  });

  it('keeps the dsh command detail for a non-workflow approval', () => {
    const html = renderToStaticMarkup(React.createElement(ApprovalDetail, {
      ctx: {}, t: (key: string) => key, sessionId: 'parent', callId: 'call-1',
      useChat: (selector: any) => selector({
        nodes: new Map([['n1', {
          kind: 'tool-call',
          data: { root: { callId: 'call-1', phase: 'start', argsRaw: JSON.stringify({ command: 'ls -la' }) } },
        }]]),
      }),
    }));
    expect(html).toContain('data-testid="approval-command"');
    expect(html).toContain('ls -la');
  });

  it('renders nothing when the call has no command and no workflow preview', () => {
    const html = renderToStaticMarkup(React.createElement(ApprovalDetail, {
      ctx: {}, t: (key: string) => key, sessionId: 'parent', callId: 'call-2',
    }));
    expect(html).toBe('');
  });
});

describe('artifact presets', () => {
  it('treats a file-kind text/markdown artifact as inline markdown', () => {
    expect(isMarkdownArtifact('markdown', undefined)).toBe(true);
    expect(isMarkdownArtifact('file', 'text/markdown; charset=utf-8')).toBe(true);
    expect(isMarkdownArtifact('file', 'text/plain')).toBe(false);
    expect(artifactTextContent('file', 'text/plain')).toBe(true);
    expect(artifactTextContent('file', 'application/json')).toBe(true);
    expect(artifactTextContent('file', 'image/png')).toBe(false);
    const html = renderToStaticMarkup(React.createElement(MarkdownText, { text: '# Title\n\nBody **bold**' }));
    expect(html).toContain('dwf-markdown');
    expect(html).toContain('Title');
    expect(html).toContain('<strong>bold</strong>');
  });

  it('renders a text/markdown file artifact inline, not as a download-only card', () => {
    const html = renderToStaticMarkup(React.createElement(ArtifactContentView, {
      kind: 'file',
      contentType: 'text/markdown; charset=utf-8',
      text: '# GUI 验证\n\n正文 **可见**',
      url: 'blob:artifact',
      title: 'GUI 验证',
      t: (key: string) => key,
    }));
    expect(html).toContain('data-testid="artifact-markdown"');
    expect(html).toContain('dwf-artifact-body');
    expect(html).toContain('正文');
    expect(html).toContain('<strong>可见</strong>');
    expect(html).toContain('artifacts.download');
  });

  function renderArtifact(kind: string, spec: unknown, items: any[]) {
    const snapshot = {
      events: items.map((item, index) => ({
        sequence: index + 1,
        event: { type: 'report', artifactId: 'art', item, instance: { siteId: 'agent#1', ordinal: 1 } },
      })),
    };
    return renderToStaticMarkup(React.createElement(ArtifactView, {
      artifact: { id: 'art', kind, version: 1, title: 'Artifact', itemCount: items.length },
      node: { result: { id: 'art', kind, version: 1, spec } },
      snapshot,
      runId: 'r1',
      rpc: async () => ({}),
      t: (key: string) => key,
    }));
  }

  it('renders a line chart with a baseline on a log scale', () => {
    const html = renderArtifact('chart', { type: 'line', x: 'round', y: ['v'], baseline: 'budget', scale: 'log' }, [
      { round: 1, v: 10, budget: 5 },
      { round: 2, v: 100, budget: 5 },
    ]);
    expect(html).toContain('data-testid="artifact-chart"');
    expect(html).toContain('data-type="line"');
    expect(html).toContain('data-scale="log"');
    expect(html).toContain('artifact-chart-baseline');
    expect(html).toContain('data-field="v"');
  });

  it('renders a keyed table as an upsert with one row per key', () => {
    const html = renderArtifact('table', { columns: ['name', 'score'], key: 'name' }, [
      { name: 'a', score: 1 },
      { name: 'a', score: 2 },
      { name: 'b', score: 3 },
    ]);
    expect(html).toContain('data-testid="artifact-table"');
    expect((html.match(/<tr/g) ?? []).length).toBe(3);
    expect(html).toContain('>2<');
  });

  it('renders metric tiles from the last value that carried each field', () => {
    const html = renderArtifact('metrics', { metrics: ['p99', 'qps'] }, [
      { p99: 1, qps: 10 },
      { p99: 2 },
    ]);
    expect(html).toContain('data-testid="artifact-metrics"');
    expect(html).toContain('data-field="p99"');
    expect(html).toContain('>2<');
    expect(html).toContain('>10<');
  });

  it('renders a board with declared columns plus an Other column for unknown statuses', () => {
    const html = renderArtifact('board', {
      key: 'id', status: 'state', columns: ['open', 'done'], cardTitle: 'title', detail: ['owner'],
    }, [
      { id: '1', state: 'open', title: 'One', owner: 'me' },
      { id: '2', state: 'weird', title: 'Two' },
    ]);
    expect(html).toContain('data-testid="artifact-board"');
    expect(html).toContain('data-column="open"');
    expect(html).toContain('data-column="done"');
    expect(html).toContain('data-column="__other__"');
    expect(html).toContain('data-card="1"');
  });

  it('drops non-positive points on a log scale and keeps the truncated marker', () => {
    const spec = parseArtifactSpec('chart', { x: 'round', y: ['v'], scale: 'log' });
    const model = applyArtifactItems('chart', spec!, [
      { sequence: 1, siteId: 'agent#1', ordinal: 1, item: { round: 1, v: -1 } },
      { sequence: 2, siteId: 'agent#1', ordinal: 1, item: { round: 2, v: 10 } },
    ]);
    expect(model.kind).toBe('chart');
    if (model.kind === 'chart') expect(model.points[0].values).toEqual([null]);
    const normalized = normalizeReportResponse({ items: [{ item: { a: 1 } }], truncated: true });
    expect(normalized.truncated).toBe(true);
    expect(normalized.items).toMatchObject([{ sequence: 0, siteId: 'report', ordinal: 0, item: { a: 1 } }]);
  });
});

describe('hole and question lists', () => {
  const t = (key: string) => key;

  it('keeps each hole card independent and shows id/name/type/waited/prompt/draft/line', () => {
    const renderHoles = (holes: any[]) => renderToStaticMarkup(React.createElement(HoleList, {
      holes, now: 10_000, onFill: async () => {}, t,
    }));
    const first = renderHoles([{
      siteId: 'hole#1', name: 'Draft', type: 'function', state: 'waiting',
      since: 5_000, prompt: 'Implement the parser', draftPath: '/run/draft.ts', line: 12,
    }]);
    const second = renderHoles([{ siteId: 'hole#2', name: 'Other', type: 'value', state: 'waiting', since: 9_000 }]);
    expect(first).toContain('data-hole="hole#1"');
    expect(first).not.toContain('hole#2');
    expect(second).toContain('data-hole="hole#2"');
    expect(second).not.toContain('hole#1');
    expect(first).toContain('Draft');
    expect(first).toContain('hole#1');
    expect(first).toContain('function');
    expect(first).toContain('holes.waited');
    expect(first).toContain('Implement the parser');
    expect(first).toContain('/run/draft.ts');
    expect(first).toContain('holes.line');
    expect((first.match(/<textarea/g) ?? []).length).toBe(1);
    const two = renderHoles([
      { siteId: 'hole#1', name: 'One', state: 'waiting' },
      { siteId: 'hole#2', name: 'Two', state: 'waiting' },
    ]);
    expect((two.match(/<textarea/g) ?? []).length).toBe(2);
  });

  it('keeps each question row independent and makes non-live rows read-only', () => {
    const renderQuestions = (questions: any[], live = true) => renderToStaticMarkup(React.createElement(QuestionList, {
      questions, live, now: 10_000, onAnswer: async () => {}, t,
    }));
    const first = renderQuestions([{ qid: 'q1', question: 'first?', actorSiteId: 'agent#1', actorOrdinal: 1, askedAt: 5_000, live: true }]);
    const second = renderQuestions([{ qid: 'q2', question: 'second?', actorSiteId: 'agent#2', actorOrdinal: 1, askedAt: 5_000, live: true }]);
    expect(first).toContain('data-qid="q1"');
    expect(first).not.toContain('q2');
    expect(second).toContain('data-qid="q2"');
    expect(second).not.toContain('q1');
    expect(first).toContain('agent#1@1');
    expect(first).toContain('questions.waited');
    const two = renderQuestions([
      { qid: 'q1', question: 'first?', live: true },
      { qid: 'q2', question: 'second?', live: true },
    ]);
    expect((two.match(/<input/g) ?? []).length).toBe(2);
    const stale = renderQuestions([{ qid: 'q3', question: 'old?', live: false }], false);
    expect(stale).toContain('questions.unavailable');
    expect(stale).toContain('questions.readonly');
    expect(stale).not.toContain('<input');
  });
});

describe('actor transcript', () => {
  const t = (key: string) => key;
  const transcript = {
    events: [
      { seq: 1, time: 1_700_000_000_000, type: 'user/message', data: { message: { content: [{ type: 'text', text: 'hello there' }] } } },
      { seq: 2, time: 1_700_000_001_000, type: 'assistant/message', data: { message: { content: 'working on it' } } },
      { seq: 3, time: 1_700_000_002_000, type: 'tool/call', data: { name: 'read', arguments: { path: 'a.ts' } } },
      { seq: 4, time: 1_700_000_003_000, type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'file body' }] } } },
      { seq: 5, time: 1_700_000_004_000, type: 'turn/end', data: { turn: 1 } },
    ],
  };

  it('renders user/assistant messages, tool rows and turn dividers', () => {
    const html = renderToStaticMarkup(React.createElement(ActorTranscript, { transcript, t }));
    expect(html).toContain('transcript.user');
    expect(html).toContain('hello there');
    expect(html).toContain('transcript.assistant');
    expect(html).toContain('working on it');
    expect(html).toContain('data-testid="transcript-tool-call"');
    expect(html).toContain('read');
    expect(html).toContain('a.ts');
    expect(html).toContain('data-testid="transcript-tool-result"');
    expect(html).toContain('file body');
    expect(html).toContain('transcript.turn');
  });

  it('renders loading, empty and error states', () => {
    expect(renderToStaticMarkup(React.createElement(ActorTranscript, { loading: true, t }))).toContain('transcript.loading');
    expect(renderToStaticMarkup(React.createElement(ActorTranscript, { transcript: { events: [] }, t }))).toContain('transcript.empty');
    expect(renderToStaticMarkup(React.createElement(ActorTranscript, { error: 'boom', t }))).toContain('boom');
  });
});

describe('run detail', () => {
  const t = (key: string) => key;

  function renderDetail({ run = {}, snapshot = {}, access, initialSection }: any = {}) {
    const fullRun = { runId: 'r1', status: 'running', name: 'Run', ...run };
    const fullSnapshot = {
      nodes: [], events: [], questions: [], holes: [],
      meta: { graph: { steps: [] }, createdAt: 1_700_000_000_000 },
      usage: { spentTokens: 0, nodesObserved: 0, nodesSettled: 0, nodesRunning: 0, nodesFailed: 0 },
      ...snapshot,
    };
    return renderToStaticMarkup(React.createElement(RunDetail, {
      run: fullRun,
      snapshot: fullSnapshot,
      t,
      rpc: async () => ({}),
      access,
      ...(initialSection ? { initialSection } : {}),
    }));
  }

  it('shows the snapshot script text in the Source section', () => {
    const html = renderDetail({ snapshot: { scriptText: 'const answer = 42;' }, initialSection: 'source' });
    expect(html).toContain('const answer = 42;');
    expect(html).not.toContain('source.unavailable');
  });

  it('shows the terminal error, stop reason and lineage without a Resume for superseded runs', () => {
    const errored = renderDetail({ run: { status: 'errored' }, snapshot: { error: { code: 'CompileError', message: 'unexpected token' } } });
    expect(errored).toContain('run.resultErrored');
    expect(errored).toContain('unexpected token');
    expect(errored).toContain('CompileError');

    const superseded = renderDetail({ run: { status: 'stopped', stopReason: 'superseded', supersededBy: 'r2' } });
    expect(superseded).toContain('run.supersededBy');
    expect(superseded).toContain('run.resultStopped');
    expect(superseded).toContain('superseded');
    expect(superseded).not.toContain('aria-label="run.resume"');

    const resumable = renderDetail({ run: { status: 'stopped', stopReason: 'user' } });
    expect(resumable).toContain('aria-label="run.resume"');
  });

  it('groups steps by phase and opens running and errored steps by default', () => {
    const html = renderDetail({
      initialSection: 'steps',
      snapshot: {
        nodes: [
          { kind: 'ask', siteId: 'agent#1', ordinal: 1, phaseName: 'Plan', phase: 'executing', status: 'running', name: 'Planner' },
          { kind: 'ask', siteId: 'agent#1', ordinal: 2, phaseName: 'Build', phase: 'settled', outcome: 'failed', status: 'failed', name: 'Builder', failure: { code: 'E1', message: 'builder failed' } },
        ],
      },
    });
    expect(html).toContain('dwf-phase-title');
    expect(html).toContain('Plan');
    expect(html).toContain('Build');
    expect(html).toContain('builder failed');
    expect((html.match(/open=""/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('reads stored event type, sequence and time', () => {
    const html = renderDetail({
      initialSection: 'events',
      snapshot: { events: [{ sequence: 7, timeCreated: 1_700_000_000_000, event: { type: 'node-settled', siteId: 'agent#1' } }] },
    });
    expect(html).toContain('#7');
    expect(html).toContain('node-settled');
  });

  it('wires questions and holes from the snapshot', () => {
    const html = renderDetail({
      snapshot: {
        questions: [{ qid: 'q1', question: 'why?', actorSiteId: 'agent#1', actorOrdinal: 1, askedAt: 1, live: true }],
        holes: [{ siteId: 'hole#1', name: 'Draft', type: 'function', state: 'waiting', prompt: 'implement me', draftPath: '/d.ts', line: 3 }],
      },
    });
    expect(html).toContain('data-testid="run-questions"');
    expect(html).toContain('q1');
    expect(html).toContain('data-testid="run-holes"');
    expect(html).toContain('hole#1');
    expect(html).toContain('implement me');
  });

  it('disables Stop when the access hook denies it', () => {
    const html = renderDetail({ access: { stop: false } });
    expect(html).toMatch(/aria-label="run\.stop" disabled=""/);
  });

  it('never stays on the loading line when the snapshot request failed', () => {
    const html = renderToStaticMarkup(React.createElement(RunDetail, {
      run: { runId: 'dwfrun-1', status: 'stopped' },
      snapshot: undefined,
      t,
      rpc: async () => ({}),
      loadError: 'Workflow request failed',
      loadErrorCode: 'workflow/error',
    }));
    expect(html).toContain('data-testid="run-load-state"');
    expect(html).toContain('errors.title');
    expect(html).toContain('Workflow request failed');
    expect(html).not.toContain('loading');
    expect(html).toContain('refresh');
  });

  it('offers to open the owning conversation when the run belongs to a closed one', () => {
    const html = renderToStaticMarkup(React.createElement(RunDetail, {
      run: { runId: 'dwfrun-1', status: 'stopped' },
      snapshot: undefined,
      t,
      rpc: async () => ({}),
      loadError: 'The owning DSH session must be open',
      loadErrorCode: 'workflow/session-closed',
      ownerSessionId: 'session-c2da7f40',
      onOpenSession: () => {},
    }));
    expect(html).toContain('errors.sessionClosedTitle');
    expect(html).toContain('errors.sessionClosedBody');
    expect(html).toContain('errors.openSession');
    expect(html).toContain('data-testid="run-load-state"');
    expect(html).not.toContain('loading');
  });

  it('still shows the plain loading line before the first answer arrives', () => {
    const html = renderToStaticMarkup(React.createElement(RunDetail, {
      run: { runId: 'dwfrun-1', status: 'running' },
      snapshot: undefined,
      t,
      rpc: async () => ({}),
    }));
    expect(html).toContain('loading');
    expect(html).not.toContain('data-testid="run-load-state"');
  });
});

describe('tab title, model select, and dock UX fixes', () => {
  const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key);

  it('renders a clean tab title without hex runId suffixes', async () => {
    const { fiber, registrations } = fixture();
    await vi.waitFor(() => expect(fiber.state).toBe(2));
    const TabTitle = registrations.get('sidebar.right.pane.tab.title:dsh-workflow-run')?.component;
    expect(TabTitle).toBeTypeOf('function');

    const fallbackHtml = renderToStaticMarkup(React.createElement(TabTitle, {
      useTabInfo: () => ({ tab: { navigation: { params: { sessionId: 's1', runId: 'dwfrun-edb6a8ff1122' } } } }),
      t,
    }));
    expect(fallbackHtml).toContain('run.title');
    expect(fallbackHtml).not.toContain('edb6a8');

    const namedHtml = renderToStaticMarkup(React.createElement(TabTitle, {
      useTabInfo: () => ({ tab: { navigation: { params: { sessionId: 's1', runId: 'dwfrun-edb6a8ff1122', runName: 'USTC 检索审计' } } } }),
      t,
    }));
    expect(namedHtml).toContain('USTC 检索审计');
    expect(namedHtml).not.toContain('edb6a8');
  });

  it('renders WorkflowModelSelect with provider groups and reasoning effort selector', () => {
    const groups = normalizeModelGroups([
      {
        id: 'deepseek',
        name: 'DeepSeek',
        models: [
          {
            id: 'deepseek-reasoner',
            name: 'DeepSeek Reasoner',
            reasoning: {
              defaultEffort: 'high',
              efforts: [
                { id: 'medium', name: 'Medium' },
                { id: 'high', name: 'High' },
              ],
            },
          },
        ],
      },
    ]);
    expect(groups).toHaveLength(1);
    const html = renderToStaticMarkup(React.createElement(WorkflowModelSelect, {
      ariaLabel: 'Subagent model',
      value: 'deepseek/deepseek-reasoner$high',
      groups,
      inheritLabel: 'Follow session',
      onChange: () => {},
      testId: 'test-model-select',
    }));
    expect(html).toContain('data-testid="test-model-select"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).not.toContain('dwf-model-trigger-ic');
    expect(html).not.toContain('data-icon="dsh-ui-');
    expect(html).toContain('DeepSeek Reasoner');
    expect(html).toContain('class="dwf-model-effort"');
    expect(html).toContain('High');

    const multiGroups = normalizeModelGroups([
      {
        id: 'deepseek',
        name: 'DeepSeek',
        models: [
          { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', description: 'Reasoning specialist' },
          { id: 'deepseek-chat', name: 'DeepSeek Chat', description: 'Fast general chat' },
        ],
      },
      {
        id: 'anthropic',
        name: 'Anthropic',
        models: [
          { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', description: 'Balanced coding model' },
        ],
      },
    ]);
    expect(filterModelGroups(multiGroups, '')).toHaveLength(2);
    expect(filterModelGroups(multiGroups, 'sonnet').map((g) => g.models.map((m) => m.id))).toEqual([['claude-sonnet-4']]);
    expect(filterModelGroups(multiGroups, 'deepseek fast').map((g) => g.models.map((m) => m.id))).toEqual([['deepseek-chat']]);
    expect(
      filterModelGroups(multiGroups, '前端', { 'anthropic/claude-sonnet-4': '适合前端 UI 开发' }).map((g) => g.models.map((m) => m.id)),
    ).toEqual([['claude-sonnet-4']]);
    expect(filterModelGroups(multiGroups, 'nonexistent-model-xyz')).toEqual([]);
    expect(matchesModelQuery('auto select', 'Main session model auto-select')).toBe(true);
    expect(matchesModelQuery('missing', 'Follow session')).toBe(false);

    const autoHtml = renderToStaticMarkup(React.createElement(WorkflowModelSelect, {
      ariaLabel: 'Subagent model',
      value: 'auto',
      groups,
      inheritLabel: 'Follow session',
      autoOption: { value: 'auto', label: 'Main session auto-select', description: 'Pick models per task' },
      onChange: () => {},
      testId: 'test-model-select',
    }));
    expect(autoHtml).toContain('Main session auto-select');
    expect(autoHtml).toContain('title="Pick models per task"');
    expect(autoHtml).not.toContain('dwf-model-trigger-ic');
    expect(autoHtml).not.toContain('dwf-mono">auto<');

    const inheritHtml = renderToStaticMarkup(React.createElement(WorkflowModelSelect, {
      ariaLabel: 'Subagent model',
      value: '',
      groups,
      inheritLabel: 'Follow session',
      onChange: () => {},
      testId: 'test-model-select',
    }));
    expect(inheritHtml).toContain('Follow session');
    expect(inheritHtml).not.toContain('dwf-model-trigger-ic');
  });

  it('selects live runs first and latest recent terminal run for the composer dock', () => {
    const picked = client.selectDockRuns([
      { runId: 'old-done', status: 'completed', updatedAt: 10 },
      { runId: 'live-1', status: 'running', updatedAt: 20 },
      { runId: 'newer-done', status: 'completed', updatedAt: 30 },
    ]);
    expect(picked.map((r: any) => r.runId)).toEqual(['live-1']);

    const terminalPicked = client.selectDockRuns([
      { runId: 'old-done', status: 'completed', updatedAt: 10 },
      { runId: 'newer-done', status: 'completed', updatedAt: 30 },
    ]);
    expect(terminalPicked.map((r: any) => r.runId)).toEqual(['newer-done']);
  });

  it('opens actor conversations only when dsh-sidebar-chat bridge (or legacy alias) is present, otherwise stays inert', () => {
    const bridgeCalls: any[] = [];
    const resourceCalls: any[] = [];
    const mockCtx = {
      sidebarRight: {
        openResource: (address: string, options: any) => resourceCalls.push({ address, options }),
      },
      uiWorkspace: {
        openSession: (id: string) => resourceCalls.push({ workspaceSession: id }),
      },
    };
    const prevSidebar = (globalThis as any).__DSH_SIDEBAR_CHAT__;
    const prevReadonly = (globalThis as any).__DSH_READONLY_CHAT__;
    try {
      delete (globalThis as any).__DSH_READONLY_CHAT__;
      (globalThis as any).__DSH_SIDEBAR_CHAT__ = {
        openSession: (opts: any) => bridgeCalls.push(opts),
      };
      expect(client.hasSidebarChatBridge()).toBe(true);
      expect(client.openActorConversationTab(mockCtx, 'parent-1', 'dwfa-1', '搜索员·校史沿革')).toBe(true);
      expect(bridgeCalls).toEqual([{
        sessionId: 'dwfa-1',
        parentSessionId: 'parent-1',
        title: '搜索员·校史沿革',
        mode: 'unknown',
        preferNewPane: false,
      }]);
      expect(resourceCalls).toHaveLength(0);

      delete (globalThis as any).__DSH_SIDEBAR_CHAT__;
      (globalThis as any).__DSH_READONLY_CHAT__ = {
        openSession: (opts: any) => bridgeCalls.push(opts),
      };
      expect(client.hasSidebarChatBridge()).toBe(true);
      expect(client.openActorConversationTab(mockCtx, 'parent-1', 'dwfa-2', '审计员')).toBe(true);
      expect(bridgeCalls).toHaveLength(2);
      expect(bridgeCalls[1].sessionId).toBe('dwfa-2');

      delete (globalThis as any).__DSH_READONLY_CHAT__;
      expect(client.hasSidebarChatBridge()).toBe(false);
      expect(client.openActorConversationTab(mockCtx, 'parent-1', 'dwfa-1', '搜索员·校史沿革')).toBe(false);
      expect(resourceCalls).toHaveLength(0);
    } finally {
      if (prevSidebar === undefined) delete (globalThis as any).__DSH_SIDEBAR_CHAT__;
      else (globalThis as any).__DSH_SIDEBAR_CHAT__ = prevSidebar;
      if (prevReadonly === undefined) delete (globalThis as any).__DSH_READONLY_CHAT__;
      else (globalThis as any).__DSH_READONLY_CHAT__ = prevReadonly;
    }
  });
});

describe('DeepSeek whale role avatars and ZCode timeline/spine views', () => {
  const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key);

  it('cycles across all 9 palette colors using the official DeepSeek whale SVG path and done badge', () => {
    const seenColors = new Set<string>();
    for (let i = 0; i < WHALE_COLORS.length; i += 1) {
      const color = agentColor(i, `role-${i}`);
      seenColors.add(color);
      const html = renderToStaticMarkup(React.createElement(WorkflowWhaleAvatar, {
        avatarIndex: i,
        name: `Architect-${i}`,
        status: i === 0 ? 'done' : 'running',
        showCompletionMark: i === 0,
      }));
      expect(html).toContain('data-testid="workflow-whale-avatar"');
      expect(html).toContain(DEEPSEEK_WHALE_PATH);
      expect(html).toContain(`data-agent-color="${color}"`);
      if (i === 0) expect(html).toContain('data-testid="workflow-whale-completion-mark"');
      else expect(html).not.toContain('data-testid="workflow-whale-completion-mark"');
    }
    expect(seenColors.size).toBe(9);
  });

  it('renders horizontal timeline stations with whale agent pills and a roster overflow door above 6 actors', () => {
    const graph = {
      phases: [{ id: 'phase#1', name: 'Parallel Build' }],
      participants: [
        { id: 'p:ws', lane: 'workspace', phase: 'phase#1', steps: ['ws#1'] },
        { id: 'p:worker', lane: 'agent#1', phase: 'phase#1', steps: ['a#1'], cardinality: 'many' },
      ],
      steps: [
        { id: 'ws#1', kind: 'workspace', phase: 'phase#1', lane: 'workspace', label: 'Script' },
        { id: 'a#1', kind: 'ask', phase: 'phase#1', lane: 'agent#1', label: 'Builder' },
      ],
      lanes: [
        { id: 'workspace', kind: 'workspace', name: 'Script' },
        { id: 'agent#1', kind: 'agent', name: 'Builder' },
      ],
      holes: [],
      handoffs: [],
      phaseEdges: [],
    };
    const nodes = [
      { siteId: 'ws#1', ordinal: 1, phaseName: 'Parallel Build', status: 'completed', phase: 'settled', outcome: 'ok' },
      ...Array.from({ length: 8 }, (_, idx) => ({
        siteId: 'a#1',
        ordinal: idx + 1,
        phaseName: 'Parallel Build',
        status: 'completed',
        phase: 'settled',
        outcome: 'ok',
        actorSiteId: 'agent#1',
        actorOrdinal: idx + 1,
      })),
    ];
    const actors = Array.from({ length: 8 }, (_, idx) => ({
      siteId: 'agent#1',
      ordinal: idx + 1,
      name: `Builder ${idx + 1}`,
    }));
    const html = renderToStaticMarkup(React.createElement(WorkflowTimeline, {
      graph,
      snapshot: { nodes, actors, events: [], questions: [], holes: [] },
      t,
    }));
    expect(html).toContain('data-testid="workflow-timeline"');
    expect(html).toContain('data-testid="workflow-timeline-station"');
    expect(html).toContain('dwf-tl-lamp-svg');
    expect(html).not.toContain('dwf-tl-head-rounds');
    expect(html).toContain('Parallel Build');
    expect(html).toContain('data-lane="workspace"');
    expect(html).toContain('Builder 1');
    expect(html).toContain(DEEPSEEK_WHALE_PATH);
    expect(html).toContain('data-testid="workflow-whale-completion-mark"');
    expect(html).toContain('data-testid="workflow-more-row"');
  });

  it('renders the vertical spine with whale clusters, roster meters, and the ZCode artifact row/index/strip', () => {
    const graph = {
      phases: [
        { id: 'p#1', name: 'Audit Gap' },
        { id: 'p#2', name: 'Implement All' },
      ],
      participants: [
        { id: 'p:auditor', lane: 'agent#1', phase: 'p#1', steps: ['a#1'] },
        { id: 'p:worker', lane: 'agent#2', phase: 'p#2', steps: ['a#2'], cardinality: 'many' },
      ],
      steps: [
        { id: 'a#1', kind: 'ask', phase: 'p#1', lane: 'agent#1', label: 'Auditor' },
        { id: 'a#2', kind: 'ask', phase: 'p#2', lane: 'agent#2', label: 'Worker' },
      ],
      lanes: [
        { id: 'agent#1', kind: 'agent', name: 'Auditor' },
        { id: 'agent#2', kind: 'agent', name: 'Worker' },
      ],
      holes: [],
      handoffs: [],
      phaseEdges: [{ from: 'p#1', to: 'p#2' }],
    };
    const snapshot = {
      status: 'completed',
      subagentModel: 'group/deepseek-v4.1-flash',
      usage: { spentTokens: 12345, nodesObserved: 9, nodesCompleted: 9, nodesFailed: 0, nodesRunning: 0 },
      scriptText: 'phase("Audit Gap", async () => {});',
      actors: [
        { siteId: 'agent#1', ordinal: 1, name: 'Auditor' },
        ...Array.from({ length: 8 }, (_, i) => ({ siteId: 'agent#2', ordinal: i + 1, name: `Worker ${i + 1}` })),
      ],
      nodes: [
        { siteId: 'a#1', ordinal: 1, phaseName: 'Audit Gap', status: 'completed', phase: 'settled', outcome: 'ok', actorSiteId: 'agent#1', actorOrdinal: 1 },
        ...Array.from({ length: 8 }, (_, i) => ({
          siteId: 'a#2', ordinal: i + 1, phaseName: 'Implement All', status: 'completed', phase: 'settled', outcome: 'ok', actorSiteId: 'agent#2', actorOrdinal: i + 1,
        })),
      ],
      events: [],
      questions: [],
      holes: [],
      artifacts: [
        { id: 'report', kind: 'markdown', title: 'Delivery Report', description: 'Complete verification results.', bytes: 61500, version: 1, primary: true },
        { id: 'progress', kind: 'board', title: 'Build Progress', itemCount: 17, version: 1 },
      ],
      meta: { graph },
    };

    const spineHtml = renderToStaticMarkup(React.createElement(WorkflowRunPhaseList, {
      runId: 'dwfrun-1',
      graph,
      snapshot,
      rpc: async () => ({}),
      t,
    }));
    expect(spineHtml).toContain('data-testid="workflow-run-phase-list"');
    expect(spineHtml).toContain('Audit Gap');
    expect(spineHtml).toContain('Implement All');
    expect(spineHtml).toContain('dwf-spine-lamp-svg');
    expect(spineHtml).toContain('class="dwf-spine-meta"');
    expect(spineHtml).toContain('class="dwf-spine-faces-slot"');
    expect(spineHtml).not.toContain('dwf-spine-rounds');
    expect(spineHtml).not.toContain('data-testid="workflow-roster-meter"');
    expect(spineHtml).toContain('+5');
    expect(spineHtml).toContain(DEEPSEEK_WHALE_PATH);

    const detailHtml = renderToStaticMarkup(React.createElement(RunDetail, {
      run: { runId: 'dwfrun-1', label: 'Official Alignment', status: 'completed', spentTokens: 12345 },
      snapshot,
      t,
      rpc: async () => ({}),
    }));
    expect(detailHtml).toContain('data-testid="workflow-run-header"');
    expect(detailHtml).not.toContain('data-testid="workflow-run-save-btn"');
    expect(detailHtml).toContain('data-testid="workflow-run-stop"');
    expect(detailHtml).toContain('run.summary.subagentModel');
    expect(detailHtml).toContain('run.resultCompletedHint');
    expect(detailHtml).toContain('data-testid="workflow-artifact-row"');
    expect(detailHtml).toContain('Complete verification results.');
    expect(detailHtml).toContain('data-testid="workflow-run-artifact-index"');
    expect(detailHtml).toContain('Build Progress');

    const stripHtml = renderToStaticMarkup(React.createElement(WorkflowArtifactStrip, {
      artifacts: snapshot.artifacts,
      t,
    }));
    expect(stripHtml).toContain('data-testid="workflow-artifact-strip"');
    expect(stripHtml).toContain('Delivery Report');
    expect(stripHtml).toContain('Build Progress');

    const rowHtml = renderToStaticMarkup(React.createElement(WorkflowArtifactRow, {
      artifact: snapshot.artifacts[0]!,
      preview: React.createElement(ArtifactSheetGlyph, { badge: 'MD' }),
      t,
    }));
    expect(rowHtml).toContain('Delivery Report');
    const idxHtml = renderToStaticMarkup(React.createElement(WorkflowArtifactIndex, {
      artifacts: [snapshot.artifacts[1]!],
      t,
    }));
    expect(idxHtml).toContain('Build Progress');
  });

  it('does not mark station 0 left-hidden at scrollLeft 0 and formats JSON result strings', () => {
    const stations = [
      { id: 's0', naming: { id: 'intake' }, pills: [], status: 'pending' as const },
      { id: 's1', naming: { id: 'brief' }, pills: [], status: 'running' as const },
      { id: 's2', naming: { id: 'done' }, pills: [], status: 'pending' as const },
    ];
    expect(computeLedges(stations, 0, 600)).toEqual({});
    expect(computeLedges(stations, 24, 600).left).toMatchObject({ side: 'left', overflowCount: 1, targetIndex: 0 });
    expect(ZCODE_CSS).not.toContain(':root,');
    expect(ZCODE_CSS).toContain('.dwf-pill.dwf-pill-md');

    const resultHtml = renderToStaticMarkup(React.createElement(RunDetail, {
      run: { runId: 'dwfrun-res', label: 'Result Format', status: 'completed' },
      snapshot: {
        runId: 'dwfrun-res',
        status: 'completed',
        result: JSON.stringify({ result: '### Log\n\n- Entry 1' }),
        actors: [],
        nodes: [],
        events: [],
        questions: [],
        holes: [],
      },
      t,
      rpc: async () => ({}),
    }));
    expect(resultHtml).toContain('<h5 class="dwf-md-heading">Log</h5>');
    expect(resultHtml).toContain('<li>Entry 1</li>');
  });
});

describe('Workflow settings view, permission adjustment & run controls', () => {
  const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key);

  it('renders trigger, approval, permission and model controls in WorkflowSettingsView & SettingsSection', () => {
    const html = renderToStaticMarkup(React.createElement(WorkflowSettingsSection, {
      ctx: { get: () => undefined, connection: { rpc: { call: async () => ({ ok: true, value: {} }) } } },
      t,
    }));
    expect(html).toContain('data-testid="workflow-settings-view"');
    expect(html).not.toContain('dwf-settings-head');
    expect(html).not.toContain('settings.subtitle');
    expect(html).not.toContain('<h2>');
    expect(html).toContain('data-testid="workflow-setting-trigger"');
    expect(html).toContain('data-selected-value="alwaysOn"');
    expect(html).toContain('data-testid="workflow-setting-approval"');
    expect(html).toContain('data-selected-value="ask"');
    expect(html).toContain('data-testid="workflow-setting-permission"');
    expect(html).toContain('data-selected-value="inherit"');
    expect(html).toContain('data-testid="workflow-setting-model"');
    expect(html).toContain('data-testid="workflow-setting-model-select"');
    expect(html).not.toContain('dwf-settings-selector-icon');
    expect(html).not.toContain('dwf-menu-option-desc');
    expect(html).not.toContain('dwf-model-trigger-ic');
    expect(html).not.toContain('dwf-model-option-desc');
    expect(html).not.toContain('dwf-model-option-id');
    expect(html).not.toContain('data-icon="dsh-ui-');
    expect(html).not.toContain('data-icon="dsw-icon-shield-outline-regular"');
    expect(html).toContain('data-icon="dsw-icon-chevron-down-outline-regular"');
    expect(html).toContain('data-testid="workflow-setting-model-prefs"');
    expect(html).toContain('data-testid="workflow-setting-model-guide-input"');
    expect(html).toContain('data-testid="workflow-setting-model-guide-save"');
    expect(html).toContain('dwf-settings-host');
  });

  it('renders subagent permission control on ApprovalCard and includes subagent_permission in adjustment', () => {
    const approval = {
      id: 'app-perm',
      createdAt: 1,
      operation: 'create',
      name: 'Perm Workflow',
      script: 'return 1;',
      holes: [],
      maxConcurrency: 2,
      defaultConcurrency: 2,
      adjustable_settings: { subagent_model: true, concurrency_ceiling: 4 },
      allowAlways: 'session',
    };
    const html = renderToStaticMarkup(React.createElement(ApprovalCard, {
      approval,
      t,
      rpc: async () => ({}),
      defaultPermission: 'read-only',
    }));
    expect(html).toContain('data-testid="approval-permission-control"');
    expect(html).toContain('approval.adjust.permission');
    expect(approvalAdjustment(approval, { concurrency: 2, model: '' })).toBeUndefined();
    expect(approvalAdjustment(approval, { concurrency: 2, model: '', permission: 'read-only' })).toEqual({
      subagent_permission: 'read-only',
    });
  });

  it('renders run sandbox badge, configure toggle, and per-actor model/permission controls', () => {
    const snapshot = {
      runId: 'dwfrun-cfg',
      status: 'running',
      maxConcurrency: 3,
      subagentModel: 'prov-a/model-1',
      actors: [
        { siteId: 'a#1', ordinal: 1, name: 'Reviewer', resolvedModel: 'prov-a/model-1', sandboxMode: 'read-only', effectiveSandboxMode: 'read-only' },
      ],
      nodes: [],
      events: [],
      questions: [],
      holes: [],
      meta: { graph: {}, createdAt: 1, subagentPermission: 'read-only', effectiveSandboxMode: 'read-only' },
    };
    const html = renderToStaticMarkup(React.createElement(RunDetail, {
      run: { runId: 'dwfrun-cfg', label: 'Config Test', status: 'running', ownedByThisSession: true },
      snapshot,
      initialSection: 'actors',
      t,
      rpc: async () => ({}),
    }));
    expect(html).toContain('data-testid="run-sandbox-badge"');
    expect(html).toContain('data-testid="workflow-run-config-toggle"');
    expect(html).toContain('data-testid="actor-config-a#1@1"');
    expect(html).toContain('settings.permission.read-only.label');

    const crossSessionHtml = renderToStaticMarkup(React.createElement(RunDetail, {
      run: { runId: 'dwfrun-cfg', label: 'Config Test', status: 'completed', ownedByThisSession: false },
      snapshot,
      initialSection: 'actors',
      t,
      rpc: async () => ({}),
    }));
    expect(crossSessionHtml).toContain('data-testid="workflow-run-config-toggle"');
    expect(crossSessionHtml).toContain('data-testid="actor-config-a#1@1"');
  });

  it('decorates the /workflow slash menu item to match DSH built-in command formatting and restores on dispose', async () => {
    class MockCommandUi extends Service {
      directory = {
        resolve: (sessionId: string, name: string) =>
          sessionId === 'sess-1' && name === 'workflow'
            ? { name: 'workflow', description: 'Design and launch a typed workflow', input: { hint: '<instructions>' } }
            : undefined,
      };
      invoker: (session: any, req: any) => Promise<any[]>;

      constructor(ctx: Context) {
        super(ctx, 'commandUi');
        this.invoker = (session, req) => this.candidates(session, req);
      }

      async candidates(session: any, req: any): Promise<any[]> {
        if (session.sessionId !== 'sess-1') return [];
        if (req.query === '') {
          return [
            { name: 'export', label: '下载日志', description: '将当前会话内容导出为 ZIP', section: '指令' },
            { name: 'workflow', description: 'Design and launch a typed workflow', hint: '<instructions>', section: '指令' },
          ];
        }
        if ('workflow'.includes(req.query.toLowerCase())) {
          return [{ name: 'workflow', description: 'Design and launch a typed workflow', hint: '<instructions>' }];
        }
        return [];
      }
    }

    const ctx = new Context();
    contexts.push(ctx);
    vi.stubGlobal('document', {
      createElement: () => ({ dataset: {}, textContent: '', remove: vi.fn() }),
      head: { append: vi.fn() },
    });
    const slots = {
      inject: (_name: string, register: () => () => void) => register(),
      register: () => () => {},
    };
    const zhMap: Record<string, string> = {
      'command.label': '工作流',
      'command.description': '设计并启动动态工作流',
    };
    const services = {
      connection: { rpc: { call: vi.fn(async () => ({ ok: true, value: null })) } },
      locale: { bind: () => (key: string) => zhMap[key] ?? key, register: vi.fn(() => () => {}) },
      slots,
      sidebarRight: {},
      sidebarRightTabs: { register: vi.fn(() => () => {}) },
      uiWorkspace: {},
    };
    ctx.plugin({ apply(provider) {
      for (const [name, value] of Object.entries(services)) provider.reflect.provide(name, value);
    } });
    ctx.plugin(MockCommandUi);
    const fiber = ctx.plugin(client);
    await vi.waitFor(() => expect(fiber.state).toBe(2));

    const commandUi = ctx.get('commandUi') as MockCommandUi;
    const emptyQueryRows = await commandUi.invoker({ sessionId: 'sess-1' }, { query: '', position: 'leading' });
    expect(emptyQueryRows).toHaveLength(2);
    expect(emptyQueryRows[0]).toEqual({
      name: 'export',
      label: '下载日志',
      description: '将当前会话内容导出为 ZIP',
      section: '指令',
    });
    expect(emptyQueryRows[1]).toMatchObject({
      name: 'workflow',
      label: '工作流',
      description: '设计并启动动态工作流',
      hint: '<instructions>',
      section: '指令',
      icon: WorkflowCommandIcon,
    });
    const iconHtml = renderToStaticMarkup(React.createElement(emptyQueryRows[1].icon, { size: 14 }));
    expect(iconHtml).toContain('<svg');
    expect(iconHtml).toContain('width="14"');

    // Localized label query matches /workflow at leading position, but not inline or in sessions without /workflow.
    const zhQueryRows = await commandUi.invoker({ sessionId: 'sess-1' }, { query: '工作', position: 'leading' });
    expect(zhQueryRows).toHaveLength(1);
    expect(zhQueryRows[0]).toMatchObject({
      name: 'workflow',
      label: '工作流',
      description: '设计并启动动态工作流',
      hint: '<instructions>',
      icon: WorkflowCommandIcon,
    });
    const inlineRows = await commandUi.invoker({ sessionId: 'sess-1' }, { query: '工作', position: 'inline' });
    expect(inlineRows).toEqual([]);
    const missingRows = await commandUi.invoker({ sessionId: 'sess-other' }, { query: '工作', position: 'leading' });
    expect(missingRows).toEqual([]);

    expect(matchesCommandLabel('工作流', '工流')).toBe(true);
    expect(matchesCommandLabel('Workflow', 'wf')).toBe(true);
    expect(matchesCommandLabel('工作流', '模型')).toBe(false);

    // Disposing the plugin cleanly restores commandUi.candidates.
    await fiber.dispose();
    const afterDispose = await commandUi.invoker({ sessionId: 'sess-1' }, { query: '', position: 'leading' });
    expect(afterDispose[1]).toEqual({
      name: 'workflow',
      description: 'Design and launch a typed workflow',
      hint: '<instructions>',
      section: '指令',
    });
    expect(Object.getOwnPropertyDescriptor(commandUi, 'candidates')).toBeUndefined();
  });
});
