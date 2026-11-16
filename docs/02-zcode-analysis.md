# ZCode workflow 的组织与前端实现

实现基线为最新开源版 `3.18.2`，提交 `fec975905a2abd4c07e35c40d51fa097a2258ec9`（`.research/ZCode/package.json:2-3`）。本机安装的 `v3.17.2` 仅作版本差异参考。证据编号见 [来源索引](00-sources.md)。

## 1. `/workflow` 并不是普通市场插件

官方 marketplace 的普通插件结构是：

```text
plugin/
  .zcode-plugin/plugin.json
  commands/*.md
  skills/<name>/SKILL.md
  agents/*.md
  hooks/hooks.json
  .mcp.json
```

manifest 与 `marketplace.json` 负责发现和分发。UI 插件通过 MCP Apps 协议和 `@modelcontextprotocol/ext-apps` 集成嵌入页面。

**Dynamic Workflow 不通过这条市场 UI 插件链路实现。** `/workflow` 曾是 zcode-guide 插件的 `commands/workflow.md`；后来迁入 `bootstrap/src/builtin-workflow-command.ts`，避免停用插件后命令消失而工作流工具仍存在。当前是保留的内置 prompt command。[Z02]

它展开用户输入并要求加载 `dynamic-workflows`，让主模型确定拓扑、编写脚本并调用 `CreateWorkflow`。legacy `Workflow` / `.workflow.js` / `/expert` 是另一套旧能力，不能混为移植目标。

## 2. Skill、API 和工具如何配合

`bundled-skills/skills/dynamic-workflows/SKILL.md` 提供设计判断：何时使用、actor 如何划分和复用、独立验证、结果类型、report/产物、hole 和后台处理。[Z03]

脚本 API 的真实声明来自 `dynamic-workflow/src/facade/dts.ts`，被编译器和 skill 内容生成路径共同使用。创作工具检查会话是否已加载 skill，避免模型在未读契约时直接提交脚本。复制 skill 文本而没有这套 API 和 tools，不会产生工作流能力。

### 2.1 模型面就是 10 个工具

官方 core 的 `tool/handlers/index.ts:130-160` 注册的 workflow 工具是 10 个，没有 `StopWorkflowRun`，也没有 `GetWorkflowRunRoster`：

| 工具 | 用途 |
| --- | --- |
| `CreateWorkflow` | 编译并启动一次 workflow |
| `AmendWorkflow` | 修订已有 run（脚本或设置） |
| `FillWorkflowHole` | 补全运行中 run 的留白 |
| `GetWorkflowRun` | 读取单个 run 的投影 |
| `ListWorkflowRuns` | 按项目 cwd 列出 run（含其他会话） |
| `ResumeWorkflowRun` | 恢复 stopped 且非 superseded 的 run |
| `ResolveWorkflowQuestion` | 回答 actor 的升级问题 |
| `ListSavedWorkflows` | 列出可运行的定义 |
| `SaveWorkflow` | 把脚本保存成 `.dwf.ts` 定义 |
| `EvalWorkflowSnippet` | 瞬态编译并运行片段 |

`StopWorkflowRun` 与 `GetWorkflowRunRoster` 只保留为 **UI RPC**：停止能力用于详情页/`stop` 端点，roster 数据并入 `GetWorkflowRun` 的 `subagents` / `phases` / `health`。模型面多出这两个工具会让模型用 `StopWorkflowRun` 绕过 Amend 的 stop-and-supersede 语义，或把 roster 当成独立工具。[Z19]

### 2.2 各工具契约

#### CreateWorkflow

`contracts/src/tools/create-workflow.ts:102-201` 的模型入参：

```text
name?: string
script?: string            # 内联脚本
saved?: { name, args?, scope? }   # 已保存定义
path?: string              # 脚本文件
args?: Record<string, unknown>
max_concurrency?: number
subagent_model?: string
```

`script` / `saved` / `path` 三源**恰好一个**；运行时 `saved` 会被 `resolveInput` 换成解析后的事实块。

输出（`:566-615`）：

