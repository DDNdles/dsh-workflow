import { FACADE_DTS } from '@zcode/dynamic-workflow';

/**
 * 上游 SKILL.md 里已经带了一份完整 facade（`<!-- facade-dts:start -->` … `<!-- facade-dts:end -->`）。
 * 有它就不再追加 FACADE_DTS：两份逐字相同的声明既浪费上下文，又会让「只出现一份」的验收
 * 变成一句谎话。
 */
export const FACADE_START_MARKER = '<!-- facade-dts:start -->';
export const FACADE_END_MARKER = '<!-- facade-dts:end -->';

/**
 * 交给模型的技能正文：把上游 `.zcode/` 路径与 ZCode 专属工具/环境变量名适配为 DSH 等价物，
 * 并保证 facade 只出现一次。上游 SKILL.md 保持逐字不变，本地适配只发生在这里。
 */
export function transformSkillBody(body: string): string {
  const rewritten = body
    .replaceAll('.zcode/workflow-drafts', '.dsh/workflow-drafts')
    .replaceAll('.zcode/workflows', '.dsh/workflow-drafts')
    .replaceAll('${ZCODE_SKILL_DIR}/', 'skills/dynamic-workflows/')
    .replaceAll('`TaskOutput`', '`job_output`')
    .replaceAll('`TaskStop`', '`job_kill`')
    .replaceAll('`AskUserQuestion`', '`ask_user_question`')
    .replaceAll('`Agent`', '`subagent`');
  const note = [
    '',
    '',
    '> DSH host note: Workflows are ephemeral per session. Saved workflow tools (`SaveWorkflow`, `ListSavedWorkflows`, and `CreateWorkflow.saved`) are disabled; pass `script` or `path` to `CreateWorkflow` directly.',
    '> Subagent model selection note: Available DSH models are NOT pre-injected into context. Call `ListModels` on demand to inspect the live configured DSH models, reasoning levels, current session model, and any saved user routing preferences/notes. When Workflow Settings enables `defaultSubagentModel: auto` (announced in the system prompt or `/workflow` message), that user setting explicitly overrides the §2 restriction against choosing models or crossing providers without asking first. Call `WorkflowModels` to save or update routing preferences and per-model notes whenever the user states which models to use for which tasks.',
    '',
  ].join('\n');
  if (rewritten.includes(FACADE_START_MARKER)) return `${rewritten.trimEnd()}${note}`;
  return [
    rewritten.trimEnd(),
    '',
    '## DSH host facade',
    '',
    '```typescript',
    FACADE_DTS,
    '```',
    '',
    'This workflow runs inside DeepSeek Harness. Drafts live under .dsh/workflow-drafts.',
    'Workflows are ephemeral: pass `script` or `path` to `CreateWorkflow`. Call skill({name:"dynamic-workflows"}) before writing scripts.',
    'The main agent must remain available for workflow notifications, questions and holes.',
    '',
  ].join('\n');
}
