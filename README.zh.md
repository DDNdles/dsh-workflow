---
description: "在 DeepSeek Harness 中实现类型化、可持久化的 ZCode 动态多智能体工作流：TypeScript 编排编译、子代理扇出、SQLite 日志、审批桥接、时间线与产物交付。"
kind: "package-bundle"
---

# dsh-workflow

[English](README.md) | 中文

## 概述

`dsh-workflow` 将 ZCode `3.18.2` 的动态工作流能力引入 **DeepSeek Harness（`dsh`）**（`>=0.2.2-rc.1 <0.3.0`）。模型通过 `/workflow` 命令、内置 `dynamic-workflows` 技能与 10 个模型面工具编写严格类型检查的 TypeScript 编排脚本（使用 `agent()`、`phase()`、`channel()`、`future()`、`hole()`、`files`、`git`、`world.run`、`report()` 与 `artifact.*`）；用户可在 Web 或 Desktop 界面中审阅阶段拓扑、动态调整并发或子代理模型、补全运行中的留白（hole）、回答子代理提问，并查看时间线、转录与可视化产物。运行记录持久化于插件自有的 SQLite WAL 日志（`~/.dsh/dsh-workflow/journal.sqlite`），支持中断恢复与修订缓存复用，且不依赖、也不启用官方 Agent Team。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 构建与安装校验

`dsh-workflow` 要求 **Node.js `>=24.0.0`** 与 **DeepSeek Harness `>=0.2.2-rc.1 <0.3.0`**。在最小 Cordis 上下文中验证打包产物（不会修改任何本机 profile）：

```sh
npm install
npm run verify:install
```

`npm run verify:install` 等价于 `node scripts/install-profile.mjs --context`（build → `npm pack` → `tests/install-context.test.ts`），校验 `dist/host/index.js` 成功激活、`dshWorkflow` 服务声明全部网关端点、10 个模型面工具齐全且只注册一份 `dynamic-workflows` 技能。

### 安装到 CLI profile（`web`、`headless`、`acp` 或自定义 profile）

先打包为 `.tgz` 再通过 `dsh plugin` 安装（不要直接链接工作区目录）：

```sh
npm run build
npm pack --pack-destination ~/.dsh/plugin-cache
dsh plugin --profile web add ~/.dsh/plugin-cache/dsh-workflow-0.1.0.tgz
node scripts/verify-profile.mjs --profile web
```

也可直接执行 `node scripts/install-profile.mjs --profile <name>` 自动完成打包、添加、硬链接检查与清单校验。

### 安装到 Desktop profile

`desktop` profile 由 Electron 应用托管，普通 npm `dsh` CLI 会拒绝管理它。请通过 Desktop 界面的 **Plugins → Install from file** 或 Desktop 自带命令运行时（`resources/runtime/cli/bin/dsh.cmd`）安装打包产物，然后完全重启 DeepSeek Harness：

```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "$env:USERPROFILE\.dsh\plugin-cache\dsh-workflow-0.1.0.tgz"
node scripts/verify-profile.mjs --profile desktop
```

> [!NOTE]
> pnpm 在 lockfile 完整时不会重新解析相同路径的 tarball。重建后请更换 `.tgz` 文件名（如 `dsh-workflow-0.1.0-v2.tgz`）或先移除旧包再安装；不要以 `file:` 工作区依赖安装到 Desktop，以免硬链接副本在重建时被直接改写。

### 获得的功能

#### 创作与执行流程

