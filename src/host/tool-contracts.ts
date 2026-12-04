// 模型面工具契约的唯一事实源：名称、参数、输出 schema、描述与输出预算。
//
// schema 是手写的 dsh 子集投影（type/oneOf/properties/required/additionalProperties/items/
// enum/const + description/title/default/examples），不是 zodToJsonSchema 的产物：dsh-tools 的
// assertSupportedJsonSchema 只接受这一套关键字，多一个 minimum 就会在注册时整条 entry 失败。

/** 教模型写工作流的技能名（SKILL.md 的 name 与工具描述都引用它）。 */
export const DYNAMIC_WORKFLOW_SKILL_NAME = 'dynamic-workflows';

/** 模型面固定为 8 个工具（工作流为临时会话态，不提供保存工具）；StopWorkflowRun/GetWorkflowRunRoster 只是 UI RPC。 */
export const WORKFLOW_TOOL_NAMES = [
  'CreateWorkflow',
  'AmendWorkflow',
  'FillWorkflowHole',
  'GetWorkflowRun',
  'ListWorkflowRuns',
  'ResumeWorkflowRun',
  'ResolveWorkflowQuestion',
  'EvalWorkflowSnippet',
] as const;

export type WorkflowToolName = (typeof WORKFLOW_TOOL_NAMES)[number];

/**
 * 官方 resultBudget 的数值（handlers/create-workflow.ts:75、get-workflow-run.ts:49、
 * eval-workflow-snippet.ts:53、list-workflow-runs.ts:30）：创作与列表 24_000 字节，
 * 详情 400_000 字节。不是 24KiB/400KiB 的近似值，parity 测试按这两个数断言。
 */
export const WORKFLOW_MODEL_BUDGET_BYTES = 24_000;
export const GET_WORKFLOW_RUN_BUDGET_BYTES = 400_000;

export const WORKFLOW_TOOL_BUDGETS: Record<WorkflowToolName, number> = {
  CreateWorkflow: WORKFLOW_MODEL_BUDGET_BYTES,
  AmendWorkflow: WORKFLOW_MODEL_BUDGET_BYTES,
  FillWorkflowHole: WORKFLOW_MODEL_BUDGET_BYTES,
  GetWorkflowRun: GET_WORKFLOW_RUN_BUDGET_BYTES,
  ListWorkflowRuns: WORKFLOW_MODEL_BUDGET_BYTES,
  ResumeWorkflowRun: WORKFLOW_MODEL_BUDGET_BYTES,
  ResolveWorkflowQuestion: WORKFLOW_MODEL_BUDGET_BYTES,
  EvalWorkflowSnippet: WORKFLOW_MODEL_BUDGET_BYTES,
};

/** 诊断形状（官方 CreateWorkflowDiagnosticSchema）：code 是稳定判别键。 */
const diagnostic = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'line', 'column', 'message'],
  properties: {
    code: { type: 'integer', description: 'TypeScript diagnostic code.' },
    line: { type: 'integer' },
    column: { type: 'integer' },
    message: { type: 'string' },
  },
};

const retuned = {
  type: 'object',
  additionalProperties: false,
  properties: {
    runId: { type: 'string' },
    maxConcurrency: { type: 'integer' },
    previous: { type: 'integer' },
    defaultConcurrency: { type: 'integer' },
  },
  required: ['runId', 'maxConcurrency', 'previous', 'defaultConcurrency'],
};

/**
 * FillWorkflowHole 的 `fill` 块（官方复用 CreateWorkflowOutput，成功与被拒都在场）：`siteId`
 * 是站点 id（`hole#...`），`name` 是留白的字面名；被拒时 `draftPath`/`line` 指向 fill 文件
 * （模型改那个文件再交 `path`），成功时指向 run 的草稿。
 */
const fillSite = {
  type: 'object',
  additionalProperties: false,
  properties: {
    siteId: { type: 'string' },
    name: { type: 'string' },
    draftPath: { type: 'string' },
    line: { type: 'integer' },
  },
  required: ['siteId', 'name'],
};

/**
 * CreateWorkflow / AmendWorkflow / FillWorkflowHole 共用的输出（官方 Fill 逐字复用 Create
 * 的 schema）。`truncated` 是本插件输出预算的标注，官方走 resultBudget 的协议层。
 *
 * 刻意**不加** `scriptPath`：draft 路径写在 `response`，模型用 `GetWorkflowRun.scriptPath`
 * 读回；官方 CreateWorkflowOutput 也没有这个字段。
 */
export const CREATE_WORKFLOW_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'diagnostics', 'response'],
  properties: {
    ok: { type: 'boolean' },
    diagnostics: { type: 'array', items: diagnostic },
    response: { type: 'string', description: 'Model-facing guidance; read this before the structured fields.' },
    causalityGraph: { description: 'Bounded display projection of the analyzed workflow graph.' },
    status: { type: 'string', const: 'backgrounded' },
    backgroundTaskId: { type: 'string', description: 'Background task id, identically the run id.' },
    retuned,
    fill: fillSite,
    truncated: { type: 'boolean', description: 'The model-facing text was truncated at the tool output budget.' },
  },
};

