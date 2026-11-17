# 构建方案与实施状态

用户已确认方案 A，并要求以最新开源版 ZCode `3.18.2`（提交 `fec975905a2abd4c07e35c40d51fa097a2258ec9`）为基线。运行基线为本机 dsh `0.2.2-rc.3`（`dsh --version`）。本文件区分**代码级交付**、**工作区自测**与**真实 Host 验收**；只有后者通过后才能说功能等价，当前不得称为“完整复刻”。

## 1. 建议选择方案 A

移植 ZCode 3.18.2 的独立 TypeScript 分析器与执行核心，编写 dsh 宿主驱动和原生 UI。较旧的本机 `3.17.2` 只用于兼容差异核查。

| 方案 | 实现方式 | 功能等价前景 | 团队处理 | 主要代价 |
| --- | --- | --- | --- | --- |
| A，推荐 | 移植独立核心，重做宿主和界面适配 | 最接近原始语义，可复用上游契约与测试 | 不依赖 Team；共用 `ctx.subagents` | driver、持久化、确认、模型治理和 UI 仍需实做 |
| B | 扩展 dsh 原生 workflow/PTC | 可以逐项补齐，但需要重写大量语义 | 不依赖 Team | typed actor、静态分析、journal、hole、amend 几乎都需新增 |
| C | 将工作流 actor 全部转换为 Team teammate | 需要改变定义，难与原版保持一致 | 深度合并 | owner、消息、生命周期、容量与 journal 相互影响，升级耦合更大 |

方案 A 不是把完整 ZCode 嵌入 dsh，也不是把现有旧 JSON Multiagent 改个名称。独立核心的依赖小，适合固定版本后带入；ZCode 产品层的 driver/store/UI 不能直接作为依赖运行。

```mermaid
flowchart TD
    Lead[主智能体] --> Command[/workflow 与创作 skill]
    Command --> Core[ZCode 编译分析与执行核心]
    Core <--> Journal[插件持久化 journal]
    Core --> Driver[dsh WorkflowDriver 适配层]
    Driver --> Subagent[dsh Subagent 服务]
    Subagent --> Sessions[独立 actor 会话]
    Journal --> View[原生时间线与运行侧栏]
    Driver --> View
```

官方 Agent Team 不在本机 desktop profile 的 bundle 列表里（`~/.dsh/profiles/desktop/package.json:17-37`），本插件不依赖、也不声称保留或启用 Team。若用户在其他 profile 自行挂载 Team，两者只共享 `ctx.subagents` 的 activation 容量，不共享 roster、任务板或 journal。

## 2. 团队究竟能否合并

### 2.1 可以直接共用的部分

spawn/fork provider、委托权限、Agent/Session、模型配置、continuation、取消和子会话打开可以共用。官方 Team bundle 本来就保留这些服务供 workflow 使用。

### 2.2 不应直接合并的状态

Team 的持久对象是具名 teammate、消息与任务板；workflow 的持久对象是 run、site、instance、actor、node、event。两者任务结果、所有权和完成判定不同：Team 的 `inactive` 不等于 ask 已提交，任务 `completed` 也不是 journal 的 typed result。

Team 的 peer steer 还会把外部消息插入 actor 对话。如果不将消息和生效位置完整纳入 journal，resume 无法重建同样的执行输入。将 workflow actors 全部加入 roster 也会消耗永久成员名额，循环或扇出容易超过 Team bundle 的 8 人上限。

### 2.3 推荐的共存形态

主代理可同时保留团队工具（若该 profile 自行安装了 Team）和 `/workflow`。团队负责开放式协作；workflow 负责已编程的阶段、并发、类型化交付和恢复。workflow actors 有自己的归属，不自动写入团队 roster 或任务板。

若需要一个统一入口，后续可增加只读聚合视图，以来源和 run/team ID 分组。若需要双向任务桥接，再单独定义消息、取消、重试、认领和 journal 规则。以上两项都是扩展范围，默认方案 A 不依赖它们。

## 3. 建议插件结构

```text
dsh-workflow/
  package.json
  cordis.patch.yml
  src/
    host/               run service、tools、commands、skill provider、drafts、approval-policy、snapshot
    driver/             dsh actor/ask/submit/permission/cancel adapter、world
    journal/            同步 journal 仓储、事务、迁移与恢复
    models/             provider/model/reasoning 绑定、并发治理
    artifacts/          内容发布、版本、打开和导出
    protocol/           校验过的 display、状态与客户端调用契约
    client/             dsh slot、时间线、确认、侧栏、工作流中心
  skills/
    dynamic-workflows/
      SKILL.md
  vendor/zcode/         固定来源的独立核心与许可说明
  locale/
  tests/
  THIRD_PARTY_NOTICES.md
```