```text
diagnostics: {code,line,column,message}[]
ok: boolean
response: string
causalityGraph?: object
status?: "backgrounded"
backgroundTaskId?: string
retuned?: { runId, maxConcurrency, previous, defaultConcurrency }
fill?: { siteId, name, draftPath?, line? }
```

编译失败不启动 run，但内联脚本在此之前已经写入草稿，结果要能点名那个草稿文件。成功时 `backgroundTaskId ≡ runId`，`response` 引导模型“不要轮询、等通知”。

#### AmendWorkflow

`contracts/src/tools/amend-workflow.ts:25-96`：

```text
run_id: string
script?: string      # 与 path 至多一个；都省略=沿用前驱脚本
path?: string
name?: string
max_concurrency?: number | null
subagent_model?: string | null
```

两个设置是三态：省略 = 沿用前驱，`null` = 回到默认（默认并发 / 会话模型），值 = 设定。`path` 读入后与 `run.scriptHash` 相同返回 `script_unchanged`。只改并发且 run 仍在飞时，就地 retune，不弹审批，输出 `retuned` 块（`amend-workflow-retune.ts:29-41,128-133`）。

owner 规则与 Fill 共用：本会话拥有、前驱 `stop_reason !== "user"`、且不引入新 provider 时免确认（`amend-workflow.ts:141-152`、`amend-workflow-retune.ts:159`）。

#### FillWorkflowHole

`contracts/src/tools/fill-workflow-hole.ts:28-61`：

```text
run_id: string
hole_id: string        # 留白站点 id，如 hole#21b40fca
script?: string        # 函数体（只有语句），与 path 恰好一个
path?: string          # 通常是上一次被拒的 fill 文件
```

按 `hole_id`（siteId）定位，不按名字；已填或 run 未停驻返回 `hole_not_waiting`，同一 body 再次提交返回 `fill_unchanged`。输出**就是** `CreateWorkflowOutput`，另带 `fill:{siteId,name,draftPath?,line?}`；补全不启动 run，所以 `status:"backgrounded"` / `backgroundTaskId` 缺席（`:106-124`）。诊断行号映射到 fill 文件，而不是拼接后的整份脚本。

#### EvalWorkflowSnippet

`contracts/src/tools/eval-workflow-snippet.ts:14-75`：

```text
code?: string
path?: string          # 整文件读取；code|path 恰好一个
timeoutMs?: number     # 1000..600000，默认 60000
```

输出：

```text
ok: boolean
diagnostics: {code,line,column,message}[]
logs: string[]         # 最多 100 条，每条最多 2048 字符
response: string
durationMs: number
```

顶层返回值序列化超过 256KiB（`256 * 1024`）判失败；编译诊断非空时直接返回，不触发审批；只有编译干净且脚本含 `world.run` 时才问一次（`core/src/tool/handlers/eval-workflow-snippet.ts:250-259,304-317`）。

#### SaveWorkflow

`contracts/src/tools/save-workflow.ts:22-121`：

```text
name: string
description: string
whenToUse?: string
args?: Record<string, {type:"string"|"number"|"boolean"|"json", description?, required?, default?}>
script?: string        # 与 script_path 恰好一个
script_path?: string   # 通常是草稿；文件带元数据块时块被剥掉
scope: "project" | "global"   # 必填，没有默认值
run_id?: string        # 仅溯源，不是正文来源
```

内联 `script` 自带 `/* zcode-workflow` 元数据块时返回专门错误（`SAVE_WORKFLOW_SENTINEL_IN_SCRIPT_ERROR`）。落点/覆盖/遮蔽事实在确认前算好；输出 `{diagnostics,ok,response,name,scope,path,overwritten?}`。保存路径只做类型检查，不解析模型绑定。

#### GetWorkflowRun

`contracts/src/tools/get-workflow-run.ts:185-275` 的输出是投影，不是 journal 原始行：