export const CREATE_WORKFLOW_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', description: 'Short run label in the user\'s language. Always pass it for an inline script.' },
    script: { type: 'string', description: 'The whole workflow script, inline. Exactly one of `script` and `path`.' },
    path: { type: 'string', description: 'A script file on disk, usually the file a previous result named. Exactly one of `script` and `path`.' },
    max_concurrency: { type: 'integer', description: 'Subagents working at once, above or below the default. Only when the user asks for more or less parallelism.' },
    subagent_model: { type: 'string', description: 'Model for the subagents (`providerId/modelId` or a model id). Only when the user asks.' },
  },
};

export const AMEND_WORKFLOW_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['run_id'],
  properties: {
    run_id: { type: 'string', description: 'ID of the run to amend (from a result, a notification, GetWorkflowRun or ListWorkflowRuns).' },
    script: { type: 'string', description: 'The whole revised script, inline. This OR `path`, never both; omit both to keep the predecessor\'s script.' },
    path: { type: 'string', description: 'The revised script\'s file, usually the predecessor\'s own script file edited in place. This OR `script`, never both.' },
    name: { type: 'string', description: 'Display label for the new run; defaults to the predecessor\'s.' },
    max_concurrency: {
      oneOf: [{ type: 'integer' }, { type: 'null' }],
      description: 'Omit to keep the predecessor\'s limit, null to return to the default, a number to set one (only when the user asks).',
    },
    subagent_model: {
      oneOf: [{ type: 'string' }, { type: 'null' }],
      description: 'Omit to keep the predecessor\'s choice, null for the session model, a model id to set one (only when the user asks).',
    },
  },
};

export const FILL_WORKFLOW_HOLE_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['run_id', 'hole_id'],
  properties: {
    run_id: { type: 'string', description: 'ID of the run that is waiting at the hole (from the hole notification).' },
    hole_id: { type: 'string', description: 'The hole\'s site id from the notification or from GetWorkflowRun\'s holes, e.g. `hole#21b40fca`.' },
    script: { type: 'string', description: 'The body: only the statements of the hole\'s function, inline. This OR `path`, never both.' },
    path: { type: 'string', description: 'A file holding those statements, usually the fill file named by a rejected attempt. This OR `script`, never both.' },
  },
};

const runSummaryProperties = {
  runId: { type: 'string' },
  label: { type: 'string', description: 'Display label derived from the name, the first script line, or the run id.' },
  labelSource: { type: 'string', enum: ['name', 'script'] },
  status: { type: 'string', enum: ['completed', 'errored', 'pending', 'running', 'stopped'] },
  stopReason: { type: 'string', enum: ['user', 'model', 'provider', 'interrupted', 'superseded'] },
  resumedFrom: { type: 'string' },
  supersededBy: { type: 'string' },
  ownedByThisSession: { type: 'boolean' },
  possiblyInterrupted: { type: 'boolean' },
  createdAt: { type: 'integer' },
  updatedAt: { type: 'integer' },
};

export const LIST_WORKFLOW_RUNS_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    limit: { type: 'integer', default: 20, description: 'Maximum number of runs to return (1-50, default 20). Values outside the range are clamped.' },
    statuses: {
      type: 'array',
      items: { type: 'string', enum: ['completed', 'errored', 'pending', 'running', 'stopped'] },
      description: 'Optional status filter. Omit to see every run in this project.',
    },
  },
};

export const LIST_WORKFLOW_RUNS_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['runs'],
  properties: {
    runs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['runId', 'label', 'labelSource', 'status', 'ownedByThisSession', 'createdAt', 'updatedAt', 'spentTokens'],
        properties: {
          ...runSummaryProperties,
          spentTokens: { type: 'integer' },
        },
      },
    },
    truncated: { type: 'boolean', description: 'More runs exist than this page returned.' },
  },
};

export const GET_WORKFLOW_RUN_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['run_id'],
  properties: {
    run_id: { type: 'string', description: 'The workflow run ID to inspect (as returned by CreateWorkflow or ListWorkflowRuns).' },
  },
};

const pendingQuestion = {
  type: 'object',
  additionalProperties: false,
  required: ['qid', 'actor', 'question', 'askedAt'],
  properties: {
    qid: { type: 'string' },
    actor: { type: 'string', description: 'The asking actor, in `site@ordinal` form.' },
    actorName: { type: 'string' },
    question: { type: 'string' },
    context: { type: 'string' },
    askedAt: { type: 'integer' },
  },
};

const hole = {
  type: 'object',
  additionalProperties: false,
  required: ['siteId', 'ordinal', 'name', 'type', 'state'],
  properties: {
    siteId: { type: 'string' },
    ordinal: { type: 'integer' },
    name: { type: 'string' },
    type: { type: 'string' },
    state: { type: 'string', enum: ['waiting', 'filled'] },
    since: { type: 'integer' },
    filledAt: { type: 'integer' },
    filledBy: { type: 'string' },
  },
};

