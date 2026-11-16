import { FACADE_DTS } from '@zcode/dynamic-workflow';

/**
 * 上游 SKILL.md 里已经带了一份完整 facade（`<!-- facade-dts:start -->` … `<!-- facade-dts:end -->`）。
 * 有它就不再追加 FACADE_DTS：两份逐字相同的声明既浪费上下文，又会让「只出现一份」的验收
 * 变成一句谎话。
 */
export const FACADE_START_MARKER = '<!-- facade-dts:start -->';
export const FACADE_END_MARKER = '<!-- facade-dts:end -->';

/**
 * 交给模型的技能正文：把上游 `.zcode/` 路径换成 DSH 的 `.dsh/` 路径，并保证 facade 只出现
 * 一次。上游 SKILL.md 保持逐字不变，本地适配只发生在这里。
 */
export function transformSkillBody(body: string): string {
  const rewritten = body
    .replaceAll('.zcode/workflow-drafts', '.dsh/workflow-drafts')
    .replaceAll('.zcode/workflows', '.dsh/workflows');
  if (rewritten.includes(FACADE_START_MARKER)) return rewritten;
  return [
    rewritten.trimEnd(),
    '',
    '## DSH host facade',
    '',
    '```typescript',
    FACADE_DTS,
    '```',
    '',
    'This workflow runs inside DeepSeek Harness. Drafts live under .dsh/workflow-drafts and saved',
    'definitions under .dsh/workflows. Call skill({name:"dynamic-workflows"}) before writing scripts.',
    'The main agent must remain available for workflow notifications, questions and holes.',
    '',
  ].join('\n');
}
