import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { SAVED_WORKFLOW_SENTINEL, parseDefinition, assertContained, assertDirectoryWithin, type SavedMeta } from './saved.js';

/**
 * 草稿目录：项目工作区之下，与 `.dsh/workflows`（保存的定义）平级。
 * 目录自带一份 `.gitignore: *`——草稿是会话的便利，不是要被提交的源码。
 */
export const WORKFLOW_DRAFT_DIR = '.dsh/workflow-drafts';

/** 草稿文件名主干：Unicode 字母/数字与 `_ . -` 之外的一概丢掉，空白连成 `-`，截 64。 */
export function workflowDraftSlug(name: string): string {
  const reduced = Array.from(
    name
      .trim()
      .replace(/\s+/gu, '-')
      .replace(/[^\p{L}\p{N}_.-]/gu, ''),
  ).slice(0, 64).join('').replace(/^[.-]+|[.-]+$/gu, '');
  return reduced === '' || /^\.+$/u.test(reduced) ? 'workflow' : reduced;
}

function shortHash(source: string): string {
  return createHash('sha256').update(source).digest('hex').slice(0, 8);
}

/** 文件名安全片段：`hole#21b40fca` → `hole21b40fca`。 */
function safePart(value: string): string {
  const reduced = value.replace(/[^A-Za-z0-9_.-]/gu, '').replace(/^\.+/, '');
  return reduced === '' ? 'draft' : reduced;
}

async function draftDirectory(cwd: string): Promise<string> {
  const root = await fs.realpath(cwd);
  const dir = path.join(cwd, WORKFLOW_DRAFT_DIR);
  // 与保存路径同一条纪律：mkdir 之前复核最近的已存在祖先，写盘前复核目录 realpath。
  // 预置的 `.dsh/workflow-drafts` junction 因此不能把草稿写到工作区外。
  await assertDirectoryWithin(root, dir);
  await fs.mkdir(dir, { recursive: true });
  const realDir = await fs.realpath(dir);
  assertContained(root, realDir);
  // 只在缺席时写一次：用户改过就不再动它，项目自己的 .gitignore 一个字都不碰。
  try { await fs.writeFile(path.join(realDir, '.gitignore'), '*\n', { encoding: 'utf8', flag: 'wx' }); }
  catch (error: any) { if (error.code !== 'EEXIST') throw error; }
  return realDir;
}

/**
 * 写一份工作流草稿，返回绝对路径。文件名 `<slug>-<hash8>.ts`：同一份字节得到同一个文件
 * （重复提交幂等），改一个字就是另一个文件——草稿绝不在模型背后覆盖它正在编辑的那一份。
 * 写不进去（只读 checkout、盘满）返回 `undefined`：草稿是尽力而为，调用本身照常完成。
 */
export async function writeWorkflowDraft(
  cwd: string,
  input: { name: string; source: string },
): Promise<{ path: string } | undefined> {
  if (!cwd) return undefined;
  try {
    const dir = await draftDirectory(cwd);
    const file = path.join(dir, `${workflowDraftSlug(input.name)}-${shortHash(input.source)}.ts`);
    try { await fs.writeFile(file, input.source, { encoding: 'utf8', flag: 'wx' }); }
    catch (error: any) { if (error.code !== 'EEXIST') throw error; }
    return { path: file };
  } catch {
    return undefined;
  }
}

/**
 * 写一份 fill 文件：`.dsh/workflow-drafts/fill-<runId>-<holeId 去符号>.ts`。
 *
 * 与草稿不同，这里允许原地覆盖：模型下一次只改一行、把同一个路径交回来，是这条路的正常
 * 用法；一次内联重提把上一次的 fill 文件换成新字节，正是「工作副本」的语义。先用 `.tmp`
 * 再 rename，读者永远不会看到写了一半的文件。
 */
export async function writeFillDraft(
  cwd: string,
  input: { runId: string; holeId: string; body: string },
): Promise<{ path: string }> {
  const dir = await draftDirectory(cwd);
  const file = path.join(dir, `fill-${safePart(input.runId)}-${safePart(input.holeId)}.ts`);
  await fs.writeFile(`${file}.tmp`, input.body, { encoding: 'utf8' });
  await fs.rename(`${file}.tmp`, file);
  return { path: file };
}

/**
 * 补全成功后把**有效脚本**原地写回 run 的草稿（官方「The draft after a fill」）。
 *
 * `scriptPath` 不变，所以 `GetWorkflowRun.scriptPath`、`UiHole.draftPath/line` 在补全后仍指向
 * 同一份、且行号仍对得上。文件若以 `/* zcode-workflow` 块开头，块原样保留——块的行数正是
 * `metadata.scriptLineOffset` 的来源，只替换正文才不会让偏移失真。
 *
 * 写不进去（只读 checkout、盘满）返回 `false`：补全本身已经生效，草稿只是工作副本。
 */
