import fs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { createReadStream, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fg from 'fast-glob';
import {
  ARTIFACT_CAPS,
  ARTIFACT_ID_PATTERN,
  WORLD_READ_CAPS,
  WorkflowError,
  type ArtifactPublishRequest,
  type ArtifactVersionRecord,
  type WorldReadOp,
} from '@zcode/dynamic-workflow';
import type { ProgramExecutor } from '../runtime/managed.js';
import { resolveSessionSandboxMode, type SandboxMode } from '../host/settings.js';

/**
 * `files.read` / `World.file` 的默认读取上限：64 MiB。
 *
 * world-read 的其余上限都住在纯包（`WORLD_READ_CAPS`）；这一条住在这里，因为它约束的是
 * driver 与宿主文件系统端口（`ctx.fs.readBytes`）之间的那一跳，而不是 facade 语义：dsh-fs
 * 要求 `maxBytes` 且超限以 `FS_TOO_LARGE` 拒绝而不是截断，所以这个数字只决定「多大的文件
 * 读得动」。`files.read` 用它，产物发布另传 `ARTIFACT_CAPS.maxFileBytes`（20 MiB）。
 */
export const DEFAULT_WORLD_READ_MAX_BYTES = 64 * 1024 * 1024;

/** `files.grep` 的一条命中。权威声明是 FACADE_DTS 里的 `declare interface GrepMatch`。 */
interface GrepMatch {
  path: string;
  line: number;
  text: string;
}

/** `git.status()` 的返回形状。权威声明是 FACADE_DTS 里的 `declare interface GitStatus`。 */
interface GitStatusResult {
  branch?: string;
  clean: boolean;
  staged: string[];
  unstaged: string[];
  untracked: string[];
}

// ——————————————————————————————— ripgrep 解析 ———————————————————————————————

/**
 * 从 `@deepseek-ai/dsh-tool-fs-search` 的 require 基座解析 `@vscode/ripgrep` 的 `rgPath`。
 *
 * 为什么是「它的基座」而不是我们自己的：ripgrep 二进制是 **dsh 文件搜索工具**的依赖
 * （`@deepseek-ai/dsh-tool-fs-search` 的 `dependencies` 里就有 `@vscode/ripgrep`），
 * 宿主安装它时把二进制放在包管理器决定的位置。从那个包的 package.json 出发解析，pnpm 的
 * 嵌套布局与 npm 的提升布局都能找到同一个二进制；从插件自己的位置解析只在提升布局下成立。
 *
 * 解析失败（包没装、只装了单个包、`rgPath` 不是字符串）返回 `undefined`——调用方据此回退到
 * PATH 上的 `rg`，再不行走进程内的 JS 遍历。**绝不抛错**：grep 是只读观察，一个缺失的
 * 二进制不该让整条 run 失败。
 *
 * `searchBase` 只对测试有意义：传一个 fake 包的 package.json 路径即可断言「经由那个基座
 * 解析」这条链路本身，而不依赖本机是否真的装了 `@vscode/ripgrep`。
 */
export function resolveBundledRipgrepPath(searchBase?: string): Promise<string | undefined> {
  if (searchBase !== undefined) return Promise.resolve().then(() => loadRipgrepFrom(searchBase));
  return (bundledRipgrep ??= Promise.resolve().then(() => {
    for (const base of searchPackageBases()) {
      const found = loadRipgrepFrom(base);
      if (found !== undefined) return found;
    }
    // A profile install does not contain `dsh-tool-fs-search`; the shipped Desktop
    // runtime keeps it (and the ripgrep platform package) inside app.asar and unpacks
    // only the native binary. Resolve that binary directly before giving up.
    return findRuntimeRipgrep();
  }));
}

/** 默认解析的缓存。二进制路径在一次宿主生命周期内不会变，而 grep 可能被每个站点调一次。 */
let bundledRipgrep: Promise<string | undefined> | undefined;

/** 我们自己的模块基座：`@deepseek-ai/dsh-tool-fs-search` 就在它的 node_modules 树上。 */
const moduleRequire = createRequire(import.meta.url);

/** 可用的 require 基座（按优先级）。每个都是真实文件路径，`createRequire` 才接受。 */
function searchPackageBases(): string[] {
  const bases: string[] = [];
  for (const specifier of ['@deepseek-ai/dsh-tool-fs-search/package.json', '@deepseek-ai/dsh-tool-fs-search']) {
    try {
      bases.push(moduleRequire.resolve(specifier));
    } catch { /* 这个包装法不可解析：换下一个 */ }
  }
  return bases;
}

/** 从 `base` 出发解析 `@vscode/ripgrep` 并取出 `rgPath`。任何失败都返回 `undefined`。 */
function loadRipgrepFrom(base: string): string | undefined {
  try {
    const scoped = createRequire(base);
    const entry = scoped.resolve('@vscode/ripgrep');
    const module = scoped(entry) as { rgPath?: unknown };
    if (typeof module.rgPath !== 'string' || module.rgPath.length === 0) return undefined;
    // Electron 把二进制打进 asar 时 `rgPath` 指向 asar 内的路径，进程无法执行它；
    // 官方 dsh 搜索工具做同一次改写（dsh-tool-fs-search/lib/index.js:126）。
    return process.versions.electron === undefined
      ? module.rgPath
      : module.rgPath.replace(/\.asar(?=[\\/])/u, '.asar.unpacked');
  } catch {
    return undefined;
  }
}

/**
 * `node_modules` roots of the shipped Desktop runtime. Electron exposes
 * `process.resourcesPath`; a plain Node process has no such root, so this
 * returns an empty list and the PATH fallback still applies.
 */
export function runtimeRipgrepRoots(source: { resourcesPath?: string; execPath?: string } = process as unknown as { resourcesPath?: string; execPath?: string }): string[] {
  const roots: string[] = [];
  const add = (root: string | undefined) => {
    if (root !== undefined && root !== '' && !roots.includes(root)) roots.push(root);
  };
  if (typeof source.resourcesPath === 'string' && source.resourcesPath !== '') {
    add(path.join(source.resourcesPath, 'app.asar.unpacked', 'dsh', 'node_modules'));
    add(path.join(source.resourcesPath, 'app.asar.unpacked', 'node_modules'));
  }
  if (typeof source.execPath === 'string' && source.execPath !== '') {
    add(path.join(path.dirname(source.execPath), 'resources', 'app.asar.unpacked', 'dsh', 'node_modules'));
  }
  return roots;
}

/**
 * The unpacked `@vscode/ripgrep-<platform>-<arch>/bin/rg` inside the shipped
 * runtime. `@vscode/ripgrep`'s own JS entry cannot be resolved from a profile
 * install, but the platform binary is unpacked next to app.asar and executable.
 */
export function findRuntimeRipgrep(roots: readonly string[] = runtimeRipgrepRoots()): string | undefined {
  const packageName = `@vscode/ripgrep-${process.platform}-${process.arch}`;
  const binary = process.platform === 'win32' ? 'rg.exe' : 'rg';
  for (const root of roots) {
    const candidate = path.join(root, packageName, 'bin', binary);
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch { /* candidate absent in this root */ }
  }
  return undefined;
}

// ——————————————————————————————— git.* 纯解析 ———————————————————————————————

/**
 * base ref 的严格字符集：首字符必须是字母/数字，其后允许 `[A-Za-z0-9._/@^~-]`。
 *
 * 首字符不许是 `-` 是唯一安全相关的部分：`-foo` 会被 git 当成选项而不是 ref。刻意排除空白、
 * `{}`（reflog 语法）、`:`（`ref:path`）与任何 `..`（区间）——它们超出单 ref 的语义。
 * 与官方 driver 的 `GIT_REF_PATTERN`（workflow-git-world-read.ts:80）逐字一致。
 */
const GIT_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/@^~-]*$/;

