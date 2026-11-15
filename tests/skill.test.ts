import fs from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { parseSkill } from '../src/host/skill.js';

describe('packaged workflow skill', () => {
  it.each(['LF', 'CRLF'])('loads the installed skill with %s line endings', async (ending) => {
    let source = (await fs.readFile(new URL('../skills/dynamic-workflows/SKILL.md', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
    if (ending === 'CRLF') source = source.replaceAll('\n', '\r\n');
    const skill = parseSkill(source);
    expect(skill.description).toContain('CreateWorkflow');
    expect(skill.body.trimStart()).toMatch(/^# Writing dynamic workflows/);
    expect(skill.body).toContain('##');
  });

  it('reports missing frontmatter before registering the skill', () => {
    expect(() => parseSkill('# Workflow')).toThrow('missing YAML frontmatter');
  });
});