使用 `dsh.bundle.patch` 声明 Host entries，通过 `./client` 和 `dsh.client` 加载浏览器模块。新增服务名为 `dshWorkflow`，不抢占已有 `ctx.workflowEngine`：原生契约只能由一个 engine 实现，且两者脚本语义不同。

创作 skill 通过 `ctx.skills.register` 注册，定义与 facade 文本从共同来源生成。`/workflow` 通过 dsh command service 扩展成模型任务；空参数返回明确的用法说明，不调用 followup。

`CreateWorkflow` 等工具调用同一 Host service；前端停止、恢复、保存、修改等操作走同一服务。纯界面展开无需 agent tool，授权动作保留用户专属入口。

## 4. 核心适配必须解决的问题

### 4.1 多轮 actor 与结果提交

采用 dsh continuable child 承载 actor，首次 ask 时惰性创建。每个 actor 同时只有一个 active instance，后续 ask 由引擎 FIFO 派发。

在子 Agent scope 安装插件自有的 `submit_result` 和 `escalate`。schema、runId、actorRef、instanceRef 均由 Host 绑定，模型不能自行指定结果归属。typed submit 必须支持校验失败后修正、成功结束当前 turn、下一 ask 更换 schema，以及同一 actor 混合 typed/untyped ask。

宿主可能复用常驻 agent（`sendMessage()` 复用 activation slot），所以 per-ask 状态必须挂在 `actor.current`，工具/guard/监听只安装一次并读当前 ask；不能把第一次 ask 的 `AskState` 闭包进 `agent/created` 回调。不能把一次 activation 的 `outputSchema` 永久绑定给 actor；不能把 `whenIdle()` 当作某次任务提交的证明。应以提交工具结果、已消费的输入和对应 turn 事件关联。

resume 和 amend 的转录恢复需遵循 dsh 完整轮次、消息与工具结果的边界，不能直接用字符串数量套用 ZCode 的 `messageCount`。这是最需要早期验证的适配点之一。

### 4.2 容量与长寿命会话

ZCode 可有许多 actor，只有一部分 ask 在飞；dsh resident child 可能持续占用 activation slot。仅把 ask 并发设为 8 仍可能因已空闲 actor 占位而拒绝创建第 9 个。

需要明确 idle actor 释放/冷恢复策略，并验证保持会话、重新安装 ask tools 和权限不变。run 结束后对每个 activation 调用 `dispose()` 并等待清理，否则连续多次 run 会耗尽 8 个席位。若现有公共 API 无法支撑，才评估另一个受控的 actor backend；不应绕开容量约束创建无管理的顶层 Agent。

Team 和 workflow 共用容量，满载时应形成可解释的等待/拒绝状态，并能取消；容量拒绝按 attempt 指数退避，不要无限等待依赖自己占用的 slot。

### 4.3 Journal 与 Session log

ZCode `JournalStorePort` 是同步仓储接口，终态和结果需在同一事务写入。使用插件拥有的 SQLite journal：`~/.dsh/dsh-workflow/journal.sqlite`。

dsh 普通第三方插件不可随意追加自定义 Session event type；内置 experimental `plugin:` record 也不是稳定的第三方持久化契约。run journal 单独持久化，原生 tool result 留 run ID 锚点；Host 查询和受支持的传输路径供客户端订阅投影。

如果采用异步存储服务，必须专门适配同步 journal 契约，不能在同步方法里 fire-and-forget 写磁盘。重启后从 journal 恢复状态、重建会话绑定并协调重复通知；要测试副作用完成但 journal 尚未提交的崩溃窗口。

### 4.4 子进程与文件权限

独立 runtime 可复用程序执行协议和核心语义，但进程启动应接入 dsh 受管理的执行/sandbox 能力。`process.execPath` 在 Electron 里指向应用 EXE，不能照搬普通 Node spawn 默认值；需要验证 bundled Node 或 Electron-as-Node 的正确启动方式。

保留主分支已修复的 realm 边界，审核 VM 与 Host 的数据通道。VM 的纯脚本环境不能替代 dsh 的文件、进程和网络策略。`world.run`、文件读取和产物打开也必须遵循当前会话的策略。

