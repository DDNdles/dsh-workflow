export const WORKFLOW_COMMAND_NAME = 'workflow';

/** 空参数时的用法文本：不发起创作、不调用 followup，只告诉用户怎么用。 */
export const WORKFLOW_COMMAND_USAGE =
  'Usage: /workflow <what the workflow should do>. Example: /workflow review the uncommitted changes and report only confirmed defects. Open Workflows from the sidebar to inspect runs and saved definitions.';

/**
 * `/workflow` 展开后交给主代理的用户消息正文。与上游内置命令同形：required-skill 前言在
 * 最前，随后是用户的原始输入、拓扑决策、CreateWorkflow，以及「不要用 Agent 代替」。
 *
 * 空输入返回用法文本——handler 据它区分「没有请求」与「请求了工作流」，前者绝不调用
 * followup（否则模型会拿到一条空指令）。
 */
export function WORKFLOW_COMMAND_BODY(rawInput: string): string {
  const argumentsText = rawInput.trim();
  if (!argumentsText) return WORKFLOW_COMMAND_USAGE;
  return [
    'Run custom command /workflow.',
    'Command source: system/dsh-workflow.',
    'Required skills: dynamic-workflows.',
    'Before following the command body, call the Skill tool for `dynamic-workflows`.',
    '',
    'Use the `dynamic-workflows` skill to design and launch a dynamic workflow for this request:',
    '',
    argumentsText,
    '',
    'Decide the subagent topology before writing any code: how many subagents, which of them',
    'share a context, what result each one returns. Then write the script and call the',
    '`CreateWorkflow` tool. (`CreateWorkflow` is the dynamic-workflow tool. Do not use the',
    'legacy `Workflow` tool. Do not substitute the Agent tool.)',
    '',
    'Saved definitions live under .dsh/workflows in this project; drafts live under',
    '.dsh/workflow-drafts. Wait for the user confirmation and handle run notifications.',
    '',
  ].join('\n');
}