```text
runId, label, labelSource, status, stopReason?, resumedFrom?, supersededBy?,
ownedByThisSession, possiblyInterrupted?, createdAt, updatedAt, spentTokens,
summary (≤400), generatedAt,
usage {spentTokens, nodesObserved, nodesRunning, nodesCompleted, nodesFailed},
maxConcurrency?, subagentModel?, modelBindings?, scriptPath?,
actors [{siteId, ordinal, name?}],
logTail [{sequence, message, at?}],
phases [{name, state:"done"|"current"|"ahead"|"unfinished", rounds,
         nodesSettled, nodesRunning, enteredAt?, exitedAt?}],
subagents [{siteId, ordinal, name?, state:"idle"|"executing"|"waiting"|"parked"|"done"|"failed"|"unfinished",
            phaseName?, currentAsk{siteId,ordinal,actorSeq?,instructionsHead?,startedAt?,turn?,toolCalls?,
                                  lastTool{name,target?,at?}}?,
            wait{cause:"slot"|"backoff",reason?,retryAfterMs?,since?}?, parkedOn?,
            stepsSettled, stepsFailed, tokens, lastProgressAt?}],
subagentsTruncated?,
health {lastProgressAt?, stalledSince?,
        concurrency{effective,cap,reason?,since?}?,
        consecutiveFailures, cachedSteps, leftoverRunning?, pendingQuestionsKnown},
result?: string,
error? {code, message, providerStop?{kind,reason,providerId?,providerLabel?,modelId?,
                                   providerCode?,subagent?,subagentName?,phase?,rawMessage?,resetAt?}},
pendingQuestions? [{qid, actor, actorName?, question, context?, askedAt}],
holes? [{siteId, ordinal, name, type, state:"waiting"|"filled", since?, filledAt?, filledBy?}],
artifacts? [{id, kind, title?, version, contentType?, bytes?, sourcePath?, itemCount, primary?}]
```

`pendingQuestions` / `holes` / `artifacts` 零条时整字段缺席；`subagents` 恒在场。`result` 是序列化后的字符串，不是原值。`phases`、`subagents`、`health` 定义在 `get-workflow-run-roster.ts:39-146`。

#### ListWorkflowRuns

`contracts/src/tools/list-workflow-runs.ts:33-97`：

- 无 `cwd` 入参：恒查当前会话的工作目录，**按项目 cwd 列出该项目的所有 run，包含其他会话**。
- `limit` 在 preprocess 里钳到 1..50，默认 20；不是 schema 拒绝。
- `statuses?` 是生命周期过滤。
- 每行字段：`runId,label,labelSource,status,stopReason?,resumedFrom?,supersededBy?,ownedByThisSession,possiblyInterrupted?,createdAt,updatedAt,spentTokens`；截断时带 `truncated:true`。
- **工具投影与 UI 投影分开**：UI RPC 的列表行额外带 `scriptHash`、`progress`、`actorsSummary`（≤6）、`pendingQuestionCount`、`holeCount`、`lastEvent`，并带 `cursor` 与 `approvals` 供工作流中心渲染审批卡；工具投影剥掉全部 UI-only 字段。没有 `approvals`/`cursor`，客户端的审批卡和 wait 轮询就没有数据源。

#### ResumeWorkflowRun

`contracts/src/tools/resume-workflow-run.ts:48-56`：

```text
input: { run_id: string }
output: { ok: true, runId, response, status: "backgrounded", backgroundTaskId }
```

只恢复 `status === "stopped"` 且 `stop_reason !== "superseded"` 的 run；`errored` / `completed` 不可恢复。本地服务在启动前还做结构化拒绝：`superseded`、`script_missing`、`script_mismatch`、`compile_failed`、`already_running`、`not_resumable`。**不弹审批**（`resume-workflow-run.ts:185-212` 的 `needsApproval:false`），因为脚本由 `scriptHash` 钉死、已完结节点纯 replay。

#### ResolveWorkflowQuestion

`contracts/src/tools/resolve-workflow-question.ts:15-45`：

```text
input: { question_id: string, answer: string }
output: { ok: true, qid: string, response: string }
```

`qid` 全局唯一（跨 run），模型只按 qid 回答；跨会话的问题按 run 的项目 cwd 校验后可答。

#### ListSavedWorkflows

`contracts/src/tools/list-saved-workflows.ts:25-31`：