### 4.5 确认流程

ZCode 的启动图、脚本、Allow/Always allow/Deny/Refine 组成用户确认流程，不等同于一般 tool approval。dsh `userApproval` 在 `never` 策略下会直接拒绝，不能假定其含义等于其他产品的 full access。

工具来源的确认走 `ctx.approval.request`（要求 open turn、只返回 `allowed-once`、没有 allow-always）；UI RPC 的确认走插件 approvals Map；“本会话始终允许”是插件本地策略，键为 `${owner}:${operation}`，Create/Amend/Fill 各记各的，Save 永不提供。插件注册 `approval/request` 监听把请求投影到 WorkflowCenter，`presentApprovalRequest` 只向 dsh 返回 `allowed-once|rejected|cancelled|unavailable`，不把 `allowed-session` 交给 dsh。保留 dsh 既有权限约束；模型不得替用户批准。真实 `@deepseek-ai/dsh-user-approval` 的 acceptance 用例在检出存在时通过；2026-11-17 又在 ACP stdio 上走通 `session/request_permission` → `allow_once` → run 完成（§4.9），拒绝/取消分支仍未验收（见第 9 节）。

### 4.6 模型与请求治理

区分子智能体后端、模型 provider、model 与 reasoningEffort。脚本点名的 model 在启动前解析并冻结绑定，非法模型不应进入执行。

run ask 并发、dsh activation 容量和 provider 请求治理是三件事。默认并发按 `max(4, min(16, availableParallelism()-2))` 推导；provider 级自适应行为需要连接 dsh 可用的模型请求观察/准入接口；若公共扩展点不足，必须报告差异，不能宣称一个 semaphore 已实现完全等价。

### 4.7 dsh 原生前端

移植纯时间线/几何模型，重写与 ZCode store、Intl、RPC 相关的边界，使用 dsh 的 React module table、locale 和主题 tokens。

聊天、确认弹窗、右侧栏和工作流中心通过实际支持的 slots/resources 注册。客户端 `rpc()` 若走 `ctx.remote.dshWorkflow.*` 必须先 unwrap `RemoteResult<T>`（`{ok,value}|{ok:false,error}`）再抛 `RemoteError`；缺失时回退 `dshWorkflow/call`。订阅提升到 apply 层共享，一个会话只保留一条 list+wait。

dsh 没有官方 display/TUI 通道，也没有 artifact store 端口；`sidebar.right.pane.tab` 的 navigation params 不是持久 layout state。因此：客户端只能用 slots + `WorkflowRpcService` 重建时间线、审批卡、产物看板与转录，不能声称与 ZCode React/TUI 组件逐字一致；产物内容落本地 artifact 目录，版本/primary/report 走插件 journal 与 RPC，不声称与官方 store 的 retention/记账等价；run tab 身份需要模块级映射或 Store 在 params 缺失时回退，不能假设刷新后 params 还在。

不能 iframe 整个 ZCode、替换 dsh app root、引入第二份 React，或修改安装包。普通 dsh workflow-run 节点是有限状态树，不能仅靠它的 renderer 补出所有新数据。

### 4.8 旧命令与卸载

desktop 当前没有选择旧 `dsh-multiagent`；web 选择了。安装时用 `ctx.commands.find?.(undefined,'workflow')` 检测同 scope `/workflow`，冲突则明确来源并跳过注册，不改写用户现有插件或 profile 文件。

原生小写 `workflow` tool 与 `CreateWorkflow` 可以并存，但创作 skill 要明确路由。是否在创作会话里临时隐藏旧 tool，属于兼容配置，默认不全局替换。所有工具、skill、slots、订阅和定时器必须随插件卸载回收。

## 5. 功能对照与完成标准

“需要适配”表示可复用部分逻辑，但没有完成集成。下表全部属于方案 A 的完整目标，阶段性通过其中几行不能称为完全复刻。

