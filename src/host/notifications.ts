import type { RunStopReasonName } from './service-api.js';

export const TASK_NOTIFICATION_MAX_CHARS = 120_000;
export const WORKFLOW_REPORTS_PREVIEW_MAX_CHARS = 8_000;
export const WORKFLOW_REPORT_ITEM_MAX_CHARS = 2_000;
export const WORKFLOW_ARTIFACTS_NOTIFICATION_MAX_LINES = 8;
export const WORKFLOW_HOLE_PROMPT_MAX_CHARS = 4_000;

const PRESET_ARTIFACT_KINDS: ReadonlySet<string> = new Set(['chart', 'table', 'metrics', 'board']);

const SYSTEM_NOTIFICATION_BANNER: readonly string[] = [
  '[SYSTEM NOTIFICATION - NOT USER INPUT]',
  'This is an automated workflow event, NOT a message from the user.',
  'Do NOT interpret this as user acknowledgement, confirmation, or response to any pending question.',
  '',
];

export interface WorkflowProviderStopDetails {
  kind: 'auth' | 'not_configured' | 'model_unavailable' | 'invalid_request' | 'quota' | 'other' | string;
  reason: string;
  providerId?: string;
  providerLabel?: string;
  modelId?: string;
  providerCode?: string;
  subagent?: string;
  subagentName?: string;
  phase?: string;
  rawMessage?: string;
  resetAt?: number;
}

export interface WorkflowNotificationFailure {
  code: string;
  message: string;
  providerStop?: WorkflowProviderStopDetails;
}

export interface WorkflowNotificationSection {
  count: number;
  shown: number;
  preview: string;
}

export interface WorkflowArtifactSummaryInput {
  id: string;
  kind: string;
  version: number;
  title?: string;
  contentType?: string;
  bytes?: number;
  itemCount?: number;
  primary?: true;
}

export interface WorkflowTerminalNotificationInput {
  runId: string;
  runStatus: 'completed' | 'errored' | 'stopped';
  stopReason?: RunStopReasonName;
  toolUseId?: string;
  description?: string;
  summary?: string;
  result?: string;
  error?: string;
  failure?: WorkflowNotificationFailure;
  reports?: WorkflowNotificationSection;
  artifacts?: WorkflowNotificationSection;
  scriptPath?: string;
  deliveryGuidance?: boolean;
}

export interface WorkflowEscalationNotificationInput {
  runLabel: string;
  runId: string;
  qid: string;
  actor: string;
  question: string;
  context?: string;
}

export interface WorkflowHoleNotificationInput {
  runLabel: string;
  runId: string;
  holeId: string;
  name: string;
  type: string;
  prompt?: string;
  draftPath?: string;
  line?: number;
  before?: string;
  after?: string;
}

export interface WorkflowStallNotificationInput {
  runLabel: string;
  runId: string;
  sinceMs: number;
  reason?: string;
  cap?: number;
}

export function escapeXml(value: string): string {
  return value.replace(/[<>&'"]/gu, char => {
    switch (char) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      case "'": return '&apos;';
      case '"': return '&quot;';
      default: return char;
    }
  });
}

function escapeXmlText(value: string): string {
  return value.replace(/[<>&]/gu, char => {
    switch (char) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      default: return char;
    }
  });
}

