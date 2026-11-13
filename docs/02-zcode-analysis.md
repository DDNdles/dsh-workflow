# ZCode workflow 的组织与前端实现

实现基线为最新开源版 `3.18.2`，提交 `fec975905a2abd4c07e35c40d51fa097a2258ec9`。本机安装的 `v3.17.2` 仅作版本差异参考。证据编号见 [来源索引](00-sources.md)。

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

核心工具族包括：

| 功能 | 模型工具 |
| --- | --- |
| 启动 | `CreateWorkflow` |
| 修改脚本或设置 | `AmendWorkflow` |
| 填补运行中的留白 | `FillWorkflowHole` |
| 保存与发现定义 | `SaveWorkflow`、`ListSavedWorkflows` |
| 查询运行实例 | `ListWorkflowRuns`、`GetWorkflowRun`、`GetWorkflowRunRoster` |
| 恢复中断 | `ResumeWorkflowRun` |
| 回答子代理升级问题 | `ResolveWorkflowQuestion` |
| 验证脚本片段 | `EvalWorkflowSnippet` |

停止运行也需要接到产品的任务停止控制。已保存工作流页面可直接运行，不必让模型重新生成脚本。[Z15]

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

### 5.2 Journal、恢复、修改

journal 保存 run、actor、node、event。每个 instance 的输入与结果被持久化；恢复通过重跑相同脚本，以 journal 回答已经完成的操作。脚本身份或输入哈希不一致不能静默复用结果。

`AmendWorkflow` 创建后继运行实例，复用可匹配的前驱结果并重建适当转录；不是直接在旧实例上覆盖源码。仅调整活跃 run 的并发有原地 retune 路径。`hole<T>()` 则是在同一 run 内补全尚未执行的脚本段。[Z15]

这保证的是按 journal 重放的行为，不应承诺所有外部文件修改、命令或 API 副作用都具备端到端 exactly-once。崩溃发生在副作用完成和 journal 提交之间时仍需明确恢复策略。

### 5.3 并发与模型错误

一个 run 控制 ask 并发；同进程 provider/model key 的每次模型请求还经过共享治理器，按限流和拥塞反馈调整容量。主代理与多个 workflow 共用 provider 配额。[Z16]

因此只移植 `maxConcurrency` 数字不等于移植并发行为。dsh 还额外存在 activation 容量拒绝，两层需适配并给出明确状态，不能把 provider 限流当成工作流逻辑失败。

### 5.4 问题、通知、产物

子代理可 `escalate` 阻塞当前 ask，由主代理 `ResolveWorkflowQuestion` 解答。主代理通过持久 run 事实生成的通知得知完成、停止、报告和问题；不是由子代理自由聊天模拟结果。[Z17]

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

## 7. 版本差异与移植范围

3.18.2 与本机 v3.17.2 的工作流相关差异包括 actor WebSearch 预算、模型绑定细节、部分时间线头像/动画修改和 runtime VM 跨 realm 隔离修复。实现采用 3.18.2 的行为和隔离修复，不把本机较旧版本当作功能边界。

用户已确认以 v3.18.2 冻结功能和交互基线；版本锁避免把后续上游主分支变化误当成当前目标。

上游独立核心的 2,148 项测试已在移植仓库通过。尚未在连接的 dsh Host 中运行真实 Agent/模型，也未对桌面窗口执行视觉验收；上游测试不代表 dsh 集成完成。