const artifact = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'kind', 'version', 'itemCount'],
  properties: {
    id: { type: 'string' },
    kind: { type: 'string', enum: ['file', 'markdown', 'chart', 'table', 'metrics', 'board'] },
    title: { type: 'string' },
    version: { type: 'integer' },
    contentType: { type: 'string' },
    bytes: { type: 'integer' },
    sourcePath: { type: 'string' },
    itemCount: { type: 'integer' },
    primary: { type: 'boolean', const: true },
  },
};

const providerStop = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'reason'],
  properties: {
    kind: { type: 'string', enum: ['auth', 'not_configured', 'model_unavailable', 'invalid_request', 'quota', 'other'] },
    reason: { type: 'string' },
    providerId: { type: 'string' },
    providerLabel: { type: 'string' },
    modelId: { type: 'string' },
    providerCode: { type: 'string' },
    subagent: { type: 'string' },
    subagentName: { type: 'string' },
    phase: { type: 'string' },
    rawMessage: { type: 'string' },
    resetAt: { type: 'integer' },
  },
};

export const GET_WORKFLOW_RUN_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'runId', 'label', 'labelSource', 'status', 'ownedByThisSession', 'createdAt', 'updatedAt',
    'summary', 'generatedAt', 'usage', 'actors', 'logTail', 'subagents', 'health',
  ],
  properties: {
    ...runSummaryProperties,
    summary: { type: 'string', description: 'One deterministic sentence about the run, at most 400 characters.' },
    generatedAt: { type: 'integer' },
    usage: {
      type: 'object',
      additionalProperties: false,
      required: ['spentTokens', 'nodesObserved', 'nodesRunning', 'nodesCompleted', 'nodesFailed'],
      properties: {
        spentTokens: { type: 'integer' },
        nodesObserved: { type: 'integer' },
        nodesRunning: { type: 'integer' },
        nodesCompleted: { type: 'integer' },
        nodesFailed: { type: 'integer' },
      },
    },
    maxConcurrency: { type: 'integer' },
    subagentModel: { type: 'string' },
    modelBindings: { type: 'object', additionalProperties: true },
    scriptPath: { type: 'string' },
    actors: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['siteId', 'ordinal'],
        properties: {
          siteId: { type: 'string' },
          ordinal: { type: 'integer' },
          name: { type: 'string' },
        },
      },
    },
    logTail: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['sequence', 'message'],
        properties: {
          sequence: { type: 'integer' },
          message: { type: 'string' },
          at: { type: 'integer' },
        },
      },
    },
    phases: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'state', 'rounds', 'nodesSettled', 'nodesRunning'],
        properties: {
          name: { type: 'string' },
          state: { type: 'string', enum: ['done', 'current', 'ahead', 'unfinished'] },
          rounds: { type: 'integer' },
          nodesSettled: { type: 'integer' },
          nodesRunning: { type: 'integer' },
          enteredAt: { type: 'integer' },
          exitedAt: { type: 'integer' },
        },
      },
    },
    subagents: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['siteId', 'ordinal', 'state', 'stepsSettled', 'stepsFailed', 'tokens'],
        properties: {
          siteId: { type: 'string' },
          ordinal: { type: 'integer' },
          name: { type: 'string' },
          state: { type: 'string', enum: ['idle', 'executing', 'waiting', 'parked', 'done', 'failed', 'unfinished'] },
          phaseName: { type: 'string' },
          currentAsk: {
            type: 'object',
            additionalProperties: false,
            required: ['siteId', 'ordinal'],
            properties: {
              siteId: { type: 'string' },
              ordinal: { type: 'integer' },
              actorSeq: { type: 'integer' },
              instructionsHead: { type: 'string' },
              startedAt: { type: 'integer' },
              turn: { type: 'integer' },
              toolCalls: { type: 'integer' },
              lastTool: {
                type: 'object',
                additionalProperties: false,
                required: ['name'],
                properties: {
                  name: { type: 'string' },
                  target: { type: 'string' },
                  at: { type: 'integer' },
                },
              },
            },
          },
          wait: {
            type: 'object',
            additionalProperties: false,
            required: ['cause'],
            properties: {
              cause: { type: 'string', enum: ['slot', 'backoff'] },
              reason: { type: 'string' },
              retryAfterMs: { type: 'integer' },
              since: { type: 'integer' },
            },
          },
          parkedOn: { type: 'string' },
          stepsSettled: { type: 'integer' },
          stepsFailed: { type: 'integer' },
          tokens: { type: 'integer' },
          lastProgressAt: { type: 'integer' },
        },
      },
    },
    subagentsTruncated: { type: 'boolean', const: true },
    health: {
      type: 'object',
      additionalProperties: false,
      required: ['consecutiveFailures', 'cachedSteps', 'pendingQuestionsKnown'],
      properties: {
        lastProgressAt: { type: 'integer' },
        stalledSince: { type: 'integer' },
        concurrency: {
          type: 'object',
          additionalProperties: false,
          required: ['effective', 'cap'],
          properties: {
            effective: { type: 'integer' },
            cap: { type: 'integer' },
            reason: { type: 'string' },
            since: { type: 'integer' },
          },
        },
        consecutiveFailures: { type: 'integer' },
        cachedSteps: { type: 'integer' },
        leftoverRunning: { type: 'integer' },
        pendingQuestionsKnown: { type: 'boolean' },
      },
    },
    result: { type: 'string' },
    error: {
      type: 'object',
      additionalProperties: false,
      required: ['code', 'message'],
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        providerStop,
      },
    },
    pendingQuestions: { type: 'array', items: pendingQuestion },
    holes: { type: 'array', items: hole },
    artifacts: { type: 'array', items: artifact },
    truncated: { type: 'boolean' },
  },
};