1. **`/workflow` 斜杠命令**：在会话中输入 `/workflow <任务描述>`，会注入一条用户来源消息（`source: { kind: 'user' }`），引导模型加载 `dynamic-workflows` 技能、规划子代理拓扑并调用 `CreateWorkflow`。空参数调用只返回用法说明，不触发新轮次。若当前 profile 已有 `/workflow` 命令，插件只打印警告并跳过注册。
2. **内置 `dynamic-workflows` 技能**：通过 `ctx.skills.register` 注册，自动将 `.zcode/` 路径重写为 `.dsh/` 并附带单一版本 TypeScript facade 声明（`FACADE_DTS`）。所有脚本创作工具（提交内联/`path` 脚本的 `CreateWorkflow`、提交 `script`/`path` 的 `AmendWorkflow`、`FillWorkflowHole`、`SaveWorkflow`、`EvalWorkflowSnippet`）均在会话内强制校验技能已加载，并在 `compaction/*` 后要求重新加载。
3. **类型化 TypeScript 编排脚本**：在严格 TypeScript 下编译并由托管运行时执行，内置 API 包括：
   - `agent(name, systemOrOpts?)` / `agent.ask<T>(prompt)` —— 持久化子代理会话，自动将 TypeScript 接口与属性 JSDoc 注释合成为输出 Schema，对共享演员按 FIFO 排队提问，并在子作用域挂载 `submit_result` 与 `escalate` 工具。
   - `phase("...")` —— 必填编译期阶段标记，用于生成审批拓扑与实时时间线。
   - `channel<T>()` 与 `future()` —— 跨阶段流式管道与并发控制，配合 `Promise.all` / `Promise.allSettled` 使用。
   - `hole<T>(name, prompt?)` —— 类型化运行中留白，分支执行到未填留白时挂起等待 `FillWorkflowHole` 补全。
   - `files.{glob, read, grep}`、`git.{changedFiles, diff, status, log}` 与 `world.run` —— 受工作区约束的只读视图与命令门控，结果落盘以便 `ResumeWorkflowRun` 重放。
   - `log()` 与 `report(item, artifactId?)` —— 实时进度播报与增量成果抢救（即使运行中途失败仍随完成通知交付）。
   - `artifact.{file, markdown, chart, table, metrics, board}` —— 六类产物交付（单次运行上限 32 个 id、每个 id 最多 16 个版本、单文件 20 MiB、Markdown 256 KB，支持 17 种扩展名 MIME）。

#### 模型面工具（10 个）

`src/host/tool-contracts.ts` 是工具参数、输出 Schema 与输出预算（默认 `24,000` 字节，`GetWorkflowRun` 为 `400,000` 字节）的唯一事实源：

| 工具 | 入参要点 | 输出与行为要点 |
| --- | --- | --- |
| `CreateWorkflow` | `script` / `saved` / `path` 三选一；可选 `name`、`args`（配合 `path`）、`max_concurrency`、`subagent_model` | 返回 `{ ok, diagnostics, response, causalityGraph? }`；启动成功后附带 `status: "backgrounded"` 与 `backgroundTaskId` |
| `AmendWorkflow` | `run_id`；至多一个 `script` / `path`（全省略则沿用前驱）；可选 `name`、三态 `max_concurrency` / `subagent_model` | 替代前驱运行并按名称与字节级指令匹配缓存复用；对运行中实例仅修改 `max_concurrency` 时原地热调并返回 `retuned` |
| `FillWorkflowHole` | `run_id`、`hole_id`（站点 id，如 `hole#21b40fca`）、`script` / `path` 二选一 | 拼接函数体并原地重写 run 草稿，返回 `CreateWorkflowOutput` 同形结构外加 `fill: { siteId, name, draftPath?, line? }` |
| `GetWorkflowRun` | `run_id` | 返回 `summary`、`generatedAt`、`usage`（`spentTokens`）、`phases`、`subagents`、`health`、`pendingQuestions?`、`holes?`、`artifacts?`、`result?`、`error?` |
| `ListWorkflowRuns` | 可选 `limit`（钳制 `1..50`，默认 `20`）、`statuses?` | 按当前 `cwd` 列出项目内跨会话运行记录（`runs[]`、`truncated?`） |
| `ResumeWorkflowRun` | `run_id` | 重放未处于 `superseded` 的已停止运行（返回 `backgrounded` 句柄） |
| `ResolveWorkflowQuestion` | `question_id`、`answer` | 按全局唯一 qid 跨会话回复子代理的待答提问（`{ ok: true, qid, response }`） |
| `ListSavedWorkflows` | 无参数 | 扫描当前项目与全局 `.dwf.ts` 定义（`workflows[]`、`invalid?`） |
| `SaveWorkflow` | `name`、`description`、`scope`（`project` \| `global`）、`script` / `script_path` 二选一，可选 `whenToUse`、`args`、`run_id` | 经编译器校验并请求审批后写入带 `/* zcode-workflow` YAML 元数据块的 `.dwf.ts` 文件 |
| `EvalWorkflowSnippet` | `code` / `path` 二选一，可选 `timeoutMs`（`1000..600000`，默认 `60000`） | 同步运行无状态验证片段（`{ ok, diagnostics, logs, response, durationMs }`；logs 上限 100 条 × 2048 字符，返回值上限 256 KiB） |