/** `rev-parse --show-prefix`：工作区相对仓库根的前缀（仓库根时为空串）。 */
const GIT_SHOW_PREFIX_ARGV = ['rev-parse', '--show-prefix'] as const;

/** `git status` 的固定 argv：`--branch` 供 branch 字段，`-- .` 把观察收在工作区内。 */
const GIT_STATUS_ARGV = ['status', '--porcelain=v2', '-z', '--branch', '--', '.'] as const;

/** 未跟踪文件的固定 argv：`--full-name` 把 cwd 相对拉成仓库根相对，与 status/diff 对齐。 */
const GIT_UNTRACKED_ARGV = ['ls-files', '--others', '--exclude-standard', '-z', '--full-name', '--', '.'] as const;

/** 校验一个 base ref，返回原串。缺省是 `HEAD`（由调用方在缺席时自己填）。 */
function gitRef(op: string, value: unknown): string {
  if (value === undefined) return 'HEAD';
  if (typeof value !== 'string') throw new WorkflowError('DriverError', `world-read ${op}: base must be a string, got ${typeof value}.`);
  if (value.length === 0) throw new WorkflowError('DriverError', `world-read ${op}: base must not be empty. Pass a ref such as "main" or omit it.`);
  if (value.startsWith('-')) throw new WorkflowError('DriverError', `world-read ${op}: base '${value}' starts with '-', which git would read as an option, not a ref. Pass a plain ref.`);
  if (value.includes('..')) throw new WorkflowError('DriverError', `world-read ${op}: base '${value}' is a '..' range; only a single ref is accepted. Pass one ref.`);
  if (!GIT_REF_PATTERN.test(value)) throw new WorkflowError('DriverError', `world-read ${op}: base '${value}' is not a valid ref. A ref starts with a letter or digit, followed by letters, digits and . _ / @ ^ ~ - (no whitespace or syntax characters such as {} :).`);
  return value;
}

/**
 * 校验一个**工作区相对** git 路径，返回分隔符归一成 `/` 的串。
 *
 * 只做词法检查（绝对路径、`-` 开头、`..` 段），**不要求路径存在**：`git.diff(HEAD, "gone.txt")`
 * 要能看一个已删除文件的补丁，而 realpath 检查会在 diff 跑起来之前就 ENOENT。
 * 与官方 `validateGitPath`（workflow-git-world-read.ts:174）同一判据。
 */
function gitPath(op: string, value: unknown): string {
  if (typeof value !== 'string') throw new WorkflowError('DriverError', `world-read ${op}: path must be a string, got ${typeof value}.`);
  if (value.length === 0) throw new WorkflowError('DriverError', `world-read ${op}: path must not be empty. Pass a workspace-relative path or omit it.`);
  if (value.startsWith('-')) throw new WorkflowError('DriverError', `world-read ${op}: path '${value}' starts with '-', which git could read as an option. Pass a path that does not start with '-'.`);
  if (looksAbsolute(value)) throw new WorkflowError('DriverError', `world-read ${op}: path '${value}' is absolute; only workspace-relative paths are accepted. Pass the path relative to the workspace root.`);
  // 归一必须在 `..` 检查之前：否则 `..\x` 会从段切分里溜过去。
  const normalized = value.replaceAll('\\', '/');
  if (normalized.split('/').includes('..')) throw new WorkflowError('DriverError', `world-read ${op}: path '${value}' contains a '..' segment and would leave the workspace. Pass a path inside the workspace.`);
  return normalized;
}

/** 绝对路径判定，不依赖当前平台（`node:path` 的 posix 版认不出 `C:\x`）。 */
function looksAbsolute(value: string): boolean {
  return value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:[\\/]?/.test(value);
}

/** `-z` 输出按 NUL 切段，丢掉终止符留下的空段。 */
function nulSegments(stdout: string): string[] {
  return stdout.split('\u0000').filter(segment => segment.length > 0);
}

/** 从第 `index` 个空格分隔字段起的整段余文（porcelain v2 的路径可以含空格，绝不整段 split）。 */
function fieldTail(line: string, index: number): string {
  let at = 0;
  for (let i = 0; i < index; i += 1) {
    const next = line.indexOf(' ', at);
    if (next === -1) return '';
    at = next + 1;
  }
  return line.slice(at);
}

/** 去重并排序：journal 存的是这个值，所以它必须只依赖内容而不依赖 git 的输出顺序。 */
function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * 剥掉工作区前缀，把仓库根相对路径换算成工作区相对路径。
 *
 * 前缀外的路径**大声失败**：`-- .` 已经保证路径都在工作区内，走到这里说明收束假设塌了；
 * 此时把一个带 `../` 的路径交给脚本，正是这套收束要防的那件事。
 */
function stripWorkspacePrefix(prefix: string, value: string): string {
  if (prefix.length === 0) return value;
  if (value.startsWith(prefix)) return value.slice(prefix.length);
  throw new WorkflowError('DriverError', `git reported path '${value}' outside the workspace prefix '${prefix}'. The pathspec should have scoped the read to the workspace, so the scoping is broken; report this as a bug.`);
}

/**
 * 解析 `git status --porcelain=v2 -z --branch -- .`（官方 parseGitStatusPorcelainV2 的移植）。
 *
 * 段首字符即记录类型：`#` 头信息、`1` 普通变更、`2` 重命名/复制、`u` 未合并、`?` 未跟踪。
 * `1`/`2` 的 `XY` 两位分别是暂存区与工作区状态，`.` 表示未变——所以一个文件可以同时进
 * staged 与 unstaged。`-z` 下 rename/copy 项占**两段**（新路径 + 原路径），必须多消费一段，
 * 否则原路径会被当成下一条记录并被静默丢掉。
 */