export const RESUME_WORKFLOW_RUN_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['run_id'],
  properties: {
    run_id: { type: 'string', description: 'The workflow run ID to resume — a cancelled run or one that failed with code `Interrupted`.' },
  },
};

export const RESUME_WORKFLOW_RUN_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'runId', 'response', 'status', 'backgroundTaskId'],
  properties: {
    ok: { type: 'boolean', const: true },
    runId: { type: 'string' },
    response: { type: 'string' },
    status: { type: 'string', const: 'backgrounded' },
    backgroundTaskId: { type: 'string' },
    truncated: { type: 'boolean' },
  },
};

export const RESOLVE_WORKFLOW_QUESTION_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['question_id', 'answer'],
  properties: {
    question_id: { type: 'string', description: 'The question ID from the escalation notification, or from GetWorkflowRun\'s pending questions (looks like `dwfq-...`).' },
    answer: { type: 'string', description: 'The answer text, delivered verbatim to the subagent that asked.' },
  },
};

export const RESOLVE_WORKFLOW_QUESTION_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'qid', 'response'],
  properties: {
    ok: { type: 'boolean', const: true },
    qid: { type: 'string' },
    response: { type: 'string' },
    truncated: { type: 'boolean' },
  },
};

export const EVAL_WORKFLOW_SNIPPET_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    code: { type: 'string', description: 'The snippet, inline. This OR `path`, never both.' },
    path: { type: 'string', description: 'A file holding the snippet, read whole. This OR `code`, never both.' },
    timeoutMs: { type: 'integer', default: 60_000, description: 'Wall clock for the whole snippet, in ms. Default 60000, at most 600000.' },
  },
};

export const EVAL_WORKFLOW_SNIPPET_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'diagnostics', 'logs', 'response', 'durationMs'],
  properties: {
    ok: { type: 'boolean' },
    diagnostics: { type: 'array', items: diagnostic },
    logs: { type: 'array', items: { type: 'string' } },
    response: { type: 'string' },
    durationMs: { type: 'integer' },
    truncated: { type: 'boolean' },
  },
};

export const WORKFLOW_TOOL_PARAMETERS: Record<WorkflowToolName, Record<string, unknown>> = {
  CreateWorkflow: CREATE_WORKFLOW_PARAMETERS,
  AmendWorkflow: AMEND_WORKFLOW_PARAMETERS,
  FillWorkflowHole: FILL_WORKFLOW_HOLE_PARAMETERS,
  GetWorkflowRun: GET_WORKFLOW_RUN_PARAMETERS,
  ListWorkflowRuns: LIST_WORKFLOW_RUNS_PARAMETERS,
  ResumeWorkflowRun: RESUME_WORKFLOW_RUN_PARAMETERS,
  ResolveWorkflowQuestion: RESOLVE_WORKFLOW_QUESTION_PARAMETERS,
  EvalWorkflowSnippet: EVAL_WORKFLOW_SNIPPET_PARAMETERS,
};

export const WORKFLOW_TOOL_OUTPUT_SCHEMAS: Record<WorkflowToolName, Record<string, unknown>> = {
  CreateWorkflow: CREATE_WORKFLOW_OUTPUT_SCHEMA,
  AmendWorkflow: CREATE_WORKFLOW_OUTPUT_SCHEMA,
  FillWorkflowHole: CREATE_WORKFLOW_OUTPUT_SCHEMA,
  GetWorkflowRun: GET_WORKFLOW_RUN_OUTPUT_SCHEMA,
  ListWorkflowRuns: LIST_WORKFLOW_RUNS_OUTPUT_SCHEMA,
  ResumeWorkflowRun: RESUME_WORKFLOW_RUN_OUTPUT_SCHEMA,
  ResolveWorkflowQuestion: RESOLVE_WORKFLOW_QUESTION_OUTPUT_SCHEMA,
  EvalWorkflowSnippet: EVAL_WORKFLOW_SNIPPET_OUTPUT_SCHEMA,
};

const SKILL_LINE = `Load the dynamic-workflows skill (\`${DYNAMIC_WORKFLOW_SKILL_NAME}\`) with the Skill tool before authoring: it carries the facade declarations the script is checked against, the authoring rules and each tool's full contract. A call that submits a script is refused until that skill has been loaded in this session.`;

