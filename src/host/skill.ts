import { parse } from 'yaml';

/**
 * 解析打包的 SKILL.md。`when_to_use` 是上游 frontmatter 的键名（skills/dynamic-workflows/
 * SKILL.md:4）；早先的本地写法 `whenToUse` 也接受，免得两份文件分叉时静默丢掉路由说明。
 */
export function parseSkill(source: string) {
  const text = source.replaceAll('\r\n', '\n');
  const end = text.indexOf('\n---\n', 4);
  if (!text.startsWith('---\n') || end < 0) throw new Error('Workflow skill is missing YAML frontmatter');
  const metadata = parse(text.slice(4, end));
  if (typeof metadata?.description !== 'string') throw new Error('Workflow skill is missing a description');
  const whenToUse = metadata?.when_to_use ?? metadata?.whenToUse;
  return {
    description: metadata.description,
    ...(typeof whenToUse === 'string' && whenToUse.trim() ? { whenToUse } : {}),
    body: text.slice(end + 5),
  };
}