| 功能 | dsh 当前能力 | 方案 A 工作 |
| --- | --- | --- |
| `/workflow` 引导模型创作 | command/skill 可扩展 | 内置同等创作流程和 skill gate |
| TypeScript facade、诊断 | 原生 workflow 为 JavaScript | 移植 facade/compiler |
| typed ask 与 schema 合成 | activation 级 schema | 移植 schema + ask 级提交桥 |
| actor 上下文复用与 FIFO | continuable child 可用 | 多轮任务、结果和 turn 映射 |
| 静态依赖/控制流/交接图 | 原生未提供 | 移植 analyzer/lowering/display |
| 阶段、循环、并行 | JavaScript 可运行部分形态 | 对齐 TS 程序与图的语义 |
| channel/future 流 | 原生无同等 facade | 移植流运行时与 journal 行为 |
| typed hole 与在线填充 | 无同等能力 | 引擎、工具、审批、图更新 |
| 后台运行与完成通知 | 已有 jobs 基础设施 | 独立 run lifecycle 与通知适配 |
| journal 与重启恢复 | 仅展示历史，不恢复执行 | durable journal + resume |
| amend 与前驱结果复用 | 无同等能力 | 缓存匹配与转录恢复 |
| model/provider/reasoning | 可配置子模型 | picker、绑定、异常和历史展示 |
| 动态并发与 provider governor | 有 activation 上限 | 三层治理、限流和取消 |
| 子代理升级提问 | 父子消息可用 | 阻塞问答、Resolve 工具、通知 |
| files/git/world.run | Host 工具与 sandbox 可用 | facade 操作、限额与 journal |
| report 中间结果 | 普通日志不等价 | 保留结果与非正常结束 salvage |
| 文件/Markdown/数据产物 | 各有基础能力 | 版本、主产物、6 类展示与打开 |
| 源码、图与模型启动确认 | 原生 approval 可扩展 | 基线确认状态与反馈 |
| 草稿、live digest、完成卡 | 原生状态树 | 原生 slot 中实现对应 UI |
| run/actor/脚本步骤侧栏 | 子会话导航可复用 | 持久历史、控制、日志与用量 |
| 项目/全局保存和直接运行 | 原生 workflow 未提供 | 保存、遮蔽、参数、中心页面 |
| 官方 Team 共存 | 未在 desktop profile 挂载 | 不依赖 Team，只共用 `ctx.subagents` 容量 |
| ZCode/Claude/Codex 多产品编排 | 部分外部一次性 provider | 非原版 workflow 必备，单独范围 |

默认保存目录为项目 `<cwd>/.dsh/workflows/` 和用户 `~/.dsh/workflows/`，格式保持 `.dwf.ts` 与相同元数据语义。路径适配属于宿主差异；如需要双向读取 `.zcode/workflows/`，提供显式导入/导出，不默认写入 ZCode 目录。

## 6. 确认后的实施顺序

1. 冻结基线、许可证与移植文件清单；在独立测试 profile 检查 Host/Client 实际 API 和 slots。
2. 验证最难接口：多轮 typed actor、idle 容量释放与冷恢复、修改前驱的转录边界、同步 journal、受管子进程。此阶段形成明确可运行证据。
3. 接入完整编译/分析/执行/持久化链路；实现所有 tools、skill、模型路由和通知。
4. 完成确认、时间线、run/actor/脚本步骤侧栏、产物、保存中心和全部操作状态。
5. 进行对照验收，再通过 installer 安装到用户选择的 profile，验证卸载与升级。

这只是实施排序，不缩减最终功能；中途若发现公共 API 无法满足等价行为，需要将具体差异交用户选择后再调整目标。

## 7. 必须执行的验收

| 类别 | 关键用例 |
| --- | --- |
| 编译/图分析 | 上游 schema/lowering/graph fixtures；分支、循环、扇出、流、hole |
| Actor | 同 actor 多次 typed/untyped ask、不同类型、repair/nudge、结果错误归属被拒绝 |
| 生命周期 | 启动前/后取消、pending start、provider 错误、子进程退出、插件卸载 |
| 容量 | 超过 8 个长期 actor、仅少数 ask 在飞、Team 并行占位、无死锁冷恢复 |
| 持久化 | 杀进程后恢复、脚本/hash 不符、amend 结果复用、通知去重、失败中保留报告 |
| 副作用 | world.run/文件副作用与 journal 提交间崩溃，不误报 exactly-once |
| 权限 | dsh 策略、确认拒绝/反馈/会话允许、外部路径、产物路径、VM realm 回归 |
| 保存 | 项目遮蔽全局、参数默认值/校验、直接运行、修订、删除、导入导出 |
| 前端 | 桌面/窄窗口、亮暗主题、长标签、大量成员、键盘、减少动画、转录与产物入口 |
| 共存 | 原生 workflow、旧 `/workflow` 冲突、卸载无遗留；Team 只在用户自行挂载的 profile 验收 |
| 安装 | `node scripts/install-profile.mjs --context`（等价 `npm run verify:install` 默认模式）；Desktop 手工安装/卸载记录 |