export const WORKFLOW_TOOL_DESCRIPTIONS: Record<WorkflowToolName, string> = {
  CreateWorkflow: [
    'Create and run a dynamic workflow: a TypeScript script that orchestrates multiple model-driven subagents with plain control flow (loops, conditionals, fan-out) and typed intermediate results. The script is typechecked, the user is asked to confirm it, and the run starts in the background; you are notified with its final result when it settles. Compilation errors come back as diagnostics.',
    '',
    'When to use:',
    '- The user explicitly asks for a workflow — "use a workflow", "with a workflow", "使用 workflow", "用工作流", or any phrasing that names workflow/工作流 as the means: this tool is mandatory.',
    '- Pass exactly one source: `script` (a one-off script written inline; it is saved to a draft file the result names — revise that file and resubmit with `path`) or `path` (a script file on disk).',
    '',
    'Do not use:',
    '- Do not start a workflow when the user did not name one: delegate with the Agent tool or do the work yourself.',
    '- Do not substitute the Agent/Task subagent tools, and do not rewrite an existing run from scratch — call AmendWorkflow instead.',
    '',
    SKILL_LINE,
  ].join('\n'),

  AmendWorkflow: [
    'Amend an existing dynamic-workflow run with a revised script or revised settings. Starts a NEW run that supersedes the old one and imports its finished work as a cache, so only what you changed is paid for again. Works on ANY run of this project: completed, errored, stopped — or still running.',
    '',
    'When to use:',
    '- The run errored, or completed but needs one more stage: fix or extend the script and amend.',
    '- The run is still running and visibly going wrong: amend it now, in one call; this tool stops the running predecessor and starts the revision.',
    '- The user wants fewer subagents at once, another subagent model, or another name: amend with only that field and neither `path` nor `script`.',
    '',
    'Do not use:',
    '- Do not use AmendWorkflow to continue a stopped run unchanged — use ResumeWorkflowRun instead.',
    '- Do not TaskStop the run first and do not wait for it to finish; this tool owns the stop-and-supersede step.',
    '',
    SKILL_LINE,
  ].join('\n'),

  FillWorkflowHole: [
    'Supplies the body of a hole that a RUNNING dynamic-workflow run has reached and is waiting at. Starts nothing: the run keeps its id, journal and subagents, and grows by the statements you write.',
    '',
    'When to use:',
    '- Takes `run_id` and `hole_id` — both from the hole notification (or from GetWorkflowRun\'s holes if that notification was lost).',
    '- Read the run\'s draft at `scriptPath` from GetWorkflowRun (the hole notification names the same file), write only the statements of the hole\'s function, and return a value of the hole\'s type.',
    '- On diagnostics the fill is saved to a fill file; edit that file in place and resubmit with `path`.',
    '',
    'Do not use:',
    '- Do not paste the whole script or a `hole(...)` call: the body is compiled where the hole stands.',
    '- Do not use FillWorkflowHole to change anything outside the hole — use AmendWorkflow.',
    '',
    SKILL_LINE,
  ].join('\n'),

  GetWorkflowRun: [
    'Read one dynamic-workflow run: status, usage, phases, subagents, health, the serialized final result or failure, pending questions, holes and artifacts.',
    '',
    'When to use:',
    '- After a completion, hole or question notification, to read the result, failure, questions or holes.',
    '- To inspect a run id you found with ListWorkflowRuns, including its bounded scriptPath (the file to edit before AmendWorkflow).',
    '',
    'Do not use:',
    '- Do not poll while a run is flying: wait for its notification; use this tool when you need the state, not as a progress loop.',
    '- Do not use it to list runs of the project — use ListWorkflowRuns.',
    '',
    SKILL_LINE,
  ].join('\n'),

  ListWorkflowRuns: [
    'List the dynamic-workflow runs of this project (the session working directory), including runs started by other sessions. Most recently updated runs come first.',
    '',
    'When to use:',
    '- To find a run id to inspect, resume or amend, or to see what is still in flight in this project.',
    '- Pass `statuses: ["running", "pending"]` to see only what is still in flight.',
    '',
    'Do not use:',
    '- Do not pass a cwd: the project scope always comes from the session.',
    '',
    SKILL_LINE,
  ].join('\n'),

  ResumeWorkflowRun: [
    'Resume a stopped or interrupted dynamic-workflow run in place. The script, arguments and caps come from the durable journal; finished nodes replay and unfinished nodes are dispatched again.',
    '',
    'When to use:',
    '- The run stopped or was interrupted but its script is unchanged and you want to continue it.',
    '',
    'Do not use:',
    '- Do not use it to change the script or settings — use AmendWorkflow.',
    '- A superseded run cannot be resumed: amend the successor instead.',
    '',
    SKILL_LINE,
  ].join('\n'),

  ResolveWorkflowQuestion: [
    'Answer an escalation from a workflow subagent. Only `question_id` and `answer` are needed: qids are globally unique and the answer is delivered verbatim.',
    '',
    'When to use:',
    '- A question notification, or GetWorkflowRun\'s pendingQuestions, names a qid and the subagent is blocked on it.',
    '',
    'Do not use:',
    '- Do not answer a qid that is no longer waiting; read GetWorkflowRun again first.',
    '- Do not use a workflow-hole fill or an amend as the answer channel — this tool answers the question.',
    '',
    SKILL_LINE,
  ].join('\n'),

  EvalWorkflowSnippet: [
    'Compile and run a small dynamic-workflow TypeScript snippet synchronously, against the same compiler, sandbox and world-read execution path a real run uses. It is the test bench for workflow authoring: no agent(), no report(), nothing persists, and the result comes back in this call.',
    '',
    'When to use:',
    '- Rehearse fixed logic before putting it in a CreateWorkflow script or a hole body: check a parser against real command output, see what a glob returns, or exercise a predicate on real repository state.',
    '',
    'Do not use:',
    '- Do not use it for the real work: there are no agents, reports, phases, holes or artifacts.',
    '- Do not pass both `code` and `path`, and do not run a command with effects you would not run directly.',
    '',
    SKILL_LINE,
  ].join('\n'),
};