function parseGitStatus(stdout: string, prefix = ''): GitStatusResult {
  const staged: string[] = [];
  const unstaged: string[] = [];
  const untracked: string[] = [];
  let branch: string | undefined;

  const segments = nulSegments(stdout);
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (segment.startsWith('# branch.head ')) {
      const head = segment.slice('# branch.head '.length);
      // detached HEAD 时 git 写字面量 "(detached)"：此时 branch 缺席，而不是带着占位串。
      if (head !== '(detached)') branch = head;
      continue;
    }
    if (segment.startsWith('#')) continue;

    const kind = segment[0];
    if (kind === '1' || kind === '2') {
      const xy = segment.split(' ')[1] ?? '..';
      const file = fieldTail(segment, kind === '1' ? 8 : 9);
      if (kind === '2') index += 1;
      if (file.length === 0) continue;
      const relative = stripWorkspacePrefix(prefix, file);
      if (xy[0] !== undefined && xy[0] !== '.') staged.push(relative);
      if (xy[1] !== undefined && xy[1] !== '.') unstaged.push(relative);
      continue;
    }
    if (kind === 'u') {
      // 未合并（冲突）：算工作区待处理。一个冲突文件不是"已经准备好提交"。
      const file = fieldTail(segment, 10);
      if (file.length > 0) unstaged.push(stripWorkspacePrefix(prefix, file));
      continue;
    }
    if (kind === '?') {
      const file = fieldTail(segment, 1);
      if (file.length > 0) untracked.push(stripWorkspacePrefix(prefix, file));
    }
  }

  return {
    ...(branch === undefined ? {} : { branch }),
    clean: staged.length === 0 && unstaged.length === 0 && untracked.length === 0,
    staged: sortedUnique(staged),
    unstaged: sortedUnique(unstaged),
    untracked: sortedUnique(untracked),
  };
}

/** 把 `--name-only -z` / `ls-files -z` 的输出切成工作区相对路径列表。 */
function parseGitPathList(stdout: string, prefix = ''): string[] {
  return nulSegments(stdout).map(file => stripWorkspacePrefix(prefix, file));
}

// ——————————————————————————————— 产物（artifact）常量 ———————————————————————————————

/**
 * 扩展名 → MIME（官方 17 项，逐字同 workflow-artifact-publish.ts:478-495）。
 *
 * 表外的一律 `application/octet-stream`：**不做内容嗅探**（magic bytes 会引入第二个判据，
 * 两个判据迟早给出两个答案）。消费者是 UI 的精确分派，兜底必须是「我不认识它，给下载卡」。
 * 刻意**不含** zip / mp4：官方没有，加进来就是第二个事实源。
 */
const EXTENSION_CONTENT_TYPES: Readonly<Record<string, string>> = {
  csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  gif: 'image/gif',
  htm: 'text/html',
  html: 'text/html',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  json: 'application/json',
  markdown: 'text/markdown',
  md: 'text/markdown',
  pdf: 'application/pdf',
  png: 'image/png',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  svg: 'image/svg+xml',
  txt: 'text/plain',
  webp: 'image/webp',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** 裸 MIME（`type/subtype`，不带参数）：一条 `text/markdown; charset=utf-8` 会错过 UI 的精确分派。 */
const CONTENT_TYPE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/;

/** 文件名的扩展名（小写、不含点）。只认 `[a-z0-9]+`：`archive.tar.gz` 取 `gz`，`Makefile` 无扩展名。 */
function fileExtension(target: string): string | undefined {
  const name = path.basename(target);
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return undefined;
  const extension = name.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]+$/.test(extension) ? extension : undefined;
}

/** 待写入 artifact store 的一份内容。`file` 走二进制拷贝，`markdown` 走正文。 */
type ArtifactPayload =
  | { readonly bytes: Buffer; readonly contentType: string; readonly extension: string }
  | { readonly bytes: Buffer; readonly contentType: 'text/markdown'; readonly extension: '.md' };

/** 校验产物 id：字符集 `[A-Za-z0-9_.-]` 且 ≤ 64。非法 id 只可能来自接线错误，故用 DriverError。 */
function assertArtifactId(request: ArtifactPublishRequest): void {
  const { id } = request;
  if (typeof id !== 'string' || id.length === 0 || id.length > ARTIFACT_CAPS.maxIdLength || !ARTIFACT_ID_PATTERN.test(id)) {
    throw new WorkflowError('DriverError', `artifact.${request.op}: id '${String(id)}' is not a valid artifact id. Use at most ${ARTIFACT_CAPS.maxIdLength} characters from [A-Za-z0-9_.-].`);
  }
}

/** 一个可选的有界文本选项（title / description）。超限**拒绝不截断**：卡片上无处显示"被截过"。 */
function optionalText(op: ArtifactPublishRequest['op'], name: string, value: unknown, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new WorkflowError('DriverError', `artifact.${op}: opts.${name} must be a string, got ${typeof value}.`);
  if (value.length > max) throw new WorkflowError('ArtifactTooLarge', `artifact.${op}: opts.${name} is ${value.length} characters, over the cap of ${max}. Shorten it.`);
  return value;
}

/** 脚本给的 `opts`：认识的键逐个验类型与上限，绝不强转；不认识的键静默忽略。 */
function artifactOptions(request: ArtifactPublishRequest): { title?: string; description?: string; contentType?: string } {
  const raw = request.opts;
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new WorkflowError('DriverError', `artifact.${request.op}: opts must be an options object, got ${Array.isArray(raw) ? 'array' : raw === null ? 'null' : typeof raw}. Pass an object or omit the argument.`);
  }
  const bag = raw as { title?: unknown; description?: unknown; contentType?: unknown };
  const title = optionalText(request.op, 'title', bag.title, ARTIFACT_CAPS.maxTitleLength);
  const description = optionalText(request.op, 'description', bag.description, ARTIFACT_CAPS.maxDescriptionLength);
  // markdown 一族根本不读 contentType（官方同款）；file 的覆盖值必须是裸 MIME。
  const contentType = request.op === 'file' ? optionalContentType(bag.contentType) : undefined;
  return {
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(contentType === undefined ? {} : { contentType }),
  };
}

function optionalContentType(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new WorkflowError('DriverError', `artifact.file: opts.contentType must be a string, got ${typeof value}.`);
  if (!CONTENT_TYPE_PATTERN.test(value)) throw new WorkflowError('DriverError', `artifact.file: opts.contentType '${value}' is not a bare MIME type such as 'application/pdf'. Drop any parameters ('; charset=...'); the viewer dispatches on the exact string.`);
  return value;
}