```text
output: {
  workflows: [{name, description, whenToUse?, args?, scope, path}],
  invalid?: [{path, reason}]
}
```

没有 `cwd` 入参，恒扫当前项目与全局定义；坏文件进 `invalid`，不因为一个坏文件让整个列表失败；不返回脚本正文。

### 2.3 官方审批策略

`core/src/tool/handlers/` 的 `alwaysAsk` / `askOptions`：[Z20]

| 工具 | alwaysAsk | allowAlways | 免确认条件 |
| --- | --- | --- | --- |
| CreateWorkflow | true | `"session"` | 无；会话内首个批准后可让后续 Create/Amend/Fill 免窗 |
| AmendWorkflow | true | `"session"` | 本会话拥有、前驱非 user-stop、不引入新 provider |
| FillWorkflowHole | true | `"session"` | 同 Amend 的 owner 规则 |
| SaveWorkflow | true | `false` | 无，永不免确认 |
| EvalWorkflowSnippet | false（普通权限流程） | — | 编译干净且无 `world.run`；有 `world.run` 时 ask 一次 |
| ResumeWorkflowRun | false | — | 恒不弹 |
| ResolveWorkflowQuestion | false | — | 恒不弹 |

确认窗可调 `subagent_model` 与 `max_concurrency`（`contracts/src/tools/workflow-settings.ts:25-80`）：`WorkflowAdjustableSettingsSchema` 回填 `{subagent_model:boolean, concurrency_ceiling?}`，`WorkflowSettingsAdjustmentSchema` 是用户 Allow 时带回的 `{subagent_model?:string|null, max_concurrency?:number|null}`，在 resolve 前应用。

## 3. 脚本不是 JSON DAG

```typescript
interface Review { pass: boolean; reason: string }
const writer = agent("writer", { system: "Implement the requested change." });
const reviewer = agent("reviewer", { system: "Review correctness independently." });
phase("Implement");
await writer.ask("Implement the change.");
phase("Review");
const review = await reviewer.ask<Review>("Check the implementation.");
return review;
```

这是编排脚本示意，不是本仓已实现的 API。

同一个 actor 引用保留会话，多次 `.ask()` 按 FIFO 串行；每次 `agent()` 创建新的空上下文。普通 `Promise.all`、循环和条件语句表达并行、重试和分支，编译器负责分析，不要求用户手写节点和边。[Z01,Z04]

完整 facade 还包括 `model()`、`files.*`、`git.*`、`world.run`、`report`、`artifact.*`、`phase`、`log`、`channel`、`future`、`hole`、`args`、`run`。

## 4. 编译、静态分析与类型化结果

编译环境是 strict TypeScript、ES2022 library，不暴露 Node/DOM 类型。顶层脚本被包装在 async function 内，可 `await` 和 `return`，不可依赖 import/export 或直接使用 `fs`、`process`。[Z05]

分析器为 facade 调用分配 site ID，执行时再以 site 与 ordinal 标识 instance。从 `ask<T>` 合成 JSON Schema，运行时以 schema 校验子代理结果。分析产生 site、causality、control-flow、handoff 图，覆盖循环、分支、并行阶段和数据交接。[Z06]

图形在运行前就已生成；运行时叠加状态，不靠观察执行过程猜拓扑。hole 补全时扩充有效脚本并更新 display，旧 site 身份必须稳定。

lowering 将调用点转换为携带 site ID 的 host API 调用，再擦除 TypeScript 类型，交给 runtime。`agent()` 名字与引用的语义关系到修订缓存，不能替换成任意任务板的字符串 ID。

## 5. 执行引擎的三个边界

```text
脚本 TypeScript
  -> compile + analyze + lower
  -> 子进程 VM
  -> NDJSON / WorkflowHostApi
  -> 纯 WorkflowEngine
  -> WorkflowDriver / WorkflowReportSink
  -> 宿主 actor 会话、文件、命令、产物

                 JournalStorePort
                 RunEvent -> 投影 -> 前端 / 通知
```

引擎不依赖 ZCode UI 或模型客户端。`@zcode/dynamic-workflow` 的 runtime dependency 只有 TypeScript；`@zcode/dynamic-workflow-runtime` 仅依赖该核心和 Node 内建库。两者是可移植性最强的部分。[Z07,Z08]