/** 一个输出值是否是可加 `truncated` 标注的对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function renderToolText(toolName: WorkflowToolName, value: unknown): string {
  if (isRecord(value) && typeof value.response === 'string') {
    const sections = [value.response];
    const diagnostics = Array.isArray(value.diagnostics) ? value.diagnostics : [];
    if (diagnostics.length > 0) {
      sections.push('Diagnostics:');
      for (const diagnostic of diagnostics) {
        if (!isRecord(diagnostic)) continue;
        const code = typeof diagnostic.code === 'number' ? ` (code ${diagnostic.code})` : '';
        sections.push(`- L${String(diagnostic.line)}:C${String(diagnostic.column)} ${String(diagnostic.message)}${code}`);
      }
    }
    const logs = Array.isArray(value.logs) ? value.logs : [];
    if (toolName === 'EvalWorkflowSnippet' && logs.length > 0 && !value.response.includes('Logs:')) {
      sections.push('Logs:', ...logs.map(message => `- ${String(message)}`));
    }
    return sections.join('\n');
  }
  return JSON.stringify(value, null, 2) ?? String(value);
}

/**
 * 把输出值序列化成模型可见文本：有 `response` 时以它开头，随后附上诊断（官方工具文本的
 * 顺序）；没有 `response` 时退化为 pretty JSON。最后按该工具的字节预算截断。
 */
export function formatToolOutput(toolName: WorkflowToolName, value: unknown): string {
  return truncateToBudget(renderToolText(toolName, value), WORKFLOW_TOOL_BUDGETS[toolName]);
}

/** 按 UTF-8 字节预算截断文本，保留完整码点并追加一行截断标注。 */
export function truncateToBudget(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const suffix = '\n… (truncated)';
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'));
  let bytes = 0;
  let out = '';
  for (const character of text) {
    const size = Buffer.byteLength(character, 'utf8');
    if (bytes + size > budget) break;
    out += character;
    bytes += size;
  }
  return out + suffix;
}

/**
 * 规范值超过该工具的输出预算时打上 `truncated: true`（模型可见文本由 formatToolOutput
 * 截断；规范值留给程序化调用方）。所有输出 schema 都声明了这个可选字段。
 */
export function applyToolBudget(toolName: WorkflowToolName, value: unknown): unknown {
  if (!isRecord(value) || value.truncated === true) return value;
  let text: string;
  try {
    text = renderToolText(toolName, value);
  } catch {
    return value;
  }
  return Buffer.byteLength(text, 'utf8') > WORKFLOW_TOOL_BUDGETS[toolName] ? { ...value, truncated: true } : value;
}

/** CreateWorkflow 总是需要加载 dynamic-workflows 技能。 */
export function createWorkflowNeedsSkill(_input: unknown): boolean {
  return true;
}

/** Amend 的技能门例外：`script` 与 `path` 都不带是只改设定，沿用前驱脚本。 */
export function amendWorkflowNeedsSkill(input: unknown): boolean {
  if (!isRecord(input)) return true;
  return input.script !== undefined || input.path !== undefined;
}

// —— 编译期回归 ——
// 下面这些别名在 `npx tsc --noEmit` 时求值：模型面 schema 的字段集一旦漂移，构建直接失败。
// required 数组是运行期事实，由 tests/parity.test.ts 断言；这里钉住键集与输出形状。

type TypeEquals<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type AssertTrue<T extends true> = T;

/** FillWorkflowHole 只认 run_id/hole_id/script/path（hole_id 是站点 id）。 */
type FillParametersStayNarrow = AssertTrue<TypeEquals<
  keyof typeof FILL_WORKFLOW_HOLE_PARAMETERS.properties,
  'run_id' | 'hole_id' | 'script' | 'path'
>>;