/** `artifact.markdown` 的正文：UTF-8 计字节，超 256 KiB 拒绝。 */
function markdownPayload(request: ArtifactPublishRequest): ArtifactPayload {
  const content = request.content;
  if (typeof content !== 'string') throw new WorkflowError('DriverError', `artifact.markdown: content must be a string, got ${typeof content}.`);
  const bytes = Buffer.from(content, 'utf8');
  if (bytes.length > ARTIFACT_CAPS.maxMarkdownBytes) {
    throw new WorkflowError('ArtifactTooLarge', `artifact.markdown: content is ${bytes.length} bytes, over the cap of ${ARTIFACT_CAPS.maxMarkdownBytes} bytes. Shorten it, or write the long content to a workspace file and publish it with artifact.file.`);
  }
  return { bytes, contentType: 'text/markdown', extension: '.md' };
}

/** dsh-fs 端口错误码判定（错误经 cordis 服务边界过来，只带 `code` 这一个稳定字段）。 */
function fsCodeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

function isMissingExecutableError(error: unknown): boolean {
  const code = fsCodeOf(error);
  if (code === 'ENOENT') return true;
  return error instanceof Error && /\bENOENT\b/i.test(error.message);
}

function armAbortTimeout(parentSignal: AbortSignal, timeoutMs: number, message: string) {
  const controller = new AbortController();
  const deadline = performance.now() + timeoutMs;
  let timer: NodeJS.Timeout | undefined;
  const arm = () => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) controller.abort(new Error(message));
    else timer = setTimeout(arm, Math.min(remaining, 2_147_483_647));
  };
  arm();
  return {
    signal: AbortSignal.any([parentSignal, controller.signal]),
    timedOut: () => controller.signal.aborted,
    dispose: () => { if (timer !== undefined) clearTimeout(timer); },
  };
}

export class DshProgramExecutor implements ProgramExecutor {
  private sandboxMode?: SandboxMode;
  constructor(readonly ctx: any, readonly parent: any, readonly cwd: string, sandboxMode?: SandboxMode) {
    this.sandboxMode = sandboxMode;
  }
  setSandboxMode(mode?: SandboxMode): void {
    this.sandboxMode = mode;
  }
  async value(program: string, bindings: any[], signal: AbortSignal, timeoutMs: number | null = null) {
    const policy = this.ctx.sandboxPolicy.resolve({
      session: this.parent?.session,
      ...(this.sandboxMode !== undefined ? { mode: this.sandboxMode } : {}),
    });
    const spec = this.ctx.ptcRuntime.resolve({ program, bindings, cwd: this.cwd, signal, timeoutMs, sandboxPolicy: policy });
    const result = await this.ctx.ptcRuntime.run(spec);
    if (result.error) throw new Error(`Managed process ${result.error.kind}: ${result.error.message ?? JSON.stringify(result.error)}`);
    return result.value;
  }
  async run(program: string, exchange: (message: any) => Promise<any>, signal: AbortSignal) {
    await this.value(program, [{ global: 'workflow', functions: { exchange } }], signal);
  }
}

export class World {
  /** 解析过的真实路径缓存：grep 一次可能对同一个文件报上千条命中。 */
  private readonly located = new Map<string, string>();
  /** 工作区根的 realpath（macOS 的 `/tmp` → `/private/tmp` 一类软链必须只归一一次）。 */
  private rootPromise: Promise<string> | undefined;
  private sandboxMode?: SandboxMode;

  constructor(
    readonly ctx: any,
    readonly parent: any,
    readonly cwd: string,
    readonly artifactRoot: string,
    readonly signal: AbortSignal,
    sandboxMode?: SandboxMode,
  ) {
    this.sandboxMode = sandboxMode;
  }

  setSandboxMode(mode?: SandboxMode): void {
    this.sandboxMode = mode;
  }

  getSandboxMode(): SandboxMode {
    return this.sandboxMode ?? resolveSessionSandboxMode(this.ctx, this.parent);
  }

  private async workspaceRoot(): Promise<string> {
    return (this.rootPromise ??= fs.realpath(this.cwd));
  }

  /**
   * 把一个工作区相对路径解析成真实路径，并判定它是否仍在工作区内。
   *
   * 三态而不是抛错，是因为两个调用方要不同的错误码：world-read 报 `DriverError`，产物发布
   * 报 `ArtifactPathOutsideWorkspace` / `ArtifactSourceMissing`。判据（`relative` 的规范化
   * 结果不以 `..` 段开头且不是绝对路径）与官方 `resolveWithinWorkspace` 相同，额外做了
   * realpath 复核：一个指向工作区外的软链按解析后的真实路径判越界。
   */
  private async locate(relative: string): Promise<
    { ok: true; target: string } | { ok: false; reason: 'invalid' | 'outside' | 'missing'; cause?: unknown }
  > {
    if (typeof relative !== 'string' || relative.length === 0 || path.isAbsolute(relative)) return { ok: false, reason: 'invalid' };
    const cached = this.located.get(relative);
    if (cached !== undefined) return { ok: true, target: cached };
    const base = await this.workspaceRoot();
    let target: string;
    try {
      target = await fs.realpath(path.resolve(base, relative));
    } catch (cause) {
      return { ok: false, reason: 'missing', cause };
    }
    const diff = path.relative(base, target);
    if (diff === '..' || diff.startsWith(`..${path.sep}`) || path.isAbsolute(diff)) return { ok: false, reason: 'outside' };
    this.located.set(relative, target);
    return { ok: true, target };
  }

  async local(relative: string) {
    const located = await this.locate(relative);
    if (located.ok) return located.target;
    if (located.reason === 'invalid') throw new Error('Expected a workspace-relative path');
    if (located.reason === 'outside') throw new Error('Path leaves the workflow workspace');
    throw located.cause;
  }

  /**
   * 读一个工作区内的文件，最多 `cap` 字节。
   *
   * `ctx.fs.readBytes` **始终**传 `cap + 1`：dsh-fs 的 `maxBytes` 是必填参数且超限以
   * `FS_TOO_LARGE` 拒绝而不是截断（dsh-fs README:57），所以多要一个字节才能在本侧区分
   * 「恰好 cap」与「超过 cap」，最坏也只多读一个字节。端口自己的超限拒绝同样是本侧的上限
   * 违规，归一成 `WorldReadCapExceeded`（节点级、脚本可 catch）。
   */
  async file(relative: string, cap: number = DEFAULT_WORLD_READ_MAX_BYTES) {
    const target = await this.local(relative);
    const resolved = await this.ctx.fs.resolve(target, { cwd: this.cwd, signal: this.signal });
    let bytes: Uint8Array;
    try {
      bytes = await this.ctx.fs.readBytes(resolved, this.signal, cap + 1);
    } catch (error) {
      if (fsCodeOf(error) === 'FS_TOO_LARGE') throw new WorkflowError('WorldReadCapExceeded', `File exceeds ${cap} bytes`);
      throw error;
    }
    if (bytes.length > cap) throw new WorkflowError('WorldReadCapExceeded', `File exceeds ${cap} bytes`);
    return Buffer.from(bytes);
  }