但“核心独立”不等于整个功能可以安装这两个包就完成。生产 `WorkflowDriver`、run service、SQLite journal、saved workflow、模型绑定、权限、通知与前端仍由其他 packages 提供。

### 5.1 持久 actor 与 typed submit

生产 driver 每个 actor 建一个持久 child runtime，每个 ask 执行一个 turn。typed 结果通过当前 instance 绑定的 `submit_result` 端口提交，校验不通过可以在同一 turn 修正；结束未提交时可 nudge。实现限制为 3 次 repair、1 次 nudge。[Z07,Z09,Z10]

成功提交后结束当前 turn，下一 ask 在同一 actor 会话中继续。这正是 dsh activation 级 `outputSchema` 无法原样替代的地方。

ask 的用量统计分三件事（`bootstrap/src/app/workflow-driver-tool-activity.ts:126-140`、`dynamic-workflow/src/engine/ask-observation-types.ts:12-24`）：

- `toolCalls` 统计**全部**工具调用起点，不是只数 WebSearch；
- `turns` 是本次 ask 的模型 turn 数，不是恒为 1；
- `worldToolCalls` 按 `isWorldTouchingToolCall(capability)` 判定（读文件、跑命令、访问网络），至少覆盖 read/write/edit/patch/bash/web_search 等“看或动了外部世界”的调用；`submit_result` / `escalate` / `skill` 等协议工具不计。写文件的 ask 不能被报成纯 ask，否则导入缓存与用量统计都会错。

nudge 只清 staged / lastText / terminal，不重置 `toolCalls` / `worldToolCalls` / 搜索预算 / tokens；只有下一次 `startAsk` 才重置这些计数。

### 5.2 Journal、恢复、修改

journal 保存 run、actor、node、event。每个 instance 的输入与结果被持久化；恢复通过重跑相同脚本，以 journal 回答已经完成的操作。脚本身份或输入哈希不一致不能静默复用结果。

`AmendWorkflow` 创建后继运行实例，复用可匹配的前驱结果并重建适当转录；不是直接在旧实例上覆盖源码。仅调整活跃 run 的并发有原地 retune 路径。`hole<T>()` 则是在同一 run 内补全尚未执行的脚本段。[Z15]

这保证的是按 journal 重放的行为，不应承诺所有外部文件修改、命令或 API 副作用都具备端到端 exactly-once。崩溃发生在副作用完成和 journal 提交之间时仍需明确恢复策略。

### 5.3 并发与模型错误

一个 run 控制 ask 并发；同进程 provider/model key 的每次模型请求还经过共享治理器，按限流和拥塞反馈调整容量。主代理与多个 workflow 共用 provider 配额。[Z16]

默认并发由 CPU 推导，公式只实现一次（`workflow-default-concurrency.ts:16-35`）：

```text
D = max(4, min(16, availableParallelism() - 2))
```

`normalizeRunConcurrency(requested, D)` 在请求缺席/非有限时回到 `D`，否则向下取整并至少为 1；**没有上限**——用户要 40 就给 40，provider 的承受力是治理器的事。测试固定 `availableParallelism` 为 8 / 4 / 32 时分别得到 6 / 4 / 16。

因此只移植 `maxConcurrency` 数字不等于移植并发行为。dsh 还额外存在 activation 容量拒绝，两层需适配并给出明确状态，不能把 provider 限流当成工作流逻辑失败。

### 5.4 问题、通知、产物

子代理可 `escalate` 阻塞当前 ask，由主代理 `ResolveWorkflowQuestion` 解答。每个 ask 最多 3 次 escalate，第 4 次返回的是上游的引导文案（含 “at most 3 escalations per ask”），不是静默挂起；ask 结束或取消时撤回该 actor 的 waiting 问题。主代理通过持久 run 事实生成的通知得知完成、停止、报告和问题；不是由子代理自由聊天模拟结果。[Z17]

`report()` 持续保存中间结果，run 非正常结束也可保留已报告内容。产物分为文件/Markdown 内容和 chart/table/metrics/board 数据展示，含版本、主产物、预览和打开操作。