/** EvalWorkflowSnippet 只认 code/path/timeoutMs。 */
type EvalParametersStayNarrow = AssertTrue<TypeEquals<
  keyof typeof EVAL_WORKFLOW_SNIPPET_PARAMETERS.properties,
  'code' | 'path' | 'timeoutMs'
>>;

/** Create/Amend/Fill 的输出没有官方不存在的 scriptPath（draft 路径写在 response）。 */
type CreateOutputHasNoScriptPath = AssertTrue<
  'scriptPath' extends keyof typeof CREATE_WORKFLOW_OUTPUT_SCHEMA.properties ? false : true
>;

/** 输出仍带 causalityGraph / retuned / fill。 */
type CreateOutputKeepsGraphRetunedFill = AssertTrue<TypeEquals<
  Extract<keyof typeof CREATE_WORKFLOW_OUTPUT_SCHEMA.properties, 'causalityGraph' | 'retuned' | 'fill'>,
  'causalityGraph' | 'retuned' | 'fill'
>>;

/** ZCode 对齐的只读模型目录工具：按需查询本宿主实时配置的可用模型，而不是预先注入上下文。 */
export const LIST_MODELS_TOOL_NAME = 'ListModels';

export const LIST_MODELS_TOOL_DESCRIPTION = [
  'Lists the models this host has configured, so a dynamic workflow\'s subagents can be pointed at one.',
  '',
  '- Each row\'s `id` (`providerId/modelId`) pastes verbatim into `subagent_model` on CreateWorkflow or AmendWorkflow, or into `model("...")` / `agent("name", { model: "..." })` inside a workflow script. Append `$<level>` to pick a reasoning level from that row\'s `reasoningLevels`.',
  '- This tool does NOT change the model you are running on. The session model is the user\'s choice and only the user changes it; `subagent_model` only moves the workflow\'s subagents.',
  '- The model the session is on right now is marked `[current]` — setting the subagents to that one is the same as omitting the field.',
  '- A row marked `[disabled: ...]` cannot be used (no API key, disabled by policy). Resolve that with the user rather than picking around it silently.',
  '- Any user-saved routing guide or per-model usage notes from Workflow Settings are included in the result.',
].join('\n');

export const LIST_MODELS_TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {},
};

export const LIST_MODELS_TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['models'],
  properties: {
    current: {
      type: 'string',
      description: 'Canonical `providerId/modelId` of the model this session is currently running on, when present in the catalog.',
    },
    defaultSubagentModel: {
      type: 'string',
      description: 'Configured Workflow Settings default subagent model mode (e.g. `auto` or a fixed `providerId/modelId`), when set.',
    },
    routingGuide: {
      type: 'string',
      description: 'User-saved workflow model routing guide, when configured.',
    },
    models: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'providerId', 'modelId', 'reasoningLevels'],
        properties: {
          id: { type: 'string', description: 'Canonical `providerId/modelId` to paste verbatim into `subagent_model` or `model()`.' },
          providerId: { type: 'string' },
          modelId: { type: 'string' },
          providerLabel: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          note: { type: 'string' },
          reasoningLevels: { type: 'array', items: { type: 'string' } },
          defaultReasoningLevel: { type: 'string' },
          contextWindow: { type: 'integer' },
          disabledReason: { type: 'string' },
        },
      },
    },
    truncated: { type: 'boolean' },
  },
};

function formatCompactContextWindow(contextWindow: number): string {
  if (contextWindow < 1_000) return String(contextWindow);
  if (contextWindow < 1_000_000) return `${Math.round(contextWindow / 1_000)}K`;
  const millions = contextWindow / 1_000_000;
  return Number.isInteger(millions) ? `${millions}M` : `${millions.toFixed(1)}M`;
}