`StopWorkflowRun` 与 `GetWorkflowRunRoster` **不是**模型面工具：停止操作保留为 UI RPC（`stop`），roster 信息并入 `GetWorkflowRun` 投影。

#### 草稿、保存路径与审批策略

| 用途 | 路径 | 说明 |
| --- | --- | --- |
| 草稿目录 | `<cwd>/.dsh/workflow-drafts/` | 自动写入 `.gitignore`（`*`）；对应官方 `.zcode/workflow-drafts/` |
| 内联 / saved 草稿 | `<cwd>/.dsh/workflow-drafts/<slug>-<hash8>.ts` | 编译前落盘（saved 工作副本为 `saved-<name>-<hash8>.ts`） |
| 留白补全文件 | `<cwd>/.dsh/workflow-drafts/fill-<runId>-<holeId>.ts` | 补全成功后自动原地重写 run 草稿并保留偏移语义 |
| 项目保存 | `<cwd>/.dsh/workflows/<name>.dwf.ts` | 随仓库提交；同名时遮蔽全局工作流 |
| 全局保存 | `~/.dsh/workflows/<name>.dwf.ts` | 本机跨项目共享 |

| 操作 | 是否询问 | 会话级允许（`${owner}:${operation}`） |
| --- | --- | --- |
| `CreateWorkflow` | 总是询问（含 yolo/plan） | `allowAlways: "session"`（仅作用于本会话 `CreateWorkflow`） |
| `AmendWorkflow` / `FillWorkflowHole` | 本会话拥有、前驱非用户停止且不引入新 provider 时免问；其余询问 | `allowAlways: "session"`（各操作独立记录） |
| `SaveWorkflow` | 总是询问 | **禁止**（`allowAlways: false`；UI 隐藏“本会话内始终允许”） |
| `EvalWorkflowSnippet` | 仅当编译通过且含 `world.run` 时询问一次 | 走标准工具权限 |
| `ResumeWorkflowRun` / `ResolveWorkflowQuestion` | 不询问（`superseded` 直接拒绝） | — |

#### Web 与 Desktop 界面

- **工作流中心（`main` + `sidebar.panellist`）与系统设置**：按会话隔离的**运行**、**已保存**与全局**设置**（`WorkflowSettingsView`，同时通过 `settings.section` + `settings.section.icon` 挂载至 DSH 全局设置页）视图，支持参数声明表单编辑器（`args-form.ts`）、触发方式（`alwaysOn` / `onDemand` / `disabled`）、确认模式（`ask` / `alwaysAllow`）、默认子代理沙箱权限与默认子代理模型配置。
- **会话集成（`conversation.chat.turnTail` 与 `conversation.approval.detail`）**：在对话轮次末尾直接渲染 ZCode 风格工作流确认卡（`ApprovalCard`，支持启动前调整 `subagent_model` / `subagent_permission` / `max_concurrency`）与活动运行进度卡，并在 dsh 原生审批卡内通过 `ctx.on('approval/request', ..., { prepend: true })` 投影富详情。
- **右侧运行详情标签页（`sidebar.right.pane.tab`）**：支持横向时间线与阶段清单（Spine）双视图切换，支持主会话实时调节运行与单个子代理的沙箱权限（`inherit` / `read-only` / `workspace-write` / `danger-full-access`）、模型与并发（`configureRun` / `configureActor`），并涵盖演员转录、步骤、事件、产物、源码、待答提问与留白编辑器。

#### 与官方 Agent Team 的关系

本插件**不依赖、也不声称保留或启用**官方 Agent Team（`@deepseek-ai/dsh-experimental-agent-team*`）。本机 `desktop` profile 的 `dsh.profile.bundles` 不包含 `agent-team` 项；workflow 仅通过 `ctx.subagents` 管理自身子代理，不向团队 roster 注册成员。若其他 profile 自行启用了 Agent Team，两者仅共享进程级 `maxActiveSubagents`（默认 `8`）激活容量。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 整体架构

