import fs from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { parseSkill } from '../src/host/skill.js';
import { transformSkillBody } from '../src/host/skill-body.js';

describe('packaged workflow skill', () => {
  it.each(['LF', 'CRLF'])('loads the installed skill with %s line endings', async (ending) => {
    let source = (await fs.readFile(new URL('../skills/dynamic-workflows/SKILL.md', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
    if (ending === 'CRLF') source = source.replaceAll('\n', '\r\n');
    const skill = parseSkill(source);
    expect(skill.description).toContain('CreateWorkflow');
    expect(skill.whenToUse).toContain('CreateWorkflow');
    expect(skill.body.trimStart()).toMatch(/^# Writing dynamic workflows/);
    expect(skill.body).toContain('##');
  });

  it('reads the upstream when_to_use frontmatter key', () => {
    const skill = parseSkill('---\ndescription: Use CreateWorkflow.\nwhen_to_use: Only for workflow scripts.\n---\n# Body\n');
    expect(skill.whenToUse).toBe('Only for workflow scripts.');
  });

  it('reports missing frontmatter before registering the skill', () => {
    expect(() => parseSkill('# Workflow')).toThrow('missing YAML frontmatter');
  });

  it('keeps when_to_use and registers exactly one facade with local .dsh paths', async () => {
    const source = await fs.readFile(new URL('../skills/dynamic-workflows/SKILL.md', import.meta.url), 'utf8');
    const skill = parseSkill(source);
    const body = transformSkillBody(skill.body);
    expect(skill.whenToUse).toContain('CreateWorkflow');
    expect(body).not.toContain('.zcode/workflow-drafts');
    expect(body).not.toContain('.zcode/workflows');
    expect(body).toContain('.dsh/workflow-drafts');
    expect(body).toContain('.dsh/workflows');
    // 上游正文自带一份 facade；注册正文不得再追加第二份。
    expect(body.split('<!-- facade-dts:start -->')).toHaveLength(2);
    expect(body).not.toContain('## DSH host facade');
  });
});