## 6. 前端实现

### 6.1 实际渲染链路

```text
analysis graphs
  -> boundCausalityGraph
  -> 有界 display payload
  -> buildWorkflowTimeline(display, run)
  -> 草稿行 / 确认窗 / live digest / run side pane
```

GUI 不直接消费完整分析器图，而消费工具契约规定的有限载荷；再通过一个纯函数构建 station、pill、rail、arc 等界面模型。[Z11,Z12]

主要图形是 **DOM + SVG 弧线**。虽然 UI package 依赖 `@xyflow/react`，这条 Dynamic Workflow 时间线不依赖 React Flow 画布，不能按“节点编辑器”来重做。[Z13]

### 6.2 时间线几何与交互

`timeline-geometry.ts` 定义 station width 168、gap 24、rail row 24、pill height 32、pill gap 6、arc lane 14。阶段按声明序排列；并行分支画多轨，循环画回弧，溢出横向滚动和边沿折叠，当前站自动进入视口。

草稿状态逐站显示，执行时更新状态灯、头像和轨道；大量成员用折叠 roster 表示。状态不只靠颜色表达，兼顾键盘和 reduced motion。[Z12,Z13]

### 6.3 必须覆盖的界面

| 界面 | 关键内容 |
| --- | --- |
| `/workflow` 与输入菜单 | 进入创作流程、加载 skill、参数输入 |
| 工具草稿行 | 写脚本的进度、阶段预览、诊断 |
| 启动确认 | 名称、静态时间线、折叠源码、模型和并发、允许/拒绝/反馈 |
| 聊天中的 live digest | 实时站点与成员状态、问题、产物摘要 |
| run 侧栏 | 纵向 phase spine、停止/恢复/设置、错误、报告、转录入口 |
| actor 子会话 | 完整任务转录、当前 ask、结束 epilogue |
| 脚本步骤视图 | files/git/world.run 的执行记录 |
| 产物视图 | 文件、Markdown、图表、表格、指标、看板 |
| 工作流中心 | 项目/全局定义、参数、直接运行、修订与删除 |
| 完成卡 | 实际统计、产物、最终结果，正常和异常状态区分 |

### 6.4 为什么不能直接复制整个 @zcode/ui

ZCode UI 使用 React 19、项目级别 alias、Zustand/v4 conversation layer、国际化、RPC、Radix、Tailwind 等；dsh 客户端模块来自 Host module table，官方 UI package 当前使用 React 18。[Z18,D12,D15]

可优先移植纯时间线模型、几何、graph bounding 与独立交互逻辑；JSX 视图需解耦 ZCode store/Intl/RPC，接到 dsh slots、locale 和主题。不能把 React 19 随插件再打包注入 dsh，也不能加载整个 ZCode app shell。

界面目标应区分两件事：工作流内部信息结构与交互对齐 ZCode；外部菜单、侧栏、控件和颜色跟随 dsh。若要求连 ZCode 整个应用壳也像素一致，则超出普通 dsh 插件的边界。

## 7. 宿主路径映射（`.zcode` → `.dsh`）

ZCode 官方常量（`contracts/src/tools/saved-workflow.ts:16-40`）：

| 用途 | 官方路径/命名 |
| --- | --- |
| 草稿目录 | `<cwd>/.zcode/workflow-drafts/`，目录内 `.gitignore` 写 `*` |
| 草稿文件 | `<slug>.dwf.ts`，同名用 `-2`/`-3` 顺延（`core/src/tool/handlers/workflow-drafts.ts:74-100`） |
| 留白补全文件 | `<runSlug>.<holeSlug>.dwf.ts`（`fill-workflow-hole.ts:105-125`） |
| 项目保存 | `<cwd>/.zcode/workflows/<name>.dwf.ts` |
| 全局保存 | `~/.zcode/workflows/<name>.dwf.ts` |
| 定义扩展名 | `.dwf.ts` |
| 元数据块 | `/* zcode-workflow ... */` 块注释 |

本插件不写 `.zcode/`，映射为：