```mermaid
flowchart TD
    Lead[主智能体 / 对话] --> Cmd[/workflow 与 dynamic-workflows 技能]
    Cmd --> Host[WorkflowService 与工具契约]
    Host --> Core[严格 TypeScript 编译与静态图分析]
    Host <--> Journal[(SqliteJournal: ~/.dsh/dsh-workflow/journal.sqlite)]
    Host --> Runtime[托管 VM 运行时与 World]
    Host --> Driver[DshDriver: ctx.subagents 持久化子代理]
    Host --> RPC[WorkflowRpcService: dshWorkflow/*]
    RPC --> Client[React 客户端插槽: 工作流中心 / 对话卡 / 运行标签页]
```

### 设计理念

- **独立服务边界**：插件挂载独立 RPC 服务 `dshWorkflow`（`TypertRemoteService`），不占用 `ctx.workflowEngine`，从而与 dsh 原生 `@deepseek-ai/dsh-workflow` / `dsh-workflow-ptc` 共存且互不冲突。
- **确定性编译与重放**：依托固定版本的 ZCode `3.18.2`（`@zcode/dynamic-workflow`、`@zcode/dynamic-workflow-runtime`）执行编译与静态站点分析；`files.*`、`git.*`、`world.run` 与子代理 ask 边界同步写入 SQLite（`WAL` + `synchronous=FULL`），支持 `ResumeWorkflowRun` 与 `AmendWorkflow` 零 token 缓存复用。
- **子代理驱动与容量治理**：`DshDriver` 兼容 rc.3 扁平与 rc.1 嵌套 `startActivation` 契约，支持 `sendMessage` 复用常驻子代理 slot（通过可变 `actor.current` 绑定每轮 schema），在引擎结算后写入 `messageBoundary`，并对 429/瞬时故障、20 分钟停滞与 `ACTIVATION_LIMIT_REACHED`（250ms–8s 退避）做完整治理，结算时释放全部激活句柄。
- **确认设置、触发门控与审批桥接**：`WorkflowSettingsStore`（`~/.dsh/dsh-workflow/settings.json`）持久化 `triggerMode`（`alwaysOn` | `onDemand` | `disabled`）、`approvalMode`（`ask` | `alwaysAllow`）、`defaultSubagentPermission` 与 `defaultSubagentModel`。当处于 `'ask'` 模式时，工具审批接入原生瀑布流与面板确认工作流（无界面 headless 的 `approval: 'never'` 保持 fail closed；有界面订阅面板在 `danger-full-access` 预设下仍展示 ZCode 确认卡）。
- **主会话沙箱、`cwd` 与模型一致性**：`World`、`DshProgramExecutor` 与 `DshDriver` 子代理会话继承并同步主会话的项目目录 `cwd`、`sandbox/mode` / `permission/preset` 与 `agent.model.current()` 实时所选模型，并监听主会话事件及 `configureRun` / `configureActor` 动态同步到常驻子会话。
- **RPC 鉴权与端点**：`WorkflowRpcService` 暴露 26 个命名 `@Remote` 端点（含 `settings`、`updateSettings`、`configureRun`、`configureActor`、`approvalPreview` 及兼容 `call` 包装），逐端点校验 `remoteAccess.decide` 与变更权限。

### 源码地图