使用同一组确定性 fake driver 测试比较核心行为，真实模型只用于验证 dsh adapter、权限、通知和 UI 链路。上游测试可复用，但不能以“上游测试通过”替代 Host 集成测试。

## 8. 已实现、已自测与未验收

### 8.1 实测记录（2026-11-15/16 历史 + 2026-11-17 本轮）

- 本地测试复核基线 **20 个文件 / 377 项**（2026-11-17 本轮实测，`npx vitest run --config vitest.config.ts`）；集成阶段新增断言后 21 个文件 / 465 项（464 passed + 1 skipped）；同日真实验证轮、Desktop GUI 轮与 Web/ACP 轮后，`node scripts/verify.mjs` 最终为 **21 个文件 / 499 项（499 passed + 0 skipped）**。完整验收见 [parity-report](parity-report.md)。
- `npx tsc --noEmit` 与 `npx tsc -p tsconfig.test.json --noEmit` 均退出 0（2026-11-17 本轮执行）。
- `node scripts/check-parity.mjs` 复核基线 17 项、快照 `741508d800a6`（3931 bytes）；集成阶段新增断言后 24 项通过、快照 `4d53880a6e8a`（5666 bytes）；GUI 轮新增 `approvalPreview` 端点后最终快照 `9a05cb0f5128`（5689 bytes）。`node scripts/install-profile.mjs --context` 安装上下文测试通过（复核基线 8 项，当前 10 项）。
- 上游完整套件重定向 `TEMP` 后 2146 passed / 2 failed；`convergence` 两项 10s 时间断言在 20668ms / 29488ms 失败，**不是全绿**（2026-11-16 历史记录；2026-11-17 未重跑）。
- 2026-11-15 曾在 dsh `0.2.2-rc.1` 桌面冷启动中确认 Host ACTIVE、Remote 注册、工作流列表可读；**rc.3 尚未重做冷启动/激活验收**。

### 8.2 本轮代码级交付（验收见 8.3）

- 10 个模型面工具契约与 RPC 端点；`StopWorkflowRun` / `GetWorkflowRunRoster` 只保留 RPC。
- 草稿、fill 文件、`scriptPath`、holes 持久化与跨重启快照。
- 按操作区分的审批策略、`ApprovalPort`、`ctx.approval` 集成、会话级允许的本地语义。
- `GetWorkflowRun` 命名投影（usage/phases/subagents/health/artifacts/logTail/result/error）、`ListWorkflowRuns` 按 cwd 跨会话与 limit clamp。
- driver 的 per-ask 状态、常驻 agent 复用、模型错误分类/退避、escalation 上限、activation 释放。
- world 的 grep 回退、读/产物上限、git 语义；默认并发公式。
- client 的时间线、审批卡、问题/留白逐项状态、产物看板、转录、参数表单、单轮询。
- 打包的 peerDependencies/engines、`npm pack` 校验、`check-parity` 快照。

每一项的验收命令见 8.3；只有对应工作区实际跑过并通过，才能把该项从“交付”改成“已自测”。

### 8.3 本轮补全范围（critical/high 缺口 → 工作区 → 验收）

下表记录**本轮开工时**的 critical/high 缺口与修复归属；修复是否已合入以对应工作区实际跑过的 acceptance 为准，不以“计划里写了”当作通过。