function renderListModelsText(value: unknown): string {
  if (!isRecord(value) || !Array.isArray(value.models)) {
    return 'ListModels returned an invalid result.';
  }
  const current = typeof value.current === 'string' && value.current.trim() ? value.current.trim() : undefined;
  const defaultSubagentModel = typeof value.defaultSubagentModel === 'string' && value.defaultSubagentModel.trim()
    ? value.defaultSubagentModel.trim()
    : undefined;
  const routingGuide = typeof value.routingGuide === 'string' && value.routingGuide.trim()
    ? value.routingGuide.trim()
    : undefined;
  const models = value.models.filter((entry): entry is Record<string, unknown> => isRecord(entry) && typeof entry.id === 'string');

  const openTag = defaultSubagentModel
    ? `<models count="${models.length}" default="${defaultSubagentModel}">`
    : `<models count="${models.length}">`;

  const blocks: string[] = [];
  if (models.length === 0) {
    blocks.push([
      openTag,
      'No models are configured on this host. Omit `subagent_model`: the workflow\'s subagents run on the session model.',
      '</models>',
    ].join('\n'));
  } else {
    const lines = models.map((model) => {
      const id = String(model.id);
      const parts = [id];
      const providerLabel = typeof model.providerLabel === 'string' && model.providerLabel.trim()
        ? model.providerLabel.trim()
        : undefined;
      if (providerLabel !== undefined) parts.push(` — ${providerLabel}`);
      const reasoningLevels = Array.isArray(model.reasoningLevels)
        ? model.reasoningLevels.filter((level): level is string => typeof level === 'string' && level.trim().length > 0)
        : [];
      if (reasoningLevels.length > 0) {
        const defaultLevel = typeof model.defaultReasoningLevel === 'string' && model.defaultReasoningLevel.trim()
          ? ` (default ${model.defaultReasoningLevel.trim()})`
          : '';
        parts.push(`; levels: ${reasoningLevels.join(',')}${defaultLevel}`);
      }
      if (typeof model.contextWindow === 'number' && Number.isFinite(model.contextWindow) && model.contextWindow > 0) {
        parts.push(`; context: ${formatCompactContextWindow(model.contextWindow)}`);
      }
      const description = typeof model.description === 'string' && model.description.trim()
        ? model.description.trim().replace(/\s+/g, ' ').slice(0, 160)
        : undefined;
      if (description !== undefined) parts.push(`; ${description}`);
      const note = typeof model.note === 'string' && model.note.trim() ? model.note.trim() : undefined;
      if (note !== undefined) parts.push(` [note: ${note}]`);
      if (id === current) parts.push(' [current]');
      const disabledReason = typeof model.disabledReason === 'string' && model.disabledReason.trim()
        ? model.disabledReason.trim()
        : undefined;
      if (disabledReason !== undefined) parts.push(` [disabled: ${disabledReason}]`);
      return parts.join('');
    });
    blocks.push([openTag, ...lines, '</models>'].join('\n'));
  }

  if (routingGuide !== undefined) {
    blocks.push(`<routing-guide>\n${routingGuide}\n</routing-guide>`);
  }
  return blocks.join('\n');
}

export function formatListModelsOutput(value: unknown): string {
  return truncateToBudget(renderListModelsText(value), WORKFLOW_MODEL_BUDGET_BYTES);
}

export function applyListModelsBudget(value: unknown): unknown {
  if (!isRecord(value) || value.truncated === true) return value;
  const text = renderListModelsText(value);
  return Buffer.byteLength(text, 'utf8') > WORKFLOW_MODEL_BUDGET_BYTES ? { ...value, truncated: true } : value;
}

/** DSH 扩展工具：保存/更新用户自定义模型选型偏好（routing_guide）与单模型备注（model_notes）；只读查询优先用 ListModels。 */
export const WORKFLOW_MODELS_TOOL_NAME = 'WorkflowModels';

export const WORKFLOW_MODELS_TOOL_DESCRIPTION =
  'Save or update workflow model routing preferences (`routing_guide`) and per-model usage notes (`model_notes`) when the user states which models to use for which tasks (e.g. research vs frontend), or list them with an optional provider filter. For fast read-only discovery of all configured DSH models, prefer `ListModels`.';

export const WORKFLOW_MODELS_TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'update'],
      default: 'list',
      description: 'Use "list" to inspect live available DSH models and saved user routing notes. Use "update" to save or modify routing_guide and/or model_notes.',
    },
    provider: {
      type: 'string',
      description: 'Optional provider id filter when action is "list".',
    },
    routing_guide: {
      type: 'string',
      description: 'When action is "update", set the overall workflow model routing guide (e.g. "Research: magpie/deepseek-v4.1-flash; Frontend: claude-opus-5.5"). Pass empty string "" to clear.',
    },
    model_notes: {
      type: 'array',
      description: 'When action is "update", set or clear custom usage descriptions for specific models.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['model', 'note'],
        properties: {
          model: {
            type: 'string',
            description: 'Model identifier (`providerId/modelId` preferred, or model id).',
          },
          note: {
            type: 'string',
            description: 'Custom description or usage preference for this model. Pass empty string "" to remove the note.',
          },
        },
      },
    },
  },
};

export const WORKFLOW_MODELS_TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['defaultSubagentModel', 'routingGuide', 'modelNotes', 'models', 'summary'],
  properties: {
    defaultSubagentModel: { type: 'string' },
    routingGuide: { type: 'string' },
    modelNotes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['model', 'note'],
        properties: {
          model: { type: 'string' },
          note: { type: 'string' },
        },
      },
    },
    models: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['provider', 'providerName', 'id', 'canonical', 'name'],
        properties: {
          provider: { type: 'string' },
          providerName: { type: 'string' },
          id: { type: 'string' },
          canonical: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          note: { type: 'string' },
          efforts: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    summary: { type: 'string' },
  },
};

/** GetWorkflowRun 的 hole 子形状保持官方 strict 字段：不泄漏 UI-only 的 prompt/draftPath/line。 */
type GetHoleStaysStrict = AssertTrue<TypeEquals<
  keyof typeof GET_WORKFLOW_RUN_OUTPUT_SCHEMA.properties.holes.items.properties,
  'siteId' | 'ordinal' | 'name' | 'type' | 'state' | 'since' | 'filledAt' | 'filledBy'
>>;