| 路径 | 职责 |
| --- | --- |
| [`src/host/index.ts`](src/host/index.ts) | Cordis 入口（`apply`）、技能/命令/工具注册、compaction 重置门控、`approval/request` 桥接 |
| [`src/host/tool-contracts.ts`](src/host/tool-contracts.ts) | 10 个模型面工具 Schema、字节预算与渲染契约唯一事实源 |
| [`src/host/service.ts`](src/host/service.ts), [`src/host/notifications.ts`](src/host/notifications.ts) | 运行编排、ZCode 结构化 XML 通知（`120,000` 字符上限）、`hostPending` 状态机、创建/修订/补全/保存/片段求值逻辑 |
| [`src/host/service-api.ts`](src/host/service-api.ts) | Host 服务契约类型（`ApprovalView`、`UiSnapshot`、`UiHole`、`WorkflowApprovalBridge`） |
| [`src/host/approval-policy.ts`](src/host/approval-policy.ts) | 审批规则、`isOwnedPredecessor`、新增 provider 检测与载荷构造 |
| [`src/host/drafts.ts`](src/host/drafts.ts), [`src/host/saved.ts`](src/host/saved.ts) | 草稿与 `.dwf.ts` 元数据读写、工作区 `realpath` 防逃逸校验 |
| [`src/host/rpc.ts`](src/host/rpc.ts), [`src/host/dispatch.ts`](src/host/dispatch.ts) | `TypertRemoteService` 命名端点、按端点权限判定与错误码映射 |
| [`src/host/snapshot.ts`](src/host/snapshot.ts) | 模型面/UI 快照投影、`UiHole` 富化、产物与报告条目投影 |
| [`src/host/command.ts`](src/host/command.ts), [`src/host/skill.ts`](src/host/skill.ts), [`src/host/skill-body.ts`](src/host/skill-body.ts) | `/workflow` 命令展开与 `.dsh/` 技能正文重写 |
| [`src/core/compile.ts`](src/core/compile.ts), [`src/core/concurrency.ts`](src/core/concurrency.ts) | TypeScript 诊断、默认并发 `max(4, min(16, cores - 2))` 与三态归一化 |
| [`src/driver/dsh.ts`](src/driver/dsh.ts), [`src/driver/world.ts`](src/driver/world.ts) | 子代理驱动、`files.*`/`git.*`/`world.run`、运行时 `@vscode/ripgrep` 定位、产物发布 |
| [`src/journal/sqlite.ts`](src/journal/sqlite.ts), [`src/journal/backup.ts`](src/journal/backup.ts) | 同步 SQLite WAL 日志仓储（`node:sqlite`）及 `VACUUM INTO` 备份恢复工具 |
| [`src/runtime/managed.ts`](src/runtime/managed.ts) | 封装 `@zcode/dynamic-workflow-runtime` 的托管 VM 执行层 |
| [`src/client/`](src/client/index.tsx) | React 客户端插槽、工作流中心、时间线与阶段清单、产物视图、留白/提问、已保存表单与无障碍导航 |
| [`skills/dynamic-workflows/`](skills/dynamic-workflows/SKILL.md) | 随包分发的动态工作流创作指南、常见模式与示例 |
| [`vendor/zcode/`](vendor/zcode/SOURCE.json) | 固定基线 ZCode `3.18.2` 核心引擎、运行时与时间线展示模型 |
| [`locale/`](locale/en.json) | 8 套 UI 多语言字典（`de`、`en`、`es`、`fr`、`ja`、`pt`、`ru`、`zh`；1:1 键名对齐） |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [版本、代码来源与复查方法](docs/00-sources.md) —— 运行基线、ASAR 提取脚本与证据索引。
- [本机 dsh：子智能体、审批、工具面与容量](docs/01-dsh-analysis.md) —— `ctx.subagents`、`ctx.approval`、容量限制与工具限制约束。
- [ZCode：命令、skill、10 个工具契约、执行引擎和前端](docs/02-zcode-analysis.md) —— `/workflow`、`dynamic-workflows`、10 工具契约与前端机制。
- [候选方案、功能对照、实施与验收](docs/03-proposal.md) —— 方案 A 架构、团队共存边界与适配清单。
- [安装、升级、诊断与常见失败](docs/04-operations.md) —— 安装升级卸载、日志路径、journal 备份恢复与故障排查。
- [官方能力补全验收报告](docs/parity-report.md) —— 逐项对照矩阵、真实宿主验收记录与已知差异清单。
- [实施契约](specs/implementation.md) 与 [契约快照](specs/parity.json) —— 冻结的契约不变量。

-----

<a id="model-experience"></a>
## 模型体验

### `/workflow` 命令与 `dynamic-workflows` 技能

#### 模型看到什么

输入 `/workflow <任务>` 会注入一条用户来源消息，要求模型先通过 `skill` 工具加载 `dynamic-workflows` 再编写脚本。提交脚本的创作工具（内联/`path` `CreateWorkflow`、带 `script`/`path` 的 `AmendWorkflow`、`FillWorkflowHole`、`SaveWorkflow`、`EvalWorkflowSnippet`）在未加载技能或触发 `compaction/*` 后会拒绝执行并提示重新加载。

#### Token 影响

技能正文（含单份 `FACADE_DTS` 声明）仅在加载技能或触发 `/workflow` 时进入会话，不常驻于非工作流对话。

#### KV Cache 影响