/** Clip text cleanly without splitting UTF-16 surrogate pairs. */
export function clipText(text: string, max: number, ellipsis = '…'): string {
  if (text.length <= max) return text;
  if (max <= ellipsis.length) return text.slice(0, max);
  let head = text.slice(0, max - ellipsis.length);
  const last = head.charCodeAt(head.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
  return `${head}${ellipsis}`;
}

/** Cap a model-bound notification at the official 120k task notification budget. */
export function truncateTaskNotification(value: string): string {
  if (value.length <= TASK_NOTIFICATION_MAX_CHARS) return value;
  let head = value.slice(0, TASK_NOTIFICATION_MAX_CHARS);
  const last = head.charCodeAt(head.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
  return `${head}\n[truncated]`;
}

/** Serialize an arbitrary top-level script return value for notification `<result>`. */
export function serializeWorkflowResult(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Build the one-line terminal summary placed before `<result>` / `<reports>` / `<artifacts>`. */
export function buildWorkflowTerminalSummary(input: {
  subject: string;
  runStatus: 'completed' | 'errored' | 'stopped';
  stopReason?: RunStopReasonName;
}): string {
  const prefix = `Workflow "${input.subject}"`;
  if (input.runStatus === 'completed') return `${prefix} completed.`;
  if (input.runStatus === 'errored') return `${prefix} errored: the script failed.`;
  switch (input.stopReason) {
    case 'user': return `${prefix} was stopped by the user.`;
    case 'model': return `${prefix} was stopped by you.`;
    case 'provider': return `${prefix} was stopped on a provider error.`;
    case 'interrupted': return `${prefix} was stopped: the process that owned it exited.`;
    case 'superseded': return `${prefix} was stopped and superseded by an amended run.`;
    default: return `${prefix} was stopped.`;
  }
}

/** Format progressive `report(item)` records into `<reports>` preview lines within the 8k budget. */
export function buildWorkflowReportsNotificationSection(
  items: readonly unknown[] | undefined,
  total?: number,
): WorkflowNotificationSection | undefined {
  if (items === undefined || items.length === 0) return undefined;
  const lines: string[] = [];
  let used = 0;
  for (const [index, item] of items.entries()) {
    const text = clipText(serializeWorkflowResult(item) ?? '', WORKFLOW_REPORT_ITEM_MAX_CHARS);
    const line = `[${index + 1}] ${text}`;
    if (lines.length > 0 && used + line.length + 1 > WORKFLOW_REPORTS_PREVIEW_MAX_CHARS) break;
    lines.push(line);
    used += line.length + 1;
  }
  return {
    count: Math.max(total ?? 0, items.length),
    shown: lines.length,
    preview: lines.join('\n'),
  };
}

/** Stable primary-first ordering shared by snapshots and artifact notification sections. */
export function primaryFirstArtifacts<T extends { primary?: true }>(artifacts: readonly T[]): T[] {
  return [...artifacts].sort((left, right) => Number(right.primary === true) - Number(left.primary === true));
}

export function formatPublishedArtifactLine(artifact: WorkflowArtifactSummaryInput): string {
  const parts = artifact.primary === true ? [artifact.kind, 'primary'] : [artifact.kind];
  parts.push(`v${artifact.version}`);
  if (artifact.contentType !== undefined && artifact.contentType.length > 0) parts.push(artifact.contentType);
  if (PRESET_ARTIFACT_KINDS.has(artifact.kind)) {
    if (artifact.itemCount !== undefined) parts.push(`${artifact.itemCount} item${artifact.itemCount === 1 ? '' : 's'}`);
  } else if (artifact.bytes !== undefined) {
    parts.push(`${artifact.bytes} bytes`);
  }
  const head = `- ${artifact.id} (${parts.join(', ')})`;
  const title = artifact.title?.trim();
  return title === undefined || title.length === 0 ? head : `${head}: ${title}`;
}

/** Format published user-facing artifacts into the `<artifacts>` section, keeping primary items first. */
export function buildWorkflowArtifactsNotificationSection(
  artifacts: readonly WorkflowArtifactSummaryInput[] | undefined,
  maxLines = WORKFLOW_ARTIFACTS_NOTIFICATION_MAX_LINES,
): WorkflowNotificationSection | undefined {
  if (artifacts === undefined || artifacts.length === 0) return undefined;
  const lines = primaryFirstArtifacts(artifacts).slice(0, maxLines).map(formatPublishedArtifactLine);
  return {
    count: artifacts.length,
    shown: lines.length,
    preview: lines.join('\n'),
  };
}

export function formatWorkflowProviderStopError(failure: WorkflowNotificationFailure, runId: string): string {
  const details = failure.providerStop;
  if (details === undefined) return failure.message;
  const provider = details.providerLabel ?? details.providerId ?? 'the provider';
  const providerRef = details.providerLabel !== undefined && details.providerId !== undefined
    ? `${details.providerLabel} (${details.providerId})`
    : provider;
  const subagent = details.subagentName ?? details.subagent ?? 'a subagent';
  const phase = details.phase === undefined ? '' : ` (phase "${details.phase}")`;
  const model = details.modelId ?? 'the current model';
  const code = details.providerCode ?? details.reason;
  const resume = `then call ResumeWorkflowRun with run_id="${runId}"`;
  const sentences = ((): [string, string] => {
    switch (details.kind) {
      case 'auth':
        return [
          `Sign-in to ${providerRef} expired while subagent ${subagent}${phase} was running.`,
          `Ask the user to sign in to ${provider} again, ${resume}. Finished steps are kept.`,
        ];
      case 'not_configured':
        return [
          `Provider ${details.providerId ?? provider} is not configured on this machine, so subagent ${subagent}${phase} could not send its request.`,
          `Ask the user to configure the provider or switch this session to another model, ${resume}.`,
        ];
      case 'model_unavailable':
        return [
          `Model ${model} is not available on ${provider} (not in the user's plan, or retired).`,
          `Ask the user to switch this session to a model the plan includes, ${resume}. Subagents follow the session's model.`,
        ];
      case 'invalid_request':
        return [
          `${provider} rejected subagent ${subagent}${phase}'s request as invalid (code ${code}).`,
          `Switching the session to another model usually clears this; ${resume}. If it stops again with the same code, show the raw message to the user.`,
        ];
      case 'quota':
        return details.resetAt === undefined
          ? [
              `${provider} reports the user's quota is exhausted (code ${code}).`,
              `Ask the user to top up or upgrade the plan, or switch to another provider, ${resume}.`,
            ]
          : [
              `${provider} reports the user's usage cap is reached (code ${code}); it resets at ${new Date(details.resetAt).toISOString()}.`,
              `Wait until after the reset before calling ResumeWorkflowRun with run_id="${runId}", and do not rebuild the workflow.`,
            ];
      default:
        return [
          `${provider} refused subagent ${subagent}${phase}'s request with a permanent error (code ${code}).`,
          `Resolve it with the user (the raw message below says what the provider wants), ${resume}.`,
        ];
    }
  })();
  const facts = [
    `provider=${details.providerId ?? 'unknown'}`,
    `model=${details.modelId ?? 'unknown'}`,
    `subagent=${details.subagent ?? 'unknown'}`,
    ...(details.phase === undefined ? [] : [`phase=${details.phase}`]),
    `code=${code}`,
  ].join(' ');
  return [
    sentences[0],
    sentences[1],
    facts,
    ...(details.rawMessage === undefined ? [] : [`raw: ${details.rawMessage}`]),
  ].join('\n');
}

function workflowDeliveryGuidance(input: {
  status: string;
  stopReason: RunStopReasonName | undefined;
  hasArtifacts: boolean;
  runId: string;
  scriptPath: string | undefined;
}): string {
  const { status, stopReason, hasArtifacts, scriptPath } = input;
  const artifactsSentence = hasArtifacts
    ? ['Artifacts listed above are already in front of the user as cards; refer to them by title and do not paste their contents. The one marked primary is the deliverable: point the user to it first.']
    : [];
  const artifactsShort = hasArtifacts ? ['Artifacts listed above are already in front of the user.'] : [];
  if (status === 'completed') {
    return [
      'The workflow completed. Present its outcome to the user as a deliverable, in this order: the conclusion; each finding with its evidence (path and line, or the command and output that showed it); which findings were confirmed by a deterministic check or an independent subagent and which are judged only; what the run did not cover.',
      'The reported items above are individual findings: present them individually and keep their evidence. When the preview is partial (count greater than shown), say so and read the rest with GetWorkflowRun.',
      ...artifactsSentence,
      'Do not restate the phase graph or the script.',
    ].join('\n');
  }
  if (stopReason === 'user') {
    return [
      'The user stopped this workflow on purpose. Do not resume it with ResumeWorkflowRun and do not amend or rebuild it unless the user asks you to.',
      'Present what it finished before it was stopped: the reported items above are finished findings — show them individually with their evidence. Then stop and wait for the user to say what happens next.',
      ...artifactsShort,
    ].join('\n');
  }
  if (stopReason === 'model') {
    return [
      `This workflow stopped by model cancellation. If you stopped it to fix the script, call AmendWorkflow with this run's ID and the corrected script — everything that settled before the stop is imported as cache.${scriptPath === undefined ? '' : ` Its script is at ${scriptPath}: edit that file and pass \`path\`.`}`,
      'Otherwise present what it finished: the reported items above are finished findings — show them individually with their evidence. Resume it unchanged only if that is what the user wants.',
      ...artifactsShort,
    ].join('\n');
  }
  if (stopReason === 'provider') {
    return [
      'A provider-side error stopped this run; the <error> block above names the cause and the fix. Present what the run finished: the reported items above are finished findings — show them individually with their evidence.',
      `Then resolve the cause with the user before calling ResumeWorkflowRun with run_id="${input.runId}" — finished steps replay from the journal. Do not rebuild the workflow.`,
      ...artifactsShort,
    ].join('\n');
  }
  if (stopReason === 'interrupted') {
    return [
      'The process that owned this run exited before it finished. Present what it finished: the reported items above are finished findings — show them individually with their evidence.',
      `Then call ResumeWorkflowRun with run_id="${input.runId}" — finished steps replay from the journal and only the unfinished ones run again.`,
      ...artifactsShort,
    ].join('\n');
  }
  if (stopReason === 'superseded') {
    return [
      'This run was stopped because you amended it: a newer run supersedes it and is already running. Do not resume this run and do not amend it again; wait for the successor\'s notification.',
      ...artifactsShort,
    ].join('\n');
  }
  if (status === 'stopped') {
    return [
      'This workflow was stopped before it finished. Present what it salvaged first: the reported items above are finished findings — show them individually with their evidence.',
      `It can be continued with ResumeWorkflowRun (run_id="${input.runId}"); ask the user before resuming a run you did not stop yourself.`,
      ...artifactsShort,
    ].join('\n');
  }
  return [
    'The workflow script failed. Present what it salvaged first: the reported items above are finished findings — show them individually with their evidence. Then explain the failure and what it means for the user\'s request.',
    ...artifactsShort,
    scriptPath === undefined
      ? `Fix the script and submit it with AmendWorkflow (run_id="${input.runId}") so finished work is reused. ResumeWorkflowRun will refuse this run: replaying the same script would fail the same way.`
      : `The run's script is at ${scriptPath}. Edit that file in place, then call AmendWorkflow (run_id="${input.runId}", path="${scriptPath}") so finished work is reused — do not paste the script inline. ResumeWorkflowRun will refuse this run: replaying the same script would fail the same way.`,
  ].join('\n');
}

/** Format a terminal workflow run notice matching ZCode's `<task-notification>` shape. */
export function formatLocalWorkflowTaskNotification(input: WorkflowTerminalNotificationInput): string {
  const subject = input.description ?? input.runId;
  const summary = input.summary ?? buildWorkflowTerminalSummary({
    subject,
    runStatus: input.runStatus,
    ...(input.stopReason === undefined ? {} : { stopReason: input.stopReason }),
  });
  const lines = ['<task-notification>', `<task-id>${escapeXml(input.runId)}</task-id>`];
  if (input.toolUseId) lines.push(`<tool-use-id>${escapeXml(input.toolUseId)}</tool-use-id>`);
  lines.push(`<status>${escapeXml(input.runStatus)}</status>`);
  if (input.stopReason !== undefined) lines.push(`<stop-reason>${escapeXml(input.stopReason)}</stop-reason>`);
  if (input.description) lines.push(`<description>${escapeXml(input.description)}</description>`);
  lines.push(`<summary>${escapeXml(summary)}</summary>`);
  if (input.result !== undefined) lines.push(`<result>${escapeXml(input.result)}</result>`);
  const providerStopError = input.failure?.providerStop === undefined
    ? undefined
    : formatWorkflowProviderStopError(input.failure, input.runId);
  if (providerStopError !== undefined) {
    lines.push(`<error>\n${escapeXmlText(providerStopError)}\n</error>`);
  } else if (input.error !== undefined) {
    lines.push(`<error>${escapeXml(input.error)}</error>`);
  }
  if (input.reports !== undefined) {
    const shown = input.reports.shown < input.reports.count ? ` shown="${input.reports.shown}"` : '';
    lines.push(`<reports count="${input.reports.count}"${shown}>`, escapeXml(input.reports.preview), '</reports>');
  }
  if (input.artifacts !== undefined) {
    const shown = input.artifacts.shown < input.artifacts.count ? ` shown="${input.artifacts.shown}"` : '';
    lines.push(`<artifacts count="${input.artifacts.count}"${shown}>`, escapeXml(input.artifacts.preview), '</artifacts>');
  }
  lines.push('</task-notification>');
  if (input.deliveryGuidance !== false) {
    lines.push('', workflowDeliveryGuidance({
      status: input.runStatus,
      stopReason: input.stopReason,
      hasArtifacts: input.artifacts !== undefined,
      runId: input.runId,
      scriptPath: input.scriptPath,
    }));
  }
  return truncateTaskNotification(lines.join('\n'));
}

/** Format a blocking escalation notice matching ZCode's `<workflow-escalation>` shape. */
export function formatWorkflowEscalationNotification(input: WorkflowEscalationNotificationInput): string {
  const lines = [
    ...SYSTEM_NOTIFICATION_BANNER,
    '<workflow-escalation>',
    `  <run-id>${escapeXml(input.runId)}</run-id>`,
    `  <run>${escapeXml(input.runLabel)}</run>`,
    `  <question-id>${escapeXml(input.qid)}</question-id>`,
    `  <subagent>${escapeXml(input.actor)}</subagent>`,
    `  <question>${escapeXml(clipText(input.question, WORKFLOW_HOLE_PROMPT_MAX_CHARS))}</question>`,
  ];
  if (input.context !== undefined && input.context.length > 0) {
    lines.push(`  <context>${escapeXml(clipText(input.context, WORKFLOW_HOLE_PROMPT_MAX_CHARS))}</context>`);
  }
  lines.push(
    '</workflow-escalation>',
    '',
    `Subagent ${input.actor} in workflow run ${input.runLabel} (${input.runId}) escalated a blocking question and is parked on that call waiting for your answer.`,
    `Next step: call ResolveWorkflowQuestion with question_id="${input.qid}" and your answer.`,
    'The run is still running: only the subagent that asked is parked — every other subagent and the script\'s control flow keep going. So do not drop what you are doing, but do not leave it unanswered either: nothing times out on its behalf.',
    'If this notification is ever lost, GetWorkflowRun lists the questions this run still owes an answer to.',
  );
  return truncateTaskNotification(lines.join('\n'));
}

/** Format a runtime hole notification matching ZCode's `<workflow-hole>` shape. */
export function formatWorkflowHoleNotification(input: WorkflowHoleNotificationInput): string {
  const lines = [
    ...SYSTEM_NOTIFICATION_BANNER,
    '<workflow-hole>',
    `  <run-id>${escapeXml(input.runId)}</run-id>`,
    `  <run>${escapeXml(input.runLabel)}</run>`,
    `  <hole-id>${escapeXml(input.holeId)}</hole-id>`,
    `  <name>${escapeXml(input.name)}</name>`,
    `  <type>${escapeXml(input.type)}</type>`,
  ];
  if (input.prompt !== undefined && input.prompt.length > 0) {
    lines.push(`  <prompt>${escapeXml(clipText(input.prompt, WORKFLOW_HOLE_PROMPT_MAX_CHARS))}</prompt>`);
  }
  if (input.draftPath !== undefined) lines.push(`  <draft>${escapeXml(input.draftPath)}</draft>`);
  if (input.line !== undefined) lines.push(`  <line>${input.line}</line>`);
  if (input.before !== undefined) lines.push(`  <before>${escapeXml(input.before)}</before>`);
  if (input.after !== undefined) lines.push(`  <after>${escapeXml(input.after)}</after>`);
  const where = input.before !== undefined && input.after !== undefined
    ? ` between phases "${input.before}" and "${input.after}"`
    : input.before !== undefined
      ? ` after phase "${input.before}"`
      : input.after !== undefined
        ? ` before phase "${input.after}"`
        : '';
  const draft = input.draftPath === undefined
    ? 'Read the run\'s script with GetWorkflowRun for the context'
    : `Read the draft at ${input.draftPath}${input.line === undefined ? '' : ` (the hole is on line ${input.line})`} for the context`;
  lines.push(
    '</workflow-hole>',
    '',
    `Workflow run ${input.runLabel} (${input.runId}) reached the hole "${input.name}" (${input.holeId})${where} and is waiting for you to write its body.`,
    `Next step: ${draft}, write the statements of the hole's function, and call FillWorkflowHole with run_id="${input.runId}" and hole_id="${input.holeId}" and the body as \`script\`.`,
    `The body is compiled where the hole stands and sees every binding declared before it; it must return a value of type \`${input.type}\` — or, when the next step is not known yet, do one step and end with a new tail hole of the same type named for the next step (\`return await hole<${input.type}>("…", …)\`); the last fill returns. Write only the statements — not the hole call, not an arrow, not the script around it.`,
    'Only this branch of the script is parked — every other subagent and the rest of the control flow keep going. So do not drop what you are doing, but do not leave it unfilled either: nothing times out on its behalf.',
    'If this notification is ever lost, GetWorkflowRun lists the holes this run is still waiting at.',
  );
  return truncateTaskNotification(lines.join('\n'));
}

/** Format a run-level stall notification matching ZCode's `<workflow-stall>` shape. */
export function formatWorkflowStallNotification(input: WorkflowStallNotificationInput): string {
  const minutes = Math.max(1, Math.round(input.sinceMs / 60_000));
  const lines = [
    ...SYSTEM_NOTIFICATION_BANNER,
    '<workflow-stall>',
    `  <run-id>${escapeXml(input.runId)}</run-id>`,
    `  <run>${escapeXml(input.runLabel)}</run>`,
    `  <since-ms>${Math.max(0, Math.floor(input.sinceMs))}</since-ms>`,
  ];
  if (input.reason !== undefined) lines.push(`  <dominant-reason>${escapeXml(input.reason)}</dominant-reason>`);
  if (input.cap !== undefined) lines.push(`  <cap>${input.cap}</cap>`);
  const reasonClause = input.reason === undefined
    ? 'the provider keeps failing requests'
    : `the provider keeps answering ${input.reason}`;
  const capClause = input.cap === undefined ? '' : ` (current fan-out ${input.cap})`;
  lines.push(
    '</workflow-stall>',
    '',
    `Workflow run ${input.runLabel} (${input.runId}) has not completed a model request in ${minutes} minutes; ${reasonClause} and the run is retrying with backoff${capClause}.`,
    'It is still running and needs nothing from you. Tell the user if they are waiting on it; they can stop it from the run card. Do not cancel or rebuild it on your own.',
  );
  return truncateTaskNotification(lines.join('\n'));
}
