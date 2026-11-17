#!/usr/bin/env node
/**
 * End-to-end ACP transport check for dsh-workflow.
 *
 *   node scripts/verify-acp.mjs [--profile dwf-acp] [--cwd <workspace>] [--timeout 240000] [--json]
 *
 * Starts the profile's ACP stdio server, creates a session on the local gateway,
 * asks the model to load the dynamic-workflows skill and call `CreateWorkflow`,
 * answers the resulting `session/request_permission` with an allow option, and
 * reports whether the approval round-trip and the prompt both settled. Exit 0
 * means the ACP transport carried a real approval request for CreateWorkflow.
 *
 * The DSH CLI itself is located from --cli, DSH_CLI, or the DeepSeek Harness
 * install. `MAGPIE_GATEWAY_KEY` is read from the environment or `~/.dsh/.env`
 * when present; the value is never printed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(name);
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback;
};
const json = argv.includes('--json');
const profile = option('--profile', 'dwf-acp');
if (!/^[A-Za-z0-9._-]+$/.test(profile)) fail(`invalid profile name: ${profile}`);
const cwd = path.resolve(option('--cwd', process.cwd()));
const timeoutMs = Number(option('--timeout', '240000'));
const cli = option('--cli', process.env.DSH_CLI ?? path.join(
  process.env.LOCALAPPDATA ?? '',
  'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd',
));

const summary = {
  ok: false,
  profile,
  cwd,
  cli,
  initialized: false,
  protocolVersion: undefined,
  sessionId: undefined,
  permissionRequests: [],
  toolCalls: [],
  updates: 0,
  promptResponse: undefined,
  sawCreateWorkflow: false,
  stderrTail: '',
  error: '',
};

let child;
let nextId = 1;
let buffer = '';
const pending = new Map();
const stderr = [];
const timeout = setTimeout(() => finish(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);

try {
  start();
} catch (error) {
  finish(error);
}

function start() {
  if (!fs.existsSync(cli)) throw new Error(`dsh CLI not found: ${cli}; pass --cli`);
  const env = { ...process.env, ...localEnv() };
  const launcher = electronLauncher(cli);
  if (launcher) {
    env.ELECTRON_RUN_AS_NODE = '1';
    child = spawn(launcher.exe, ['--expose-internals', launcher.cliJs, '--profile', profile], {
      cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } else {
    child = spawn(`"${cli}"`, ['--profile', profile], {
      cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], shell: true,
    });
  }
  child.on('error', error => finish(error));
  child.on('exit', code => {
    if (!summary.ok && !summary.error) summary.error = `server exited with code ${code}`;
  });
  child.stderr.on('data', chunk => {
    stderr.push(String(chunk));
    if (stderr.length > 40) stderr.shift();
  });
  readline.createInterface({ input: child.stdout }).on('line', line => {
    if (line.trim() !== '') receive(line);
  });
  run().catch(error => finish(error));
}

/**
 * The shipped `dsh.cmd` runs Electron as Node (`ELECTRON_RUN_AS_NODE=1`) on
 * `dsh-desktop-host/lib/cli.js`. Spawning that exe directly avoids cmd.exe
 * quoting for the install path, which contains spaces.
 */
function electronLauncher(cmdPath) {
  const base = path.dirname(cmdPath);
  const exe = path.resolve(base, '..', '..', '..', '..', 'DeepSeek Harness.exe');
  const cliJs = path.resolve(base, '..', '..', '..', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
  return fs.existsSync(exe) && fs.existsSync(cliJs) ? { exe, cliJs } : undefined;
}

async function run() {
  const init = await request('initialize', {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: 'dsh-workflow-acp-verify', version: '0.1.0' },
  });
  summary.initialized = true;
  summary.protocolVersion = init?.protocolVersion;
  log(`initialize → protocol ${init?.protocolVersion}`);

  const session = await request('session/new', { cwd, mcpServers: [] });
  summary.sessionId = session?.sessionId;
  if (!summary.sessionId) throw new Error('session/new returned no sessionId');
  log(`session/new → ${summary.sessionId}`);

  const promptText = [
    'You are verifying the DeepSeek Harness dynamic-workflow plugin over ACP.',
    'Call tools in exactly this order:',
    '1. Call the skill tool with {"name":"dynamic-workflows"}.',
    '2. Call CreateWorkflow with this exact input (one JSON object):',
    JSON.stringify({ name: 'acp approval probe', script: 'phase("probe");\nreturn { ok: true, answer: 2 };' }),
    'Do not call any other tool. After both calls settle, reply with one short sentence that includes the run id.',
  ].join('\n');
  log('session/prompt → asking the model for skill + CreateWorkflow');
  summary.promptResponse = await request('session/prompt', {
    sessionId: summary.sessionId,
    prompt: [{ type: 'text', text: promptText }],
  });
  log(`session/prompt → stopReason ${summary.promptResponse?.stopReason ?? 'unknown'}`);

  try { await request('session/close', { sessionId: summary.sessionId }, 15000); } catch { /* close is best effort */ }
  finish();
}