插件自身不修改系统提示词前缀；技能正文追加在调用历史中，仅在加载或压缩时产生增量变化。

### 模型面工具（10 个）与子代理会话

#### 模型看到什么

主代理可见 10 个工具定义（`CreateWorkflow` 至 `EvalWorkflowSnippet`），输出受 `24,000` 字节（`GetWorkflowRun` 为 `400,000` 字节）预算约束，并以对齐 ZCode `3.18.2` 的结构化通知（`<task-notification>`、`<workflow-hole>`、`<workflow-escalation>`、`<workflow-stall>`，上限 `120,000` 字符并抑制 `superseded` 冗余完成通知）回收状态。每个演员运行在独立子会话中并持有专属 `submit_result` / `escalate`（支持可选 `context`）工具，中间消息不污染主会话上下文。

#### Token 影响

脚本源码与 `GetWorkflowRun` 结果计入父会话上下文直至压缩；各子代理独立消耗自身上下文，通过 `report()` 与 `artifact.*` 将大体积交付物与主代理返回值解耦。

#### KV Cache 影响

插件启用期间工具 Schema 保持前缀稳定。在 `AmendWorkflow` 中，同名演员下指令完全一致的 `ask` 从持久化缓存零 token 结算，直至发生首次实时工作区写入或 `world.run` 执行。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

### 当前验收基线与已知未验收范围

仓库测试以 **2026-11-18** `node scripts/verify.mjs` 为准（**21 个测试文件 / 536 passed / 0 skipped**，契约快照 `5094c03a509d`）及 `node scripts/install-profile.mjs --context`（`10 passed`）；**2026-11-17 / 2026-11-18** 在 [parity-report.md](docs/parity-report.md) 中已记录真实宿主验收，覆盖真实 `ApprovalService` 瀑布流（含允许、拒绝与取消 fail-closed 分支）、Desktop GUI 主链路、Web GUI（`dwf-web` 至 `web18`）全球/中心设置页与运行/Actor 实时权限调控、`完全权限 (danger-full-access)` 下的确认与完整子代理结算、`disabled` 触发拦截、浅深色主题/跨会话产物与 actor 抄本/技能加载/TurnCard 右侧栏/窄屏布局、ACP stdio `allow_once` 端到端、`@vscode/ripgrep` 运行时解析、8 套完整 UI locale（`de`/`en`/`es`/`fr`/`ja`/`pt`/`ru`/`zh`）与 `VACUUM INTO` 日志备份恢复（注：在 DSH `0.2.2-rc.3` Web 聊天流中，待审阅与运行期间 `turnTail` 与无 `followup` 的 `/api/commands/execute` 纯文本返回不由宿主内联弹出，需在工作流中心审阅确认；无控制台 Windows 进程树下 `workspace-write` 沙箱子进程受 DSH `windows-acl` 限制终止；headless CLI 的 `danger-full-access` 因 `approval: 'never'` 保持 fail closed 拒绝）。当前状态**不得称为“完整复刻”**。

以下范围**尚未验收**（或受宿主边界约束）：

- **Desktop 自动安装 / 卸载**（真实 Desktop profile 的 `--uninstall`；Desktop 安装需经 Desktop 命令运行时或 Plugin Manager 手工完成）。
- **Desktop Electron 下真实 Narrator 朗读音频录制**（UIA3 已核对 `LiveSetting=1` 与运行详情 tablist 键盘导航；Narrator ETW 捕获需管理员权限）。
- **真实 ACP 拒绝/取消传输分支与 Streamable HTTP MCP 变体**（插件侧真实 `ApprovalService` 的拒绝与取消 fail-closed 分支已在 `tests/acceptance.test.ts` 通过，真实 ACP 传输仅验收了 stdio `allow_once`）。
- **官方 tool-artifact store 语义与宿主 display/TUI 通道**（二进制 multipart 附件、分页增量 snapshot 及 DSH 宿主 UI 外壳由宿主层决定，插件无法越界重写）。
- **多进程 / 多实例共享 journal 租约与热替换**（默认单 Desktop profile 单 Host 进程）。
- **上游 2,148 项全绿（`node scripts/test-upstream.mjs`）**（Windows 重定向 `%TEMP%` 后 `child-source-bundled` 通过，但 `convergence.test.ts` 的 10s 时间断言在本机仍超时失败）。

