import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SAVED_WORKFLOW_SENTINEL, SavedWorkflows, analyzeSavedScript, assertContained, isPathInside,
} from '../src/host/saved.js';
import {
  WORKFLOW_DRAFT_DIR, describeScriptPath, discardDraft, readWorkflowScriptFile, rewriteDraftScript, writeFillDraft, writeWorkflowDraft,
} from '../src/host/drafts.js';

const SCRIPT = 'const value = 1;\nreturn value;';

let root: string;
let cwd: string;
let home: string;
let workflows: SavedWorkflows;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwf-saved-'));
  cwd = path.join(root, 'project');
  home = path.join(root, 'home');
  await fs.mkdir(cwd, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  workflows = new SavedWorkflows(home);
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe('saved workflow files', () => {
  it('saves into .dsh/workflows and lists flat metadata without the script', async () => {
    const written = await workflows.save(cwd, 'review', 'project', { description: 'Review a diff', whenToUse: 'Before merging' }, SCRIPT);
    expect(written.path).toBe(path.join(await fs.realpath(cwd), '.dsh', 'workflows', 'review.dwf.ts'));
    expect(written.overwritten).toBe(false);
    const text = await fs.readFile(written.path, 'utf8');
    expect(text.startsWith(SAVED_WORKFLOW_SENTINEL)).toBe(true);
    const listed = await workflows.list(cwd);
    expect(listed.workflows).toEqual([{
      name: 'review', description: 'Review a diff', whenToUse: 'Before merging', scope: 'project', path: written.path,
    }]);
    expect(listed.invalid).toBeUndefined();
    expect(JSON.stringify(listed)).not.toContain(SCRIPT);
  });

  it('reports unreadable definitions with path and reason instead of listing them as usable', async () => {
    const directory = workflows.directory(cwd, 'project');
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'broken.dwf.ts'), 'not a workflow', 'utf8');
    await workflows.save(cwd, 'good', 'project', { description: 'Fine' }, SCRIPT);
    const listed = await workflows.list(cwd);
    expect(listed.workflows.map(entry => entry.name)).toEqual(['good']);
    expect(listed.invalid).toHaveLength(1);
    expect(listed.invalid![0]!.path).toContain('broken.dwf.ts');
    expect(listed.invalid![0]!.reason).toContain('metadata block');
  });

  it('plans the landing path, overwrite and shadowing before writing', async () => {
    const first = await workflows.plan(cwd, 'shared', 'global');
    expect(first.overwrite).toBe(false);
    expect(first.path).toBe(path.join(home, 'workflows', 'shared.dwf.ts'));
    await workflows.save(cwd, 'shared', 'global', { description: 'Global one' }, SCRIPT);
    const second = await workflows.plan(cwd, 'shared', 'global');
    expect(second.overwrite).toBe(true);
    const project = await workflows.plan(cwd, 'shared', 'project');
    // 官方枚举：项目档会遮蔽同名的全局档。
    expect(project.shadowing).toBe('hides_global');
    await workflows.save(cwd, 'shared', 'project', { description: 'Project one' }, SCRIPT);
    // 反方向：全局档被已有的项目档遮蔽。
    expect((await workflows.plan(cwd, 'shared', 'global')).shadowing).toBe('hidden_by_project');
    const listed = await workflows.list(cwd);
    expect(listed.shadowed).toMatchObject([{ name: 'shared', scope: 'global' }]);
    expect(listed.shadowed![0]!.path).toContain(path.join('workflows', 'shared.dwf.ts'));
    expect(listed.shadowed![0]!.shadowedBy).toContain(path.join('.dsh', 'workflows', 'shared.dwf.ts'));
  });

  it('refuses to overwrite without approval and refuses a second write with the same flag', async () => {
    await workflows.save(cwd, 'once', 'project', { description: 'One' }, SCRIPT);
    await expect(workflows.save(cwd, 'once', 'project', { description: 'Two' }, SCRIPT)).rejects.toThrow('already exists');
    const replaced = await workflows.save(cwd, 'once', 'project', { description: 'Two' }, SCRIPT, true);
    expect(replaced.overwritten).toBe(true);
    expect((await workflows.get(cwd, 'once')).meta.description).toBe('Two');
  });

  it('deletes only inside its own directory', async () => {
    await workflows.save(cwd, 'gone', 'project', { description: 'Temporary' }, SCRIPT);
    await expect(workflows.delete(cwd, 'gone', 'project')).resolves.toEqual({ deleted: true });
    await expect(workflows.delete(cwd, 'gone', 'project')).rejects.toThrow('does not exist');
  });

  it('rejects a symlinked definition that points outside the workflow directory', async () => {
    const directory = workflows.directory(cwd, 'project');
    await fs.mkdir(directory, { recursive: true });
    const outside = path.join(root, 'outside.dwf.ts');
    await fs.writeFile(outside, `${SAVED_WORKFLOW_SENTINEL}\ndescription: Outside\n*/\n${SCRIPT}`, 'utf8');
    const link = path.join(directory, 'escape.dwf.ts');
    let linked = false;
    try { await fs.symlink(outside, link); linked = true; } catch { /* Windows without symlink privilege */ }
    if (linked) {
      await expect(workflows.get(cwd, 'escape', 'project')).rejects.toThrow('escapes its directory');
    } else {
      // 权限不允许建软链时，至少把包含判据本身钉死。
      const [realDirectory, realOutside] = await Promise.all([fs.realpath(directory), fs.realpath(outside)]);
      expect(isPathInside(realDirectory, realOutside)).toBe(false);
      expect(() => assertContained(realDirectory, realOutside)).toThrow('escapes its directory');
    }
  });

  it('refuses a workflows directory that symlinks outside the workspace root', async (context) => {
    const outside = path.join(root, 'outside-workflows');
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, 'escape.dwf.ts'), `${SAVED_WORKFLOW_SENTINEL}\ndescription: Outside\n*/\n${SCRIPT}`, 'utf8');
    const directory = workflows.directory(cwd, 'project');
    await fs.mkdir(path.dirname(directory), { recursive: true });
    let linked = false;
    try { await fs.symlink(outside, directory); linked = true; }
    catch { try { await fs.symlink(outside, directory, 'junction'); linked = true; } catch { /* no symlink privilege */ } }
    if (!linked) { context.skip(); return; }
    // 包含检查的根是工作区，不是 `.dsh/workflows` 的 realpath：目录整棵指向外面也要被拒。
    await expect(workflows.get(cwd, 'escape', 'project')).rejects.toThrow('escapes');
    const listed = await workflows.list(cwd);
    expect(listed.workflows).toEqual([]);
    expect(listed.invalid?.[0]?.reason).toContain('escapes');
    await expect(workflows.get(cwd, 'ghost', 'project')).rejects.toThrow('does not exist');
  });

  it('refuses to save through a workflows directory that links outside the workspace', async (context) => {
    const outside = path.join(root, 'outside-save-target');
    await fs.mkdir(outside, { recursive: true });
    const directory = workflows.directory(cwd, 'project');
    await fs.mkdir(path.dirname(directory), { recursive: true });
    try { await fs.symlink(outside, directory, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error: any) {
      if (error?.code === 'EPERM' || error?.code === 'EACCES' || error?.code === 'ENOSYS') { context.skip(); return; }
      throw error;
    }
    // 目标文件尚不存在：旧实现先 `writeFile(flag:'wx')` 写到工作区外，再因 realpath 越界
    // 抛错——文件已经留下了。现在目录本身在写盘前就被拒。
    await expect(workflows.save(cwd, 'escape', 'project', { description: 'Escape' }, SCRIPT)).rejects.toThrow('escapes its directory');
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('refuses to create .dsh/workflows through a .dsh directory that links outside the workspace', async (context) => {
    const outside = path.join(root, 'outside-dsh-target');
    await fs.mkdir(outside, { recursive: true });
    const dsh = path.join(cwd, '.dsh');
    try { await fs.symlink(outside, dsh, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error: any) {
      if (error?.code === 'EPERM' || error?.code === 'EACCES' || error?.code === 'ENOSYS') { context.skip(); return; }
      throw error;
    }
    // `workflows` 尚不存在：recursive mkdir 会替我们在软链目标里建出它，所以祖先要在
    // mkdir 之前复核。
    await expect(workflows.save(cwd, 'escape', 'project', { description: 'Escape' }, SCRIPT)).rejects.toThrow('escapes its directory');
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('only analyzes saved scripts (no model resolution) and keeps diagnostic codes', () => {
    expect(analyzeSavedScript(SCRIPT)).toEqual({ ok: true, diagnostics: [] });
    const broken = analyzeSavedScript('return missingName;');
    expect(broken.ok).toBe(false);
    expect(broken.diagnostics.length).toBeGreaterThan(0);
    expect(typeof broken.diagnostics[0]!.code).toBe('number');
  });

  it('rejects invalid names and scopes before touching disk', async () => {
    await expect(workflows.save(cwd, '..', 'project', { description: 'Bad' }, SCRIPT)).rejects.toThrow('Invalid workflow name');
    await expect(workflows.save(cwd, 'ok', 'elsewhere' as never, { description: 'Bad' }, SCRIPT)).rejects.toThrow('Invalid scope');
  });
});

describe('workflow drafts', () => {
  it('writes <slug>-<hash8>.ts with a self-ignoring directory and is idempotent for the same bytes', async () => {
    const first = await writeWorkflowDraft(cwd, { name: 'Review PR #12', source: SCRIPT });
    const second = await writeWorkflowDraft(cwd, { name: 'Review PR #12', source: SCRIPT });
    expect(first).toBeDefined();
    expect(second!.path).toBe(first!.path);
    expect(path.dirname(first!.path)).toBe(path.join(cwd, WORKFLOW_DRAFT_DIR));
    expect(path.basename(first!.path)).toMatch(/^Review-PR-12-[a-f0-9]{8}\.ts$/);
    expect(await fs.readFile(first!.path, 'utf8')).toBe(SCRIPT);
    expect(await fs.readFile(path.join(cwd, WORKFLOW_DRAFT_DIR, '.gitignore'), 'utf8')).toBe('*\n');
    const changed = await writeWorkflowDraft(cwd, { name: 'Review PR #12', source: `${SCRIPT}\n// edited` });
    expect(changed!.path).not.toBe(first!.path);
  });

  it('writes fill files with the run id and a symbol-free hole id', async () => {
    const written = await writeFillDraft(cwd, { runId: 'dwfrun-1', holeId: 'hole#21b40fca', body: 'return 1;' });
    expect(path.basename(written.path)).toBe('fill-dwfrun-1-hole21b40fca.ts');
    expect(await fs.readFile(written.path, 'utf8')).toBe('return 1;');
    await writeFillDraft(cwd, { runId: 'dwfrun-1', holeId: 'hole#21b40fca', body: 'return 2;' });
    expect(await fs.readFile(written.path, 'utf8')).toBe('return 2;');
  });

  it('refuses to write drafts through a workflow-drafts directory that links outside the workspace', async (context) => {
    const outside = path.join(root, 'outside-draft-target');
    await fs.mkdir(outside, { recursive: true });
    const directory = path.join(cwd, WORKFLOW_DRAFT_DIR);
    await fs.mkdir(path.dirname(directory), { recursive: true });
    try { await fs.symlink(outside, directory, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error: any) {
      if (error?.code === 'EPERM' || error?.code === 'EACCES' || error?.code === 'ENOSYS') { context.skip(); return; }
      throw error;
    }
    // 草稿是尽力而为：越界时 writeWorkflowDraft 返回 undefined，而不是把文件留在外面。
    expect(await writeWorkflowDraft(cwd, { name: 'escape', source: SCRIPT })).toBeUndefined();
    await expect(writeFillDraft(cwd, { runId: 'run', holeId: 'hole', body: 'return 1;' })).rejects.toThrow('escapes');
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('refuses to rewrite a draft whose parent directory links outside the workspace', async (context) => {
    const outside = path.join(root, 'outside-rewrite-target');
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, 'draft.ts'), 'return 0;', 'utf8');
    const directory = path.join(cwd, WORKFLOW_DRAFT_DIR);
    await fs.mkdir(path.dirname(directory), { recursive: true });
    try { await fs.symlink(outside, directory, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error: any) {
      if (error?.code === 'EPERM' || error?.code === 'EACCES' || error?.code === 'ENOSYS') { context.skip(); return; }
      throw error;
    }
    expect(await rewriteDraftScript(path.join(directory, 'draft.ts'), 'return 1;', cwd)).toBe(false);
    expect(await fs.readFile(path.join(outside, 'draft.ts'), 'utf8')).toBe('return 0;');
  });

  it('reads a script file whole or with its metadata block stripped', async () => {
    const file = path.join(cwd, 'with-meta.ts');
    const text = `${SAVED_WORKFLOW_SENTINEL}\ndescription: Drafted\n*/\nreturn 1;`;
    await fs.writeFile(file, text, 'utf8');
    const stripped = await readWorkflowScriptFile(cwd, 'with-meta.ts');
    expect(stripped.script.trim()).toBe('return 1;');
    expect(stripped.meta?.description).toBe('Drafted');
    const whole = await readWorkflowScriptFile(cwd, 'with-meta.ts', { keepMetadata: true });
    expect(whole.script).toBe(text);
    expect(describeScriptPath(cwd, stripped.absolutePath)).toBe('with-meta.ts');
    await discardDraft(cwd, stripped.absolutePath);
    await expect(fs.readFile(file, 'utf8')).rejects.toThrow();
  });

  it('refuses to read or discard a draft outside the workspace', async () => {
    const outside = path.join(root, 'outside.ts');
    await fs.writeFile(outside, 'return 1;', 'utf8');
    await expect(readWorkflowScriptFile(cwd, outside)).rejects.toThrow('escapes');
    await expect(discardDraft(cwd, outside)).rejects.toThrow('escapes');
  });
});
