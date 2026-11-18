import { analyzeWorkflowScript } from '@zcode/dynamic-workflow';
import type { Diagnostic } from '../core/compile.js';
import { canonicalRoute, type PreparedWorkflow, type WorkflowMeta, type WorkflowRoute } from './approval-policy.js';
import { describeScriptPath } from './drafts.js';
import { formatWorkflowHoleNotification } from './notifications.js';
import type { ServiceCallOptions } from './service-api.js';
import type { SqliteJournal } from '../journal/sqlite.js';
import { boundCausalityGraph } from '../../vendor/zcode/presentation/core/tool/handlers/create-workflow-graph-bounds.js';

export const SNIPPET_DEFAULT_TIMEOUT_MS = 60_000;
export const SNIPPET_MIN_TIMEOUT_MS = 1_000;
export const SNIPPET_MAX_TIMEOUT_MS = 600_000;
export const SNIPPET_MAX_LOGS = 100;
export const SNIPPET_MAX_LOG_CHARS = 2_048;
export const SNIPPET_MAX_ARTIFACT_BYTES = 256 * 1024;
export const REPORT_ITEMS_LIMIT = 256;

/**
 * 会话不在内存里（未打开、已关闭，或 Desktop 重启后标签页先于会话恢复）。读面能容忍，
 * 写面必须等会话打开，所以单独一个错误类型让 dispatch 映射成 `workflow/session-closed`。
 */
