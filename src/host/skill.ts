import { parse } from 'yaml';

export function parseSkill(source: string) {
  const text = source.replaceAll('\r\n', '\n');
  const end = text.indexOf('\n---\n', 4);
  if (!text.startsWith('---\n') || end < 0) throw new Error('Workflow skill is missing YAML frontmatter');
  const metadata = parse(text.slice(4, end));
  if (typeof metadata?.description !== 'string') throw new Error('Workflow skill is missing a description');
  return { description: metadata.description, body: text.slice(end + 5) };
}