| 用途 | 本地路径/命名 |
| --- | --- |
| 草稿目录 | `<cwd>/.dsh/workflow-drafts/`，目录内 `.gitignore` 写 `*` |
| 内联脚本草稿 | `<slug>-<hash8>.ts` |
| saved 来源工作副本 | `saved-<name>-<hash8>.ts` |
| 留白补全文件 | `fill-<runId>-<holeId 去符号>.ts` |
| 项目保存 | `<cwd>/.dsh/workflows/<name>.dwf.ts` |
| 全局保存 | `~/.dsh/workflows/<name>.dwf.ts` |

草稿命名是**宿主差异**：官方用 `<slug>.dwf.ts` + 顺延序号，本地用 `<slug>-<hash8>.ts` 直接避免并发覆盖；两者的语义相同——草稿是模型两次提交之间的把手，诊断给文件行号，下一次按 `path` 只改一行。fill 文件同样从官方 `<run>.<hole>.dwf.ts` 改为 `fill-<runId>-<holeId>.ts`，便于在通知与诊断里直接识别。保存文件的元数据语义不变，仍以 `/* zcode-workflow` 块开头。

## 8. 默认并发与产物上限

默认并发公式见 5.3。产物的数字即契约（`dynamic-workflow/src/facade/artifact-caps.ts:21-37`）：

```text
maxArtifactsPerRun = 32
maxVersionsPerArtifact = 16
maxFileBytes = 20 * 1024 * 1024      # 20MiB
maxMarkdownBytes = 256 * 1024
maxTitleLength = 120
maxDescriptionLength = 500
maxSpecSerializedBytes = 8 * 1024
maxIdLength = 64
```

注意 `artifact.file` 的上限是 **20MiB**，不是 64MiB；`world.file` 的读取上限与 artifact 发布上限是两件事，不能共用同一个数。

MIME 表采用官方 17 项（`bootstrap/src/app/workflow-artifact-publish.ts:480-500`）：

```text
csv docx gif htm html jpeg jpg json markdown md pdf png pptx svg txt webp xlsx
```

对应 `text/csv`、Word/PPT/XLSX 的 OpenXML MIME、`image/*`、`text/html`、`application/json`、`text/markdown`、`application/pdf`、`text/plain` 等。**不加** `zip` / `mp4`；`opts.contentType` 优先于扩展名推断，兜底是“我不认识它，给下载卡”，不是 `text/plain`。

chart/table/metrics/board 的预置 `spec` 在 journal 里是 canonical JSON **字符串**（`vendor/zcode/dynamic-workflow/src/engine/engine-artifacts.ts:298`），客户端要么 `JSON.parse`，要么由 Host 投影成对象后再下发；不能直接把字符串当对象读。file/markdown 走 `service.artifact` 的字节，report 条目经 `reports(runId,artifactId)` 返回，不读 `uri`。

## 9. 版本差异与移植范围

3.18.2 与本机 v3.17.2 的工作流相关差异包括 actor WebSearch 预算、模型绑定细节、部分时间线头像/动画修改和 runtime VM 跨 realm 隔离修复。实现采用 3.18.2 的行为和隔离修复，不把本机较旧版本当作功能边界。

用户已确认以 v3.18.2 冻结功能和交互基线；版本锁避免把后续上游主分支变化误当成当前目标。

## 10. 上游测试基线

上游独立核心不是全绿：重定向 `TEMP` 后完整套件为 **2146 passed / 2 failed**，`convergence` 的两项 10s 时间断言在本机分别耗时 20668ms / 29488ms 而失败。`child-source-bundled` 的 6 项失败是本机 `%TEMP%` 写权限问题，重定向到 `<repo>/.tmp-upstream` 后 6/6 通过。复现命令见 [版本与证据](00-sources.md) 第 6 节。

尚未在连接的 dsh Host 中运行真实 Agent/模型，也未对桌面窗口执行视觉验收；上游测试（即使全绿）也不代表 dsh 集成完成。

## 11. 移植到 dsh 时必须保留的官方语义与必须降级的部分