export class SessionClosedError extends Error {
  readonly code = 'workflow/session-closed';
  constructor(readonly sessionId: string) {
    super('The owning DSH session must be open');
    this.name = 'SessionClosedError';
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function truncateText(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

export function formatDiagnosticLines(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map(diagnostic => `L${diagnostic.line}:C${diagnostic.column} ${diagnostic.message}`);
}

/** 从模型面 `subagent_model` 的选择解出规范串（`provider/model[$level]`）。 */
export function routeString(route: WorkflowRoute | undefined): string | undefined {
  return canonicalRoute(route);
}

/** 审批/启动共用的「脚本点名的模型」：规范串表。 */
export function canonicalBindings(meta: WorkflowMeta | undefined): Record<string, string> {
  if (!meta) return {};
  const result: Record<string, string> = {};
  for (const [name, route] of Object.entries(meta.modelBindings ?? {})) {
    const value = routeString(route as unknown as WorkflowRoute);
    if (value !== undefined) result[name] = value;
  }
  const fallback = routeString(meta.defaultRoute);
  if (fallback !== undefined) result['@default'] = fallback;
  return result;
}

/** snippet 的墙钟：默认 60s，夹在 1s..600s。 */
export function normalizeSnippetTimeout(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return SNIPPET_DEFAULT_TIMEOUT_MS;
  return Math.max(SNIPPET_MIN_TIMEOUT_MS, Math.min(SNIPPET_MAX_TIMEOUT_MS, Math.trunc(value)));
}

/** Validate `EvalWorkflowSnippet` bounds per ZCode's Zod schema (min string length 1, timeout 1000..600000 int). */
export function validateEvalInput(input: { code?: unknown; path?: unknown; timeoutMs?: unknown }): void {
  if (input.code !== undefined && (typeof input.code !== 'string' || input.code.length === 0)) {
    throw new Error('`code` must be a non-empty string.');
  }
  if (input.path !== undefined && (typeof input.path !== 'string' || input.path.length === 0)) {
    throw new Error('`path` must be a non-empty string.');
  }
  if (input.timeoutMs !== undefined) {
    if (
      typeof input.timeoutMs !== 'number'
      || !Number.isInteger(input.timeoutMs)
      || input.timeoutMs < SNIPPET_MIN_TIMEOUT_MS
      || input.timeoutMs > SNIPPET_MAX_TIMEOUT_MS
    ) {
      throw new Error(`\`timeoutMs\` must be an integer between ${SNIPPET_MIN_TIMEOUT_MS} and ${SNIPPET_MAX_TIMEOUT_MS}.`);
    }
  }
}

/** `log()` 捕获：至多 100 条、每条 2048 字符；截断时由调用方在响应里说明。 */
export function captureSnippetLog(
  logs: string[],
  event: { type?: string; message?: string },
  markTruncated: () => void,
): void {
  if (event.type !== 'log' || typeof event.message !== 'string') return;
  if (logs.length >= SNIPPET_MAX_LOGS) { markTruncated(); return; }
  if (event.message.length > SNIPPET_MAX_LOG_CHARS) {
    logs.push(event.message.slice(0, SNIPPET_MAX_LOG_CHARS));
    markTruncated();
    return;
  }
  logs.push(event.message);
}

/** 从 transient journal 读 `log()` 事件（按到达序截到 100 × 2048）。 */
export function collectSnippetLogs(journal: SqliteJournal, runId: string): { logs: string[]; truncated: boolean } {
  const stored = journal.listEvents(runId, { types: ['log'], reportItems: { limit: 0 }, limit: SNIPPET_MAX_LOGS + 1 });
  const logs: string[] = [];
  let truncated = stored.length > SNIPPET_MAX_LOGS;
  for (const entry of stored.slice(0, SNIPPET_MAX_LOGS)) {
    captureSnippetLog(logs, entry.event as { type?: string; message?: string }, () => { truncated = true; });
  }
  return { logs, truncated };
}

/** 顶层返回值的序列化字节数；超过 256KiB 时返回字节数。 */
export function snippetArtifactOversize(artifact: unknown): number | undefined {
  if (artifact === undefined) return undefined;
  const serialized = JSON.stringify(artifact);
  if (serialized === undefined) return undefined;
  const bytes = Buffer.byteLength(serialized, 'utf8');
  return bytes > SNIPPET_MAX_ARTIFACT_BYTES ? bytes : undefined;
}

function leadingWhitespace(line: string): number {
  return /^[ \t]*/u.exec(line)?.[0].length ?? 0;
}

/** 绑定运行中引擎的 fill 诊断映射（官方 `mapFillDiagnostics` 的等价规则）。 */
export function mapFillDiagnostics(input: {
  diagnostics: readonly Diagnostic[];
  effectiveText: string;
  body: string;
  insertedAtLine: number;
  insertedLines: number;
}): (Diagnostic & { inFill: boolean })[] {
  const firstBodyLine = input.insertedAtLine;
  const lastBodyLine = input.insertedAtLine + input.insertedLines - 2;
  const closingLine = input.insertedAtLine + input.insertedLines - 1;
  const effectiveLines = input.effectiveText.split('\n');
  const bodyLines = input.body.replace(/\r?\n$/u, '').split(/\r?\n/u);
  return input.diagnostics.map(diagnostic => {
    const base = { code: diagnostic.code, message: diagnostic.message };
    if (diagnostic.line >= firstBodyLine && diagnostic.line <= lastBodyLine) {
      const bodyLine = diagnostic.line - firstBodyLine + 1;
      const indent = leadingWhitespace(effectiveLines[diagnostic.line - 1] ?? '') - leadingWhitespace(bodyLines[bodyLine - 1] ?? '');
      return { ...base, inFill: true, line: bodyLine, column: Math.max(1, diagnostic.column - Math.max(0, indent)) };
    }
    if (diagnostic.line === closingLine) return { ...base, inFill: false, line: Math.max(1, input.insertedAtLine - 1), column: diagnostic.column };
    if (diagnostic.line > closingLine) return { ...base, inFill: false, line: diagnostic.line - input.insertedLines, column: diagnostic.column };
    return { ...base, inFill: false, line: diagnostic.line, column: diagnostic.column };
  });
}

/** 只在脚本可分析时取图；编不过也尽量给确认窗/结果一份可看的图。 */
export function tryBoundGraph(script: string): unknown {
  try {
    const analysis = analyzeWorkflowScript(script);
    if (analysis.causality === undefined || analysis.flow === undefined) return undefined;
    return boundCausalityGraph(analysis.causality, analysis.flow, analysis.handoff);
  } catch {
    return undefined;
  }
}

export function backgroundedResponse(runId: string, prepared: PreparedWorkflow): string {
  const draft = prepared.scriptPath === undefined
    ? ''
    : ` The run's script file is ${prepared.scriptPath}.`;
  return `The workflow script compiled cleanly and the run started in the background with ID: ${runId}. It is still running — you will be notified with the final output when it completes. Do not wait for it or poll it with TaskOutput; continue with other work unless the user asked you to wait.${draft}`;
}

/** 洞通知的正文（官方 `<workflow-hole>` 载荷）。 */
export function holeNotification(input: {
  runId: string;
  runLabel?: string;
  siteId: string;
  name: string;
  type?: string;
  line?: number;
  draftPath?: string;
  before?: string;
  after?: string;
  prompt?: string;
}): string {
  return formatWorkflowHoleNotification({
    runId: input.runId,
    runLabel: input.runLabel ?? input.runId,
    holeId: input.siteId,
    name: input.name,
    type: input.type ?? 'unknown',
    ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
    ...(input.draftPath === undefined ? {} : { draftPath: input.draftPath }),
    ...(input.line === undefined ? {} : { line: input.line }),
    ...(input.before === undefined ? {} : { before: input.before }),
    ...(input.after === undefined ? {} : { after: input.after }),
  });
}

export function normalizeOptions(value: ServiceCallOptions | string | boolean | undefined): ServiceCallOptions {
  if (typeof value === 'string') return { toolCallId: value };
  if (typeof value === 'boolean') return {};
  return value ?? {};
}

export function rejectionKey(sessionId: string, runId: string, holeId: string): string {
  return `${sessionId}\u0000${runId}\u0000${holeId}`;
}

/** 会话级授权的唯一键：检查、port 的 allowed-session、approve 的 session 三处必须一致。 */
export function sessionKey(owner: string, operation: string): string {
  return `${owner}:${operation}`;
}

/** hostPending 的键：有 callId 按工具调用定位，没有时按 owner+工具名 FIFO。 */
export function hostPendingKey(owner: string, toolName: string, callId?: string): string {
  return callId !== undefined && callId !== '' ? `${toolName}:${callId}` : `${owner}:${toolName}`;
}

/** 审批预览的键：callId 在会话内唯一，owner 隔离不同会话。 */
export function approvalPreviewKey(owner: string, callId: string): string {
  return `${owner}\u0000${callId}`;
}

export function draftNameFromScript(script: string): string | undefined {
  try {
    const analysis = analyzeWorkflowScript(script);
    const phases = analysis.causality?.phases ?? [];
    for (const phase of phases as any[]) if (typeof phase.name === 'string' && phase.name.trim() !== '') return phase.name;
  } catch { /* draft naming is best effort */ }
  return undefined;
}

export type CompileFailureTarget =
  | string
  | { kind: 'draft' | 'path'; path?: string }
  | undefined;

export function compileFailureResponse(
  target: CompileFailureTarget,
  cwd: string,
  diagnostics: readonly Diagnostic[],
  lineOffset = 0,
): string {
  const kind = typeof target === 'object' && target !== null ? target.kind : 'draft';
  const file = typeof target === 'object' && target !== null ? target.path : target;
  const described = file === undefined ? undefined : describeScriptPath(cwd, file);
  const lines = [
    'The workflow script has errors:',
    ...diagnostics.map(diagnostic => {
      const coord = `L${diagnostic.line + lineOffset}:C${diagnostic.column}`;
      return `${described === undefined ? coord : `${described}:${coord}`} ${diagnostic.message}`;
    }),
    '',
  ];
  if (described !== undefined) {
    lines.push(
      kind === 'path'
        ? `The script file is ${described}. Edit that file in place and call the tool again with \`path: "${described}"\` once it compiles.`
        : `The draft is saved at ${described}. Edit that file in place and call CreateWorkflow with \`path\` once it compiles.`,
    );
  } else {
    lines.push('Fix the errors above and call CreateWorkflow again with the corrected script.');
  }
  return lines.join('\n');
}

export function fillCompileFailureResponse(
  holeId: string,
  runId: string,
  holeName: string,
  diagnostics: readonly (Diagnostic & { inFill: boolean })[],
  fillFile: string | undefined,
  draftPath: string | undefined,
  cwd: string,
  draftLineOffset = 0,
): string {
  const anchors = diagnostics.map(diagnostic => {
    const anchor = diagnostic.inFill ? fillFile : draftPath;
    const line = diagnostic.inFill ? diagnostic.line : diagnostic.line + draftLineOffset;
    const where = `L${line}:C${diagnostic.column}`;
    return `${anchor === undefined ? where : `${describeScriptPath(cwd, anchor)}:${where}`} ${diagnostic.message}`;
  });
  const lead = fillFile === undefined
    ? 'The fill could not be saved to a file; fix the body below and resubmit it inline.'
    : `The fill is saved at ${describeScriptPath(cwd, fillFile)}. Edit that file in place and resubmit with \`path\`.`;
  return [lead, 'The effective script does not compile:', ...anchors, '', `NOTE: Nothing was spliced or journaled — hole ${holeId} ("${holeName}") of run ${runId} is still waiting for its body.`].join('\n');
}
