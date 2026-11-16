import { WorkflowEngine, WorkflowError, validate, type EngineConfig, type WorkflowDriver, type WorkflowReportSink } from '@zcode/dynamic-workflow';
import { childMain } from '../../vendor/zcode/dynamic-workflow-runtime/src/child-source.js';
import { CELL_STREAMS_BOOTSTRAP } from '../../vendor/zcode/dynamic-workflow-runtime/src/child-cell-streams.js';
import type { ChildMessage, ResponseMessage } from '../../vendor/zcode/dynamic-workflow-runtime/src/protocol.js';
import type { Compilation } from '../core/compile.js';

export interface ProgramExecutor {
  run(program: string, exchange: (message: ChildMessage) => Promise<ResponseMessage | null>, signal: AbortSignal): Promise<void>;
}

export function guestProgram(compilation: Compilation, runId: string, args: Record<string, unknown>, resumedFrom?: string) {
  const payload = { lowered: compilation.lowered.code, args, run: { id: runId, ...(resumedFrom ? { resumedFrom } : {}) } };
  return `
const vm = await import('node:vm');
const childMain = ${childMain.toString()};
let receive;
const pending = new Set();
let transportError;
await childMain({
  vm, payload: ${JSON.stringify(payload)}, streamsBootstrap: ${JSON.stringify(CELL_STREAMS_BOOTSTRAP)}, stdin: null,
  createInterface: () => ({on: (_event, listener) => {receive = listener;}, close: () => {}}),
  stdout: {write: (line) => {
    const task = workflow.exchange(JSON.parse(line)).then(response => {
      if(response && receive) receive(JSON.stringify(response));
    }).catch(error => {transportError = error;}).finally(() => pending.delete(task));
    pending.add(task);
  }}
});
await Promise.all(pending);
if(transportError) throw transportError;
return null;
`;
}

export function startManagedRun(options: Omit<EngineConfig, 'driver' | 'validate' | 'askSpecs' | 'sitePhases'> & {
  compilation: Compilation;
  executor: ProgramExecutor;
  makeDriver(sink: WorkflowReportSink): WorkflowDriver;
  signal: AbortSignal;
}) {
  let engine: WorkflowEngine;
  const sink = new Proxy({} as WorkflowReportSink, { get: (_target, name) => (...args: unknown[]) => (engine as any)[name](...args) });
  const driver = options.makeDriver(sink);
  engine = new WorkflowEngine({ ...options, driver, validate: (schema, value) => validate(schema as any, value), askSpecs: options.compilation.askSpecs, sitePhases: options.compilation.sitePhases });
  const actors = new Map<string, string>();
  const exchange = async (message: ChildMessage): Promise<ResponseMessage | null> => {
    try {
      if (message.kind === 'create-actor') {
        actors.set(message.localId, engine.createActor(message.siteId, message.name, message.persona as any));
      } else if (message.kind === 'event') {
        if (message.type === 'report') engine.report(message.siteId, message.item, message.artifactId);
        else if (message.type === 'declare-artifact') engine.declareArtifact(message.siteId, message.op, message.args);
        else if (message.type === 'phase-entered') engine.enterPhase(message.name);
        else engine.log(message.message);
      } else if (message.kind === 'complete') {
        if (message.ok) engine.complete(message.value);
        else engine.fail(new WorkflowError('DriverError', message.error?.message ?? 'Workflow script failed'));
      } else if (message.kind === 'request') {
        let value: unknown;
        if (message.type === 'ask') {
          const actor = actors.get(message.actor ?? '');
          if (!actor) throw new WorkflowError('UnknownActor', `Unknown actor ${message.actor}`);
          value = await engine.ask(message.siteId, actor, message.instructions ?? '');
        } else if (message.type === 'hole') value = await engine.hole(message.siteId, message.name ?? '', message.prompt);
        else if (message.type === 'publish-artifact') {
          if (!message.artifactOp) throw new Error('Missing artifact operation');
          value = await engine.publishArtifact(message.siteId, message.artifactOp, message.args ?? []);
        } else {
          if (!message.op) throw new Error('Missing world operation');
          value = await engine.worldRead(message.siteId, message.op, message.args ?? []);
        }
        return { kind: 'response', id: message.id, ok: true, value: value ?? null };
      }
      return null;
    } catch (error) {
      const e = error instanceof WorkflowError ? error : new WorkflowError('DriverError', String(error));
      if (message.kind === 'request') return { kind: 'response', id: message.id, ok: false, error: { name: e.name, message: e.message, code: e.code, ...(e.violations ? { violations: e.violations } : {}), ...(e.finalText ? { finalText: e.finalText } : {}) } };
      engine.fail(e); return null;
    }
  };
  const abort = () => {
    const reason = options.signal.reason;
    if (reason && typeof reason === 'object' && reason.superseded) engine.stop('superseded', undefined, reason.superseded);
    else if (reason === 'interrupted') engine.stop('interrupted', new WorkflowError('Interrupted', 'The workflow host interrupted the run before it settled.'));
    else engine.stop(reason === 'model' ? 'model' : 'user');
  };
  options.signal.addEventListener('abort', abort, { once: true });
  if (options.signal.aborted) abort();
  const processController = new AbortController();
  const execution = options.executor.run(guestProgram(options.compilation, options.runId, options.args ?? {}, options.resumedFrom), exchange, AbortSignal.any([options.signal, processController.signal])).catch(error => {
    if (!options.signal.aborted) engine.stop('interrupted', new WorkflowError('Interrupted', `Managed script process ended: ${String(error)}`));
  });
  const settled = engine.settled.then(async result => {
    processController.abort();
    await execution;
    options.signal.removeEventListener('abort', abort);
    return result;
  });
  return { engine, settled, execution, driver };
}