官方契约是目标，不是可以按宿主方便改写的建议；下列对照把“官方行为”与“本机 dsh 可提供的面”分开，避免把降级实现说成逐字复刻。

| 主题 | 官方 ZCode | 本机 dsh / 本插件约束 |
| --- | --- | --- |
| 模型面工具 | 恰好 10 个；`StopWorkflowRun`/`GetWorkflowRunRoster` 不在模型面 [Z19] | 同样只注册 10 个；stop/roster 只作为 UI RPC 或 `GetWorkflowRun` 的 `subagents`/`phases`/`health` 字段 |
| Create 输出 | `ok/diagnostics/response` 必返，成功加 `status:"backgrounded"`、`backgroundTaskId`、`causalityGraph`；`fill?` 属于 Fill 复用的同一 schema（`:566-615`） | Create 不返回 `fill`；`fill` 只由 `FillWorkflowHole` 返回；草稿路径写在 `response`，模型用 `GetWorkflowRun.scriptPath` 读回 |
| 审批 | Create/Amend/Fill 可 `allowAlways:"session"`；Save 永不允许；Resume 不问；Eval 仅 `world.run` 问一次 [Z20] | `ctx.approval` 是 turn-enclosed 且只有 `allowed-once`；工具来源走 `ctx.approval.request`，UI RPC 走插件 approvals Map；会话级允许键 `${owner}:${operation}` 是插件本地扩展，`presentApprovalRequest` 只回四种官方 outcome；真实 `@deepseek-ai/dsh-user-approval` 的 headless/acp 端到端未验收 |
| 侧栏 run 身份 | ZCode 用绑定的 run 选择打开 `WorkflowRunSidePane` | dsh `sidebar.right.pane.tab` 的 navigation params 不是持久 layout state，slot 不注入 sessionId；本地用模块级映射/Store 记住 `(sessionId,runId)` 并在 params 缺失时回退 |
| 草稿与 fill 文件 | 草稿 `<slug>.dwf.ts` + `-2` 顺延；fill 文件 `<run-slug>.<hole-slug>.dwf.ts`；补全后 run 草稿原地重写为有效脚本（`launch.md`「The draft after a fill」） | 草稿 `<slug>-<hash8>.ts`；fill 文件 `fill-<runId>-<holeId 去符号>.ts`；补全后同样原地重写 run 草稿并保留元数据块/行偏移，`scriptPath` 不变。唯一差异是草稿与 fill 的**文件名**，不是补全语义 |
| 图形与展示 | bounded display payload → `buildWorkflowTimeline`；GUI 为 DOM + SVG，另有 TUI [Z11-Z13] | dsh 无官方 display/TUI 端口；客户端用 slots + `WorkflowRpcService` 重建时间线、审批卡与看板；只承诺信息结构等价，不承诺像素/TUI 逐字复刻 |
| 产物 | 官方 artifact store 负责版本、primary、retention 与读回 [Z22,Z23] | dsh 无 artifact store 端口；插件把内容写 `~/.dsh/dsh-workflow/artifacts/<sha256>.<ext>`，元数据进 journal，chart/table/metrics/board 走 `result.spec` + `reports`；不声称 retention/记账与官方一致 |
| 转录 | 持久 actor 会话、完整轮次与工具结果可下钻 | 复用 dsh 子会话与 `sessionQuery.observeSession`；只投影 user/assistant/tool call/tool result/turn end 五类事件，不复制 ZCode 的 React/TUI 转录组件 |
| 并发 | run 并发、provider 治理器、CPU 推导默认值三层 [Z16,Z21] | dsh 另有 activation 容量（默认 8，共享且不排队）；默认并发仍按 `max(4,min(16,availableParallelism()-2))`，容量拒绝单独表现为 waiting/backoff，不混同 provider 限流 |

因此“移植官方契约”包括：字段名、三态设置、`script_unchanged`/`fill_unchanged`/`hole_not_waiting` 等拒绝语义、诊断的 `{code,line,column,message}` 形状、保存元数据与 `.dwf.ts` 后缀。宿主差异只允许出现在路径、存储后端、展示通道与审批 answerer 上，并且必须在 README/docs 中明说。