### 已知本地差异（对比 ZCode `3.18.2`）

- **草稿与留白文件名**：内联草稿使用 `<slug>-<hash8>.ts`（官方为 `<slug>.dwf.ts` + `-2` 顺延）；留白文件使用 `fill-<runId>-<holeId>.ts`（官方为 `<run-slug>.<hole-slug>.dwf.ts`），补全成功后原地重写 run 草稿。
- **工作区 `realpath` 包含检查**：所有脚本 `path` 来源（Create/Amend/Fill/Save/Eval）均强制校验位于工作区内并拒绝外部路径（有意安全加固；`FillWorkflowHole` `path` 已按官方语义逐字节读取、不剥 `/* zcode-workflow` 注释块，并在空文件时拒绝 `workflow_fill_file_unreadable`）。
- **收窄的 `SaveWorkflow` 与 `CreateWorkflow.saved` Schema**：`overwrite` 与 `shadowing` 由服务端 `SavedWorkflows.plan()` 派生，不接受模型传入；`saved.path` 不暴露。
- **离线 `AmendWorkflow` 条件化审批**：本会话拥有且非用户停止、且不引入新 provider 时免问；运行中仅改 `max_concurrency` 时原地热调不弹审批（与 ZCode `3.18.2` 原生 live retune 一致，并在已结算竞态且非本会话拥有或用户已停止时拒绝 `workflow_run_settled`）。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者上下文——点击展开</summary>

#### 版本基线

| 对象 | 版本 / 提交 | 证据 |
| --- | --- | --- |
| 目标 dsh 运行版本 | `0.2.2-rc.3` | 本机 `resources/app.asar`（`@deepseek-ai/dsh-desktop 0.2.2-rc.3`）、`dsh --version` |
| ZCode 功能基线 | `3.18.2`，提交 `fec975905a2abd4c07e35c40d51fa097a2258ec9` | `.research/ZCode/package.json`、`research/source-lock.json` |
| 插件兼容范围 | `engines.dsh: ">=0.2.2-rc.1 <0.3.0"` | `package.json` |
| 提取快照 `.research/dsh/` | `0.2.2-rc.1`（采集于 2026-11-13） | [docs/00-sources.md](docs/00-sources.md) |

#### 校验命令（与 `package.json` `scripts` 对齐）

| 命令 | 用途 |
| --- | --- |
| `node scripts/verify.mjs` / `npm run verify` | 总验收入口：`build` → `tsc --noEmit` → `tsc -p tsconfig.test.json --noEmit` → `vitest run` → `check-parity`（`verify.mjs` 直调 `process.execPath` 规避 Windows `npm` shim 问题） |
| `npm run build` | 构建 Host ESM（`dist/host/index.js`）与 Client CJS（`dist/client.js`），清除并断言无 `.map` 与 `sourceMappingURL` |
| `npm run typecheck` / `npm run typecheck:tests` | 类型检查 `src` 与 `src` + `tests` |
| `npm test` | 运行仓库 Vitest 套件（`vitest.config.ts`） |
| `npm run check:parity` / `node scripts/check-parity.mjs` | 运行 `tests/parity.test.ts` 并守护 `specs/parity.json`（`--update` 通过 `PARITY_UPDATE=1` 刷新快照） |
| `npm run verify:install` | 构建、打包并在最小 Cordis 上下文中校验 tarball（`tests/install-context.test.ts`） |
| `npm run test:upstream` | 在 Windows 自动重定向 `%TEMP%`/`%TMP%` 后运行 vendored ZCode 上游测试集 |
| `node scripts/journal.mjs` / `node scripts/verify-acp.mjs` | SQLite 日志校验/备份/恢复演练与 ACP stdio 端到端验证 |

#### 本机调研快照（已被 Git 忽略）

| 本地目录 | 内容 |
| --- | --- |
| `.research/ZCode/` | 实现基线 ZCode `3.18.2` |
| `.research/ZCode-v3.17.2/` | 对应本机 ZCode 安装版本的官方 tag |
| `.research/zcode-plugins/` | 官方 ZCode 插件市场源码 |
| `.research/dsh/` | 本机 dsh `0.2.2-rc.1` ASAR 包文档、编译后代码与前端 |
| `.research/zcode-local/` | 本机 ZCode ASAR 宿主与前端构建代码 |

</details>