| # | 缺口（严重度） | 官方依据 | 工作区 | 验收命令 |
| --- | --- | --- | --- | --- |
| 1 | Fill 仍收 `run_id/name/body`，无 `hole_id`/`script|path`/`fill` 输出（critical） | `contracts/src/tools/fill-workflow-hole.ts:28-124` | host-service、host-tools | `npx vitest run tests/service.test.ts tests/tools.test.ts` |
| 2 | Eval 只收 `script`，无 `code/path/timeoutMs`、logs、256KiB 检查（critical） | `eval-workflow-snippet.ts:14-75` | host-service、host-tools | `npx vitest run tests/service.test.ts tests/tools.test.ts` |
| 3 | Save 只收 `script`，scope 有默认值，无 `script_path`/sentinel/`overwritten`（critical） | `save-workflow.ts:22-121` | host-service、host-tools | `npx vitest run tests/saved.test.ts tests/tools.test.ts` |
| 4 | 一个 `sessionAllowed` 短路所有操作，Save/Eval/Resume 策略错误（critical） | `core/src/tool/handlers/*.ts:431/290/383/342/250` | host-service、host-tools、client | `npx vitest run tests/approval.test.ts tests/client.test.ts` |
| 5 | 审批只在插件内存，headless 无审计/无 answerer（critical） | `dsh-user-approval/lib/index.js:153-168` | host-tools、host-service | `npx vitest run tests/approval.test.ts tests/rpc.test.ts` |
| 6 | `restrict` deny 含 profile 未安装的工具名，actor 丢 `submit_result`（critical） | `dsh-tools/lib/index.js:453-467` | actor-driver | `npx vitest run tests/driver.test.ts` |
| 7 | 无草稿、无 `scriptPath`、holes 只从内存引擎取（critical） | `workflow-drafts.ts:9,74-100`；`create-workflow.ts:116-132` | host-service | `npx vitest run tests/service.test.ts tests/snapshot.test.ts tests/journal.test.ts` |
| 8 | Create 只返回 `{runId,status:'running'}`，编译失败无结构化诊断（critical） | `create-workflow.ts:566-615` | host-service、host-tools | `npx vitest run tests/service.test.ts tests/tools.test.ts` |
| 9 | Amend 设置不可清空、retune 仍审批、无 `script_unchanged`（critical） | `amend-workflow.ts:68-96,141-152` | host-service、host-tools | `npx vitest run tests/service.test.ts` |
| 10 | Get 返回 journal 原始行，缺 summary/usage/phases/subagents/health/artifacts（critical） | `get-workflow-run.ts:189-275` | host-service、client | `npx vitest run tests/snapshot.test.ts tests/client.test.ts` |
| 11 | List 只列本会话、无 limit/statuses/label/ownership（critical） | `list-workflow-runs.ts:33-97` | host-service、client | `npx vitest run tests/snapshot.test.ts tests/client.test.ts` |
| 12 | 技能门恒为 true 且不清理，saved-only/settings-only 被误拦（critical） | `workflow-skill-gate.ts:22-60` | host-tools | `npx vitest run tests/skill.test.ts tests/tools.test.ts` |
| 13 | turn 拒绝无分类/退避/stopRun/runStalled（high） | `workflow-driver-model-failure.ts:44-103` | actor-driver | `npx vitest run tests/driver.test.ts` |
| 14 | per-ask 状态闭包在 `agent/created`，常驻 agent 第二次 ask 错 schema（high） | `workflow-driver.ts:348-398` | actor-driver | `npx vitest run tests/driver.test.ts` |
| 15 | activation 只保存不释放，连续 run 撞 8 席位（high） | `workflow-driver.ts:455-472` | actor-driver | `npx vitest run tests/driver.test.ts` |
| 16 | escalate 无上限、ask 结束不撤回问题（high） | `workflow-driver-escalation.ts:138-143` | actor-driver、host-service | `npx vitest run tests/driver.test.ts tests/approval.test.ts` |
| 17 | 并行 Fill 互相覆盖 body、无 fill 草稿（high） | `dynamic-workflow-run-fill.ts:60-213` | host-service | `npx vitest run tests/approval.test.ts` |
| 18 | ApprovalCard 传 `{}` 给时间线，实际永远渲染 JSON（high） | `WorkflowPermissionBlock.tsx:192-206,327` | client | `npx vitest run tests/client.test.ts` |
| 19 | chart/table/metrics/board 无渲染，report 事件无人读（high） | `artifactPresentation.tsx:22-40` | client、host-service | `npx vitest run tests/client.test.ts tests/service.test.ts` |
| 20 | 时间线丢弃 fills/pill/rails/arcs/runnerIndex，两轨重叠（high） | `WorkflowTimeline.tsx:155-476` | client | `npx vitest run tests/client.test.ts` |
| 21 | transcript 直接 dump JSON（high） | `WorkflowActorSessionSidePane.tsx:33-60` | client | `npx vitest run tests/client.test.ts` |
| 22 | 所有问题共用一个 input，失败也清空（high） | `WorkflowRunQuestionRow.tsx:14-70` | client | `npx vitest run tests/client.test.ts` |
| 23 | 每回合一张卡各起一条 list+wait（high） | `WorkflowRunDigest.tsx:34-107` | client | `npx vitest run tests/client.test.ts` |
| 24 | RunDetail 无 result/error/stopReason/lineage，superseded 仍可 Resume（high） | `WorkflowRunSidePaneSections.tsx:76-470` | client | `npx vitest run tests/client.test.ts` |
| 25 | 无 peerDependencies/engines.dsh，link 安装缺 peer（high） | `dsh-app-boot/lib/index.js:1104-1122` | packaging | `npx vitest run tests/packaging.test.ts`；`npm install --package-lock-only` |
| 26 | 无 install/verify 脚本，profile 副本是仓库硬链接（high） | `dsh/README.md:20`；`dsh-plugin-manager/README.md:52-54` | packaging、docs | `npm run verify:install`；`node scripts/check-parity.mjs` |
| 27 | 所有 RPC 复用 `dshWorkflow/call`，Gateway 看不到端点（high） | `dsh-api-gateway/README.md:27-39` | host-tools | `npx vitest run tests/rpc.test.ts` |
| 28 | 工具输出无预算，Get 可能带 8MB 结果/4000 事件（high） | `create-workflow.ts:443-451`、`get-workflow-run.ts:242-250` | host-tools | `npx vitest run tests/tools.test.ts` |
| 29 | 模型面多出 Stop/GetRoster，Amend 还收 `saved`（high） | `handlers/index.ts:130-150` | host-tools | `npx vitest run tests/tools.test.ts` |
| 30 | `/workflow` 文案缺 required skills/拓扑/do not substitute Agent（high） | `builtin-workflow-command.ts:32-59` | host-tools | `npx vitest run tests/host.test.ts` |
| 31 | Amend 静默截断前驱缓存，无 missing_boundaries 拒绝（high） | `dynamic-workflow-run-submit.ts:123-165` | host-service | `npx vitest run tests/service.test.ts` |
| 32 | Resume 只查 stopped，superseded 也能恢复（high） | `resume-workflow-run.ts:48-56`；handler:190-220 | host-service | `npx vitest run tests/service.test.ts` |
| 33 | askStats 只统计 WebSearch，nudge 清零（high） | `workflow-driver.ts:346-369` | actor-driver | `npx vitest run tests/driver.test.ts` |
| 34 | artifact 20MiB/256KiB/17 MIME/长度校验缺失（high） | `artifact-caps.ts:21-37`；`workflow-artifact-publish.ts:480-500` | world-journal | `npx vitest run tests/world.test.ts` |
| 35 | grep 依赖 PATH rg、无总命中 cap/回退（high） | `workflow-world-read.ts:141-190` | world-journal | `npx vitest run tests/world.test.ts` |
| 36 | git diff/changedFiles/status 参数与相对路径不符（high） | `workflow-git-world-read.ts:35-251` | world-journal | `npx vitest run tests/world.test.ts` |
| 37 | 默认并发硬编码 8，容量重试固定 250ms（high） | `workflow-default-concurrency.ts:16-35` | host-service、actor-driver | `npx vitest run tests/concurrency.test.ts tests/driver.test.ts` |
| 38 | 构造期把其他会话的 run 也标 interrupted（high） | `dynamic-workflow-run-reconcile.ts:30-80` | host-service | `npx vitest run tests/service.test.ts` |
| 39 | snapshot 只给 journal status，node.phase/outcome 恒空（high） | `run-status.js:14-24`；`timeline-model.js:38-44` | host-service、client | `npx vitest run tests/snapshot.test.ts tests/client.test.ts` |
| 40 | actor 工具面漏 `ResolveWorkflowQuestion`/plan/topic，deny 名单大小写错误（high） | `tool-allowlist.ts:30,65` | actor-driver | `npx vitest run tests/driver.test.ts` |
| 41 | holes 无 type/state/filled，重启后消失（high） | `engine-holes.ts:61-145` | host-service、client | `npx vitest run tests/snapshot.test.ts tests/client.test.ts` |
| 42 | 上游 Windows `%TEMP%` 6 项失败被写成全绿（high） | `child-source-bundled.test.ts:34-83` | packaging、docs | `npm run test:upstream` |
| 43 | steps 默认全折叠且 dump JSON（high） | `WorkflowRunPhaseList.tsx:1-90` | client | `npx vitest run tests/client.test.ts` |
| 44 | 留白 UI 只有下拉+共用 textarea（high） | `WorkflowRunHoleParts.tsx:57-83` | client | `npx vitest run tests/client.test.ts` |
| 45 | 保存参数是整份 JSON 文本，无字段级校验（high） | `savedWorkflowArgsForm.ts:43-100` | client | `npx vitest run tests/args-form.test.ts` |
| 46 | saved 列表把坏文件当可点行，无 invalid/分组/历史（high） | `SavedWorkflowsSection.tsx:280-360` | client | `npx vitest run tests/client.test.ts` |
| 47 | 审批卡无模型行/phases/洞/Refine，“本会话允许”文案误导（high） | `WorkflowPermissionBlock.tsx:238-349` | client | `npx vitest run tests/client.test.ts` |
| 48 | locale 缺 `errored`/stopReason，未知状态露英文 token（high） | `run-status-presentation.ts:39-103` | client | `npx vitest run tests/locale.test.ts` |
| 49 | side pane 刷新后丢 run 身份（high） | `dsh-client-ui-sidebar-right/README.md:76` | client | `npx vitest run tests/client.test.ts` |
| 50 | 详情“创建时间”读不存在的 `run.createdAt`（high） | `types.d.ts:789-830` | client | `npx vitest run tests/client.test.ts` |
| 51 | grep 不用 `@vscode/ripgrep`、无 `--no-config`（high） | `dsh-tool-fs-search/lib/index.js:166-180` | world-journal | `npx vitest run tests/world.test.ts` |
| 52 | snapshot 1000 节点/8MB 整包轮询，artifact base64（high） | `dsh-client-connection/README.md:32` | host-service、client | `npx vitest run tests/service.test.ts tests/client.test.ts` |
| 53 | 文档写 rc.1/Agent Team/旧安装命令，与 profile 不符（high） | 本机 `dsh --version`；profile manifest | docs、packaging | `node scripts/check-parity.mjs`；`git diff --check` |
| 54 | actor 行缺 `sessionId`/`resolvedModel`，importCache 与 transcript 永远跳过（high） | `docs/execution-engine.md:305-307`；`workflow-actor-model.ts:119-179` | actor-driver | `npx vitest run tests/driver.test.ts` |