export async function rewriteDraftScript(file: string, script: string, root?: string): Promise<boolean> {
  try {
    let target = file;
    if (root !== undefined) {
      // 传了根就按根复核：草稿文件的父目录与文件本身（若已存在）都必须解析到根内。
      // 写临时文件再 rename，落到 target 的目录项上，不会顺着目标软链写到别处。
      const realRoot = await fs.realpath(root);
      await assertDirectoryWithin(realRoot, path.dirname(file));
      const realParent = await fs.realpath(path.dirname(file));
      assertContained(realRoot, realParent);
      target = path.join(realParent, path.basename(file));
      try { target = await fs.realpath(target); } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
      assertContained(realRoot, target);
    }
    let prefix = '';
    try {
      const current = await fs.readFile(target, 'utf8');
      if (current.trimStart().startsWith(SAVED_WORKFLOW_SENTINEL)) {
        const lines = current.split('\n');
        let first = 0;
        while (first < lines.length && !lines[first]!.trim()) first += 1;
        let end = first + 1;
        while (end < lines.length && lines[end]!.trim() !== '*/') end += 1;
        if (end < lines.length) prefix = `${lines.slice(0, end + 1).join('\n')}\n`;
      }
    } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
    await fs.writeFile(`${target}.tmp`, `${prefix}${script}`, { encoding: 'utf8' });
    await fs.rename(`${target}.tmp`, target);
    return true;
  } catch {
    return false;
  }
}

/** 删除一份草稿；不在工作区内时抛错（与读同一条 realpath 纪律）。 */
export async function discardDraft(cwd: string, file: string): Promise<boolean> {
  const root = await fs.realpath(cwd);
  let target: string;
  try { target = await fs.realpath(file); }
  catch (error: any) { if (error.code === 'ENOENT') return false; throw error; }
  assertContained(root, target);
  try { await fs.unlink(target); return true; }
  catch (error: any) { if (error.code === 'ENOENT') return false; throw error; }
}

export interface ReadScriptFileResult {
  script: string;
  absolutePath: string;
  meta?: SavedMeta;
  bodyLineOffset?: number;
}

/**
 * 读一个工作区里的脚本文件。默认**剥掉** `/* zcode-workflow` 元数据块（保存定义/草稿带块时
 * 正文才是脚本）；`keepMetadata` 用于 EvalWorkflowSnippet——那里的 `path` 是整文件即代码，
 * 一段恰好以 sentinel 开头的片段不该被当成声明块。
 *
 * realpath 包含检查与 World.local 同一判据：指向工作区外的软链拒绝读取。
 */
export async function readWorkflowScriptFile(
  cwd: string,
  inputPath: string,
  options: { keepMetadata?: boolean } = {},
): Promise<ReadScriptFileResult> {
  const absolute = path.isAbsolute(inputPath) ? inputPath : path.resolve(cwd, inputPath);
  const [root, real] = await Promise.all([fs.realpath(cwd), fs.realpath(absolute)]);
  assertContained(root, real);
  const text = await fs.readFile(real, 'utf8');
  if (options.keepMetadata === true || !text.trimStart().startsWith(SAVED_WORKFLOW_SENTINEL)) {
    return { script: text, absolutePath: real };
  }
  const parsed = parseDefinition(text);
  return { script: parsed.script, absolutePath: real, meta: parsed.meta, bodyLineOffset: parsed.bodyLineOffset };
}

/**
 * Read a fill body verbatim inside the workspace without stripping `/* zcode-workflow` blocks.
 * Preserves workspace realpath containment while matching ZCode's `workflow_fill_file_unreadable` error shape.
 */
export async function readFillScriptFile(
  cwd: string,
  inputPath: string,
): Promise<{ script: string; absolutePath: string }> {
  const absolute = path.isAbsolute(inputPath) ? inputPath : path.resolve(cwd, inputPath);
  let root: string;
  let real: string;
  try {
    [root, real] = await Promise.all([fs.realpath(cwd), fs.realpath(absolute)]);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`workflow_fill_file_unreadable: ${describeScriptPath(cwd, absolute)} could not be read: ${reason}. Nothing was filled.`);
  }
  assertContained(root, real);
  let script: string;
  try {
    script = await fs.readFile(real, 'utf8');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`workflow_fill_file_unreadable: ${describeScriptPath(cwd, real)} could not be read: ${reason}. Nothing was filled.`);
  }
  if (script.length === 0) {
    throw new Error(`workflow_fill_file_unreadable: ${describeScriptPath(cwd, real)} is empty. Nothing was filled.`);
  }
  return { script, absolutePath: real };
}

/**
 * 脚本文件在模型面的写法：工作区内给相对路径（统一 `/`），否则保留绝对路径。
 * 模型接下来要 `Edit` 这个文件，而它别处用的就是这种写法。
 */
export function describeScriptPath(cwd: string, absolute: string): string {
  const relation = path.relative(cwd, absolute);
  if (relation !== '' && relation !== '..' && !relation.startsWith(`..${path.sep}`) && !path.isAbsolute(relation)) {
    return relation.split(path.sep).join('/');
  }
  if (relation === '') return path.basename(absolute);
  return absolute;
}