  /**
   * 解析可执行文件并把 argv 收进沙箱 confinement。`command` 与 grep 共用这一处：
   * 两个调用点各写一遍 resolve+confine，就会有一天两条路对同一个命令给出不同 argv。
   */
  private async resolveConfined(command: string, argv: string[], signal: AbortSignal): Promise<string[]> {
    const executable = await this.ctx.subprocess.resolveExecutable(command, undefined, signal);
    const resolved = [executable, ...argv];
    const policy = this.ctx.sandboxPolicy.resolve({
      session: this.parent?.session,
      ...(this.sandboxMode !== undefined ? { mode: this.sandboxMode } : {}),
    });
    return policy.mode === 'danger-full-access'
      ? resolved
      : (await this.ctx.sandbox.confine(resolved, policy, signal)).argv;
  }

  async command(command: string, argv: string[] = [], options: any = {}) {
    if (typeof command !== 'string' || !command) throw new WorkflowError('DriverError', 'world.run: cmd must be a non-empty string.');
    if (!Array.isArray(argv) || argv.some(a => typeof a !== 'string')) throw new WorkflowError('DriverError', 'world.run: args must be an array of strings.');
    if (typeof options !== 'object' || options === null || Array.isArray(options)) throw new WorkflowError('DriverError', 'world.run: opts must be an options object.');
    const timeout = options.timeoutMs ?? WORLD_READ_CAPS.runDefaultTimeoutMs;
    if (!Number.isInteger(timeout) || timeout < 1) throw new WorkflowError('DriverError', `world.run: opts.timeoutMs must be an integer >= 1, got ${String(timeout)}.`);
    const output = options.output === undefined ? 'full' : options.output;
    let tail: number | undefined;
    const tailCap = Math.min(WORLD_READ_CAPS.runStdoutMaxBytes, WORLD_READ_CAPS.runStderrMaxBytes);
    if (output !== 'full' && output !== 'discard') {
      if (typeof output !== 'object' || output === null || Array.isArray(output) || Object.keys(output).length !== 1 || !Object.hasOwn(output, 'tail')) {
        throw new WorkflowError('DriverError', `world.run: opts.output must be "full", "discard", or { tail: n } with n from 1 to ${tailCap}.`);
      }
      tail = output.tail;
      if (typeof tail !== 'number' || !Number.isInteger(tail) || tail < 1 || tail > tailCap) throw new WorkflowError('DriverError', `world.run: opts.output.tail must be an integer from 1 to ${tailCap}.`);
    }
    const watch = armAbortTimeout(this.signal, timeout, 'Workflow command timed out');
    const signal = watch.signal;
    let overflow = '';
    try {
      signal.throwIfAborted();
      const confined = await this.resolveConfined(command, argv, signal);
      signal.throwIfAborted();
      const handle = this.ctx.subprocess.spawn({
        argv: confined,
        cwd: this.cwd,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        graceMs: 2_000,
        signal,
      });
      if (!handle.stdout || !handle.stderr) {
        handle.terminate();
        await handle.waitForExit().catch(() => undefined);
        throw new Error('Managed subprocess provider did not provide output pipes');
      }
      const capture = (stream: NodeJS.ReadableStream, name: 'stdout' | 'stderr') => new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const keepTail = typeof tail === 'number' ? tail : undefined;
        const cap = output === 'discard' ? 0 : keepTail ?? (name === 'stdout' ? WORLD_READ_CAPS.runStdoutMaxBytes : WORLD_READ_CAPS.runStderrMaxBytes);
        let size = 0;
        stream.on('data', (chunk: Buffer | string) => {
          if (output === 'discard' || overflow) return;
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (keepTail === undefined && size + bytes.length > cap) {
            overflow = name;
            handle.terminate();
            return;
          }
          if (keepTail === undefined) {
            chunks.push(bytes);
            size += bytes.length;
            return;
          }
          chunks.push(bytes);
          size += bytes.length;
          while (size > keepTail && chunks.length) {
            const excess = size - keepTail;
            if (chunks[0].length <= excess) size -= chunks.shift()!.length;
            else { chunks[0] = chunks[0].subarray(excess); size -= excess; }
          }
        });
        stream.on('end', () => resolve(Buffer.concat(chunks, size).toString('utf8')));
        stream.on('error', reject);
      });
      let outcome: { exitCode: number | null; signal: NodeJS.Signals | null };
      let stdout: string;
      let stderr: string;
      try {
        const [finished, out, err] = await Promise.all([handle.done, capture(handle.stdout, 'stdout'), capture(handle.stderr, 'stderr')]);
        outcome = finished;
        stdout = out;
        stderr = err;
      } catch (error) {
        handle.terminate();
        await handle.waitForExit().catch(() => undefined);
        if (watch.timedOut()) throw new WorkflowError('DriverError', `world.run '${command}' timed out after ${timeout}ms. Raise opts.timeoutMs or narrow the work.`);
        this.signal.throwIfAborted();
        if (overflow) throw new WorkflowError('WorldReadCapExceeded', `world.run '${command}': ${overflow} exceeded its output cap. Pass opts.output: { tail: n } to keep the last n bytes, or "discard" if only the exit code matters.`);
        throw error;
      }
      if (watch.timedOut()) throw new WorkflowError('DriverError', `world.run '${command}' timed out after ${timeout}ms. Raise opts.timeoutMs or narrow the work.`);
      this.signal.throwIfAborted();
      if (outcome.signal !== null || outcome.exitCode === null) throw new WorkflowError('DriverError', `world.run '${command}' did not run to completion (${outcome.signal ?? 'unknown signal'}).`);
      if (overflow) throw new WorkflowError('WorldReadCapExceeded', `world.run '${command}': ${overflow} exceeded its output cap. Pass opts.output: { tail: n } to keep the last n bytes, or "discard" if only the exit code matters.`);
      return { exitCode: outcome.exitCode, stdout, stderr };
    } catch (error) {
      if (watch.timedOut() && !(error instanceof WorkflowError)) throw new WorkflowError('DriverError', `world.run '${command}' timed out after ${timeout}ms. Raise opts.timeoutMs or narrow the work.`);
      this.signal.throwIfAborted();
      throw error;
    } finally { watch.dispose(); }
  }

  async git(args: string[]) {
    const result = await this.command('git', args);
    if (result.exitCode !== 0) {
      const detail = result.stderr.split('\n', 1)[0]?.trim() || 'git command failed';
      throw new WorkflowError('DriverError', `git ${args.join(' ')} failed (exit=${result.exitCode}): ${detail}`);
    }
    return result.stdout;
  }

  /** 工作区相对仓库根的前缀（仓库根时为空串）。 */
  private async gitPrefix(): Promise<string> {
    return (await this.git([...GIT_SHOW_PREFIX_ARGV])).replace(/\r?\n$/, '');
  }

  // ——————————————————————————————— files.grep ———————————————————————————————

  /**
   * `files.grep(pattern, glob?)`：先试宿主自带的 ripgrep，再试 PATH，最后进程内遍历。
   *
   * 三条路都遵守同一组上限（`WORLD_READ_CAPS.grepMaxMatches` /
   * `grepMaxSerializedBytes`），超限一律 `WorldReadCapExceeded` 而不是截断——截断把一份
   * 悄悄残缺的世界视图交给脚本，而脚本接下来会拿它去扇出。
   */
  private async grep(pattern: string, glob: string | undefined): Promise<GrepMatch[]> {
    const rgPath = await this.findRipgrep();
    if (rgPath !== undefined) return this.grepWithRipgrep(rgPath, pattern, glob);
    return this.grepInProcess(pattern, glob);
  }

  /** 宿主自带的 `@vscode/ripgrep` 优先，其次 PATH 上的 `rg`；都没有返回 `undefined`。 */
  private async findRipgrep(): Promise<string | undefined> {
    const bundled = await resolveBundledRipgrepPath();
    if (bundled !== undefined) return bundled;
    try {
      return await this.ctx.subprocess.resolveExecutable('rg', undefined, this.signal);
    } catch {
      this.signal.throwIfAborted();
      return undefined;
    }
  }

  /**
   * 走 ripgrep。argv 里 `--no-config` 是**安全相关**的：宿主上的 `RIPGREP_CONFIG_PATH`
   * 可以注入 `--pre`（对每个命中文件执行任意预处理程序）或 `--follow`（遍历到工作区外），
   * 而一次未受限的 spawn 会照单全收。与官方 dsh 文件搜索工具同一处理
   * （dsh-tool-fs-search/lib/index.js:174）。
   *
   * **总命中 cap+1 提前终止**：`--max-count cap+1` 只是每文件上限（rg 没有总命中上限的
   * flag），所以 stdout 按行流式解析，第 cap+1 条命中一到就 terminate 进程并拒绝——不物化
   * 剩余结果，也不等它跑完。官方走端口的 `headLimit: cap + 1`，效果相同。
   */
  private async grepWithRipgrep(rgPath: string, pattern: string, glob: string | undefined): Promise<GrepMatch[]> {
    const cap = WORLD_READ_CAPS.grepMaxMatches;
    const argv = ['--no-config', '--json', '--max-count', String(cap + 1)];
    if (glob !== undefined) argv.push('--glob', glob);
    argv.push('--', pattern, '.');
    // 与 world.run 同一个缺省墙钟：搜索卡住时不该无限期占着站点（官方那一侧由工具超时
    // 策略负责，这里没有那层，所以给一个同量级的上界）。
    const timeoutMs = WORLD_READ_CAPS.runDefaultTimeoutMs;
    const watch = armAbortTimeout(this.signal, timeoutMs, 'files.grep timed out');
    const signal = watch.signal;
    let fallbackToProcess = false;
    try {
      const handle = this.ctx.subprocess.spawn({
        argv: await this.resolveConfined(rgPath, argv, signal),
        cwd: this.cwd,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        graceMs: 2_000,
        signal,
      });
      return await this.collectRipgrep(handle, cap);
    } catch (error) {
      if (watch.timedOut()) {
        throw new WorkflowError('DriverError', `files.grep timed out after ${timeoutMs}ms. Narrow the pattern or add a glob.`);
      }
      if (!this.signal.aborted && isMissingExecutableError(error)) {
        fallbackToProcess = true;
      } else {
        throw error;
      }
    } finally {
      watch.dispose();
    }
    if (fallbackToProcess) return this.grepInProcess(pattern, glob);
    return [];
  }

  /** 流式消费一次 ripgrep 运行：解析 JSON 行、执行上限、校验路径、归一退出码。 */
  private async collectRipgrep(handle: any, cap: number): Promise<GrepMatch[]> {
    if (!handle.stdout || !handle.stderr) {
      handle.terminate();
      await handle.waitForExit().catch(() => undefined);
      throw new WorkflowError('DriverError', 'files.grep: subprocess provider did not provide output pipes');
    }
    const matches: GrepMatch[] = [];
    let bytes = 2;
    let pending = '';
    let stderr = '';
    let failure: Error | undefined;
    const consume = (line: string) => {
      if (!line) return;
      let record: any;
      try { record = JSON.parse(line); } catch { return; }
      if (record?.type !== 'match') return;
      const relative = String(record.data.path.text).replace(/^\.\//, '').replaceAll('\\', '/');
      const match: GrepMatch = { path: relative, line: record.data.line_number, text: String(record.data.lines.text).replace(/\r?\n$/, '') };
      matches.push(match);
      bytes += Buffer.byteLength(JSON.stringify(match)) + 1;
      if (matches.length > cap) throw new WorkflowError('WorldReadCapExceeded', `files.grep: over ${cap} matches (the cap). Narrow the pattern or add a glob.`);
      if (bytes > WORLD_READ_CAPS.grepMaxSerializedBytes) throw new WorkflowError('WorldReadCapExceeded', `files.grep: result is over the ${WORLD_READ_CAPS.grepMaxSerializedBytes}-byte cap. Narrow the pattern or add a glob.`);
    };
    handle.stderr.on('data', (chunk: Buffer | string) => { if (stderr.length < 8 * 1024) stderr += chunk.toString(); });
    handle.stdout.on('data', (chunk: Buffer | string) => {
      pending += chunk.toString();
      let newline = pending.indexOf('\n');
      while (!failure && newline !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        try { consume(line); } catch (error) { failure = error as Error; handle.terminate(); return; }
        newline = pending.indexOf('\n');
      }
    });
    const drained = new Promise<void>((resolve, reject) => {
      handle.stdout.on('end', () => {
        if (!failure && pending.length > 0) {
          try { consume(pending); } catch (error) { failure = error as Error; handle.terminate(); }
        }
        resolve();
      });
      handle.stdout.on('error', reject);
    });
    let outcome: { exitCode: number | null; signal: NodeJS.Signals | null };
    try {
      [outcome] = await Promise.all([handle.done, drained]);
    } catch (error) {
      handle.terminate();
      await handle.waitForExit().catch(() => undefined);
      if (failure) throw failure;
      this.signal.throwIfAborted();
      throw error;
    }
    // 上限拒绝优先于「被自己终止」：后者是前者的执行手段，不是一次失败的观察。
    if (failure) throw failure;
    this.signal.throwIfAborted();
    if (outcome.signal !== null || outcome.exitCode === null) {
      throw new WorkflowError('DriverError', `files.grep: ripgrep did not run to completion (${outcome.signal ?? 'unknown signal'}).`);
    }
    if (outcome.exitCode > 1) {
      const detail = stderr.split('\n', 1)[0]?.trim() || `ripgrep exited ${outcome.exitCode}`;
      throw new WorkflowError('DriverError', `files.grep: ${detail}`);
    }
    // 命中路径仍逐个做 realpath 包含校验（与 files.read 同一判据）。
    for (const match of matches) await this.local(match.path);
    return matches;
  }

  /**
   * host 没有可用的 ripgrep 时的进程内遍历（fast-glob + 逐行正则）。
   *
   * 三条与 ripgrep 对齐的规则：
   *   1. **跳过 `.git` 与隐藏文件**（rg 默认不搜隐藏文件；`dot: false` 即此意，`.git/**`
   *      再显式写一次作为纵深防御）。
   *   2. **跳过二进制**：文件前 8 KiB 含 NUL 即视为二进制（与 git 的启发式同一判据）。
   *   3. **遵守 glob**：不带斜杠的 glob 按 rg 语义在任意深度匹配文件名；带斜杠的按 fast-glob
   *      的相对路径语义。
   *
   * 只在 cap+1 条命中处停手：命中数超过 cap 立即拒绝，不再读剩下的文件。
   */
  private async grepInProcess(pattern: string, glob: string | undefined): Promise<GrepMatch[]> {
    const cap = WORLD_READ_CAPS.grepMaxMatches;
    let regex: RegExp;
    try {
      regex = new RegExp(pattern);
    } catch (error) {
      throw new WorkflowError('DriverError', `files.grep: '${pattern}' is not a valid regular expression: ${(error as Error).message}`);
    }
    const files = await fg(grepGlobPattern(glob), { cwd: this.cwd, onlyFiles: true, followSymbolicLinks: false, dot: false, ignore: ['.git/**'] });
    files.sort();
    const matches: GrepMatch[] = [];
    let bytes = 2;
    for (const relative of files) {
      this.signal.throwIfAborted();
      let target: string;
      try {
        target = await this.local(relative);
      } catch {
        // 列出目录之后消失的文件、或指向工作区外的软链：跳过而不是让整次 grep 失败
        // （ripgrep 对读不了的文件同样是报错后继续）。
        continue;
      }
      if (!(await isTextFile(target))) continue;
      const lines = createInterface({ input: createReadStream(target, { encoding: 'utf8' }), crlfDelay: Infinity });
      let lineNumber = 0;
      try {
        for await (const line of lines) {
          lineNumber += 1;
          regex.lastIndex = 0;
          if (!regex.test(line)) continue;
          const match: GrepMatch = { path: relative.replaceAll('\\', '/'), line: lineNumber, text: line };
          matches.push(match);
          bytes += Buffer.byteLength(JSON.stringify(match)) + 1;
          if (matches.length > cap) throw new WorkflowError('WorldReadCapExceeded', `files.grep: over ${cap} matches (the cap). Narrow the pattern or add a glob.`);
          if (bytes > WORLD_READ_CAPS.grepMaxSerializedBytes) throw new WorkflowError('WorldReadCapExceeded', `files.grep: result is over the ${WORLD_READ_CAPS.grepMaxSerializedBytes}-byte cap. Narrow the pattern or add a glob.`);
        }
      } finally {
        lines.close();
      }
    }
    return matches;
  }

  async read(op: WorldReadOp, args: unknown[]): Promise<unknown> {
    this.signal.throwIfAborted();
    if (op === 'read') return (await this.file(String(args[0]))).toString('utf8');
    if (op === 'glob') {
      const pattern = args[0];
      if (typeof pattern !== 'string' || path.isAbsolute(pattern) || pattern.split(/[\\/]/).includes('..')) throw new Error('Invalid workspace glob');
      const matches = await fg(pattern, { cwd: this.cwd, onlyFiles: true, followSymbolicLinks: false, dot: true, ignore: ['.git/**'] });
      if (matches.length > WORLD_READ_CAPS.globMaxFiles) throw new WorkflowError('WorldReadCapExceeded', 'glob exceeds 2000 files');
      return matches.sort();
    }
    if (op === 'grep') {
      if (args.length < 1 || args.length > 2) throw new WorkflowError('DriverError', `world-read grep takes 1~2 arguments (pattern, glob?), got ${args.length}.`);
      const [pattern, glob] = args;
      if (typeof pattern !== 'string' || (glob !== undefined && typeof glob !== 'string')) throw new WorkflowError('DriverError', 'world-read grep: pattern and glob must be strings.');
      return this.grep(pattern, glob);
    }
    if (op === 'run') {
      if (args.length < 1 || args.length > 3) throw new WorkflowError('DriverError', `world.run takes 1 to 3 arguments (cmd, args?, opts?), got ${args.length}.`);
      if (typeof args[0] !== 'string' || !args[0]) throw new WorkflowError('DriverError', 'world.run: cmd must be a non-empty string.');
      const argv = args[1] ?? [];
      if (!Array.isArray(argv) || argv.some(value => typeof value !== 'string')) throw new WorkflowError('DriverError', 'world.run: args must be an array of strings.');
      const options = args[2] ?? {};
      if (typeof options !== 'object' || options === null || Array.isArray(options)) throw new WorkflowError('DriverError', 'world.run: opts must be an options object.');
      return this.command(args[0], argv, options);
    }
    if (op === 'git-diff') {
      if (args.length > 2) throw new WorkflowError('DriverError', `world-read git-diff takes 0~2 arguments (base?, path?), got ${args.length}.`);
      const base = gitRef('git-diff', args[0]);
      // path 只做词法校验，**不要求存在**：diff 一个已删除文件是这个原语的正常用法。
      const target = args[1] === undefined ? undefined : gitPath('git-diff', args[1]);
      // `--relative` 让补丁文本里的 `a/… b/…` 头以工作区（cwd）为基准；补丁文本没法事后剥前缀，
      // 所以只能让 git 自己按这个基准输出。`--no-ext-diff` 拦住宿主的 diff.external/GIT_EXTERNAL_DIFF。
      const diff = await this.git(['diff', '--no-ext-diff', '--relative', base, '--', target ?? '.']);
      if (Buffer.byteLength(diff) > WORLD_READ_CAPS.gitDiffMaxBytes) {
        throw new WorkflowError('WorldReadCapExceeded', `git.diff: output is over the ${WORLD_READ_CAPS.gitDiffMaxBytes}-byte cap. Pass a path to narrow.`);
      }
      return diff;
    }
    if (op === 'git-changed-files') {
      if (args.length > 1) throw new WorkflowError('DriverError', `world-read git-changed-files takes 0~1 arguments (base?), got ${args.length}.`);
      const given = args[0];
      const base = given === undefined ? undefined : gitRef('git-changed-files', given);
      // 线上路径一律仓库根相对，解析时剥掉工作区前缀（ls-files 靠 --full-name 对齐）。
      const prefix = await this.gitPrefix();
      const paths = parseGitPathList(await this.git(['diff', '--name-only', '-z', base ?? 'HEAD', '--', '.']), prefix);
      if (base === undefined) {
        paths.push(...parseGitPathList(await this.git([...GIT_UNTRACKED_ARGV]), prefix));
      }
      return [...new Set(paths)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    }
    if (op === 'git-status') {
      if (args.length !== 0) throw new WorkflowError('DriverError', `world-read git-status takes 0 arguments, got ${args.length}.`);
      const prefix = await this.gitPrefix();
      return parseGitStatus(await this.git([...GIT_STATUS_ARGV]), prefix);
    }
    if (op === 'git-log') {
      const count = args[0] ?? WORLD_READ_CAPS.gitLogDefaultCount;
      if (!Number.isSafeInteger(count) || Number(count) < 1 || Number(count) > WORLD_READ_CAPS.gitLogMaxCount) throw new WorkflowError('WorldReadCapExceeded', 'git.log count must be 1..100');
      const records = await this.git(['log', `-${count}`, '--format=%H%x00%s%x00%an%x00%aI%x00']);
      const parts = records.split('\0'); const commits = [];
      for (let i = 0; i + 3 < parts.length; i += 4) commits.push({ hash: parts[i].trim(), subject: parts[i+1], author: parts[i+2], date: parts[i+3] });
      return commits;
    }
    throw new Error(`Unsupported world operation ${op}`);
  }

  /**
   * 发布一份用户面产物（`artifact.file` / `artifact.markdown`）。
   *
   * 顺序不是随意的：**先 id、再 opts、最后 IO**。id/opts 校验最便宜且与装配无关；一次读盘
   * 在形状不对时是白做的功，更糟的是它可能用一条 IO 错误盖掉真正的病因。
   *
   * 上限一律用纯包的 `ARTIFACT_CAPS`（20 MiB / 256 KiB / title 120 / description 500 /
   * id 64），超限**拒绝不截断**——一份被悄悄截断的 PDF 是一件坏交付物，而一条指名上限的
   * 拒绝是脚本能据以改写自己的契约。
   */
  async publish(request: ArtifactPublishRequest): Promise<ArtifactVersionRecord> {
    this.signal.throwIfAborted();
    assertArtifactId(request);
    const options = artifactOptions(request);
    const payload = request.op === 'file'
      ? await this.filePayload(request, options.contentType)
      : markdownPayload(request);
    const file = `${createHash('sha256').update(`${request.runId}:${request.id}:${request.version}`).digest('hex')}${payload.extension}`;
    await fs.mkdir(this.artifactRoot, { recursive: true });
    const destination = path.join(this.artifactRoot, file);
    await fs.writeFile(`${destination}.tmp`, payload.bytes);
    await fs.rename(`${destination}.tmp`, destination);
    const sourcePath = request.op === 'file'
      // 出处用**脚本给的那个路径**（归一后），不是 realpath：卡片上的「在工作区显示」要指回
      // 用户认得的那个位置，而不是软链的落点。
      ? request.path!.replaceAll('\\', '/').replace(/^\.\//, '')
      : undefined;
    return {
      id: request.id,
      kind: request.op,
      version: request.version,
      ...(options.title === undefined ? {} : { title: options.title }),
      ...(options.description === undefined ? {} : { description: options.description }),
      // contentType 取本侧算出的那个（扩展名表 + opts.contentType 覆盖），而不是落盘名回推：
      // UI 在这个字符串上做精确分派，让落盘实现成为权威会把分派结果绑到存储细节上。
      contentType: payload.contentType,
      bytes: payload.bytes.length,
      uri: `dsh-workflow-artifact:${file}`,
      ...(sourcePath === undefined ? {} : { sourcePath }),
      publishedAt: Date.now(),
    };
  }

  /** `artifact.file` 的字节：路径解析（realpath 复核）+ 20 MiB cap + contentType 判定。 */
  private async filePayload(request: ArtifactPublishRequest, override: string | undefined): Promise<ArtifactPayload> {
    const given = request.path;
    if (typeof given !== 'string' || given.length === 0) {
      throw new WorkflowError('DriverError', `artifact.file: path must be a non-empty string, got ${typeof given}. Pass the workspace-relative path the subagent wrote.`);
    }
    const located = await this.locate(given);
    if (!located.ok) {
      if (located.reason === 'missing') {
        throw new WorkflowError('ArtifactSourceMissing', `artifact.file: '${given}' does not exist or is not a regular file. Confirm the subagent actually wrote it before publishing.`, { cause: located.cause });
      }
      // 发布把字节拷进一个持久 store 交给用户，所以软链按解析后的真实路径判越界。
      throw new WorkflowError('ArtifactPathOutsideWorkspace', `artifact.file: path '${given}' resolves outside the workspace (symlinks are judged by their real path). Only files inside the workspace can be published.`);
    }
    const cap = ARTIFACT_CAPS.maxFileBytes;
    let bytes: Buffer;
    try {
      bytes = await this.file(given, cap);
    } catch (error) {
      if (error instanceof WorkflowError && error.code === 'WorldReadCapExceeded') {
        throw new WorkflowError('ArtifactTooLarge', `artifact.file: '${given}' is over the cap of ${cap} bytes. Publish a smaller artifact (a summary, a slice, or a compressed version).`);
      }
      const code = fsCodeOf(error);
      if (code === 'FS_NOT_FOUND' || code === 'FS_NOT_REGULAR_FILE' || code === 'FS_NOT_DIRECTORY') {
        throw new WorkflowError('ArtifactSourceMissing', `artifact.file: '${given}' does not exist or is not a regular file. Confirm the subagent actually wrote it before publishing.`, { cause: error });
      }
      throw error;
    }
    const extension = fileExtension(located.target);
    return {
      bytes,
      contentType: override ?? (extension === undefined ? undefined : EXTENSION_CONTENT_TYPES[extension]) ?? 'application/octet-stream',
      extension: extension === undefined ? '' : `.${extension}`,
    };
  }
}

/**
 * `files.grep` 的 glob 归一：不带斜杠的 glob 在 rg 里匹配**任意深度**的文件名
 * （`*.ts` 命中 `a/b.ts`），而 fast-glob 把它当根目录相对。补 `**​/` 让回退路径与 ripgrep 的
 * 语义一致，而不是悄悄少搜几层目录。
 */
function grepGlobPattern(glob: string | undefined): string {
  if (glob === undefined || glob.length === 0) return '**/*';
  const normalized = glob.replaceAll('\\', '/');
  return normalized.includes('/') ? normalized : `**/${normalized}`;
}

/** 文件是否按文本搜索：前 8 KiB 含 NUL 即视为二进制（git 的启发式）。打不开的文件跳过。 */
async function isTextFile(target: string): Promise<boolean> {
  let handle: FileHandle;
  try {
    handle = await fs.open(target, 'r');
  } catch {
    return false;
  }
  try {
    const sniff = Buffer.alloc(8 * 1024);
    const { bytesRead } = await handle.read(sniff, 0, sniff.length, 0);
    return !sniff.subarray(0, bytesRead).includes(0);
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}