测试所有权补充：`tests/runtime.test.ts` 随 `src/runtime/managed.ts` 归 **actor-driver**；`tests/skill.test.ts` 随 `src/host/skill.ts` 归 **host-tools**。两者都列入各自 acceptance，避免行为变化后无人修复。

## 9. 已实现 / 未验收的边界

**代码级已实现并自测**（以各工作区 acceptance 为准）：上表 #1-#54 对应的修复与测试；文档工作区只负责本表、README、运维手册与版本证据，不代替代码验收。

**明确未验收**：

- 真实桌面（rc.3）冷启动、Host 激活、模型执行与恢复；rc.1 的历史结论不能外推。
- Desktop profile 的自动安装/卸载；Desktop 由 Electron 拥有，只能用其命令运行时或 Plugin Manager 手工验收。
- 真实 `@deepseek-ai/dsh-user-approval` 的拒绝/取消端到端：宿主已把 `approval` 放进 `inject`、注册 `approval/request` 投影并通过 `ApprovalPort` 抽象调用 `ctx.approval.request`；真实包的 acceptance 用例在 `.research/dsh` 检出存在时通过，2026-11-17 的 ACP stdio 会话也已走通 `session/request_permission` → `allow_once` → 运行完成。仍未覆盖：在 permission 上选拒绝/取消、turn-enclosed 的中断路径、`approval/asked`/`approval/decided` 审计在拒绝分支的字段核对。
- 跨会话 Amend/Fill 的完整 UI 流程（服务端按 cwd 允许，客户端入口仍以当前会话为主）。
- 官方 tool-artifact store 的 retention/记账/读回语义；本地仍用 `~/.dsh/dsh-workflow/artifacts`。
- 真实 Electron 桌面端的视觉、读屏、480px 窄屏与键盘验收。
- 上游 2,148 项全绿（当前 2146/2148，两项 convergence 时间断言失败）。
- 官方 display 通道（create_workflow 图、观察卡、逐字展示载荷）；dsh 的 `tools.register` 没有官方 display 端口，本轮客户端走自己的 RPC 投影。

不得把上述边界之外的里程碑称为“完整复刻”。跨产品调度、历史 `dsh-multiagent` 的 JSON 项目治理，以及像素级复制整个 ZCode 应用壳仍不在已确认范围内。