function receive(line) {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method !== undefined) {
    if (message.id !== undefined) {
      handleServerRequest(message).catch(error => respond(message.id, undefined, { code: -32603, message: String(error?.message ?? error) }));
      return;
    }
    handleNotification(message);
    return;
  }
  const waiter = pending.get(message.id);
  if (!waiter) return;
  pending.delete(message.id);
  if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message ?? JSON.stringify(message.error)}`));
  else waiter.resolve(message.result);
}

function handleNotification(message) {
  if (message.method !== 'session/update') return;
  summary.updates += 1;
  const update = message.params?.update ?? {};
  const kind = update.sessionUpdate ?? update.type ?? '';
  if (kind === 'tool_call' || kind === 'tool_call_update' || kind === 'toolCall') {
    const id = update.toolCallId ?? update.tool_call_id ?? '';
    const title = update.title ?? update.name ?? update.toolName ?? '';
    summary.toolCalls.push({ id, title, kind: update.kind, status: update.status });
    log(`session/update → ${kind} ${title} ${update.status ?? ''}`.trim());
    if (/createworkflow/i.test(String(title))) summary.sawCreateWorkflow = true;
  }
}

async function handleServerRequest(message) {
  if (message.method === 'session/request_permission') {
    const params = message.params ?? {};
    const options = Array.isArray(params.options) ? params.options : [];
    const choice = options.find(item => item.kind === 'allow_once')
      ?? options.find(item => item.kind === 'allow_always')
      ?? options[0];
    const record = {
      title: params.toolCall?.title ?? params.toolCall?.name ?? '',
      toolCallId: params.toolCall?.toolCallId ?? '',
      optionKinds: options.map(item => item.kind),
      selected: choice?.optionId ?? null,
    };
    summary.permissionRequests.push(record);
    if (/workflow/i.test(JSON.stringify(params))) summary.sawCreateWorkflow = true;
    log(`session/request_permission → ${record.title || record.toolCallId} [${record.optionKinds.join(', ')}] selected ${record.selected ?? 'cancelled'}`);
    respond(message.id, choice
      ? { outcome: { outcome: 'selected', optionId: choice.optionId } }
      : { outcome: { outcome: 'cancelled' } });
    return;
  }
  log(`server request ${message.method} (unsupported) → method not found`);
  respond(message.id, undefined, { code: -32601, message: `unsupported client method ${message.method}` });
}

function request(method, params, overrideTimeout) {
  if (!child || !child.stdin.writable) return Promise.reject(new Error('server stdin is closed'));
  const id = nextId++;
  const payload = { jsonrpc: '2.0', id, method, params };
  const promise = new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, method });
    if (overrideTimeout) setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      reject(new Error(`${method} timed out`));
    }, overrideTimeout).unref?.();
  });
  child.stdin.write(`${JSON.stringify(payload)}\n`);
  return promise;
}

function respond(id, result, error) {
  if (!child || !child.stdin.writable) return;
  const payload = { jsonrpc: '2.0', id, ...(error ? { error } : { result: result ?? null }) };
  child.stdin.write(`${JSON.stringify(payload)}\n`);
}

function notify(method, params) {
  if (!child || !child.stdin.writable) return;
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
}

function finish(error) {
  clearTimeout(timeout);
  if (summary.finished) return;
  summary.finished = true;
  if (error) summary.error = error instanceof Error ? error.message : String(error);
  summary.stderrTail = stderr.join('').split('\n').slice(-12).join('\n');
  summary.ok = !summary.error
    && summary.initialized
    && Boolean(summary.sessionId)
    && summary.permissionRequests.length > 0
    && summary.permissionRequests.every(entry => entry.selected)
    && summary.sawCreateWorkflow
    && summary.promptResponse !== undefined;
  if (child && !child.killed) {
    try { notify('session/cancel', { sessionId: summary.sessionId }); } catch { /* ignore */ }
    try { child.stdin.end(); } catch { /* ignore */ }
    setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, 3000).unref?.();
  }
  const output = JSON.stringify(summary, undefined, json ? 0 : 2);
  if (json) process.stdout.write(`${output}\n`);
  else process.stdout.write(`${output}\n`);
  process.exitCode = summary.ok ? 0 : 1;
  if (!json) {
    log(`result: ${summary.ok ? 'ACP approval round-trip verified' : 'NOT verified'}${summary.error ? ` — ${summary.error}` : ''}`);
  }
}

function localEnv() {
  const values = {};
  try {
    const text = fs.readFileSync(path.join(os.homedir(), '.dsh', '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (match && !line.trim().startsWith('#')) values[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
  } catch { /* no local env file */ }
  return values;
}

function log(message) {
  if (!json) process.stderr.write(`[acp] ${message}\n`);
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}