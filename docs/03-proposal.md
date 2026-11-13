# 构建方案与实施状态

用户已确认方案 A，并要求以最新开源版 ZCode `3.18.2`（提交 `fec975905a2abd4c07e35c40d51fa097a2258ec9`）为基线。插件仍在实现，未安装或修改任何 dsh profile；“完全一样”须通过功能对照和真实 Host 验收后才能声明。

## 1. 建议选择方案 A

移植 ZCode 3.18.2 的独立 TypeScript 分析器与执行核心，编写 dsh 宿主驱动和原生 UI，保留官方 Agent Teams。较旧的本机 `3.17.2` 只用于兼容差异核查。

| 方案 | 实现方式 | 功能等价前景 | 团队处理 | 主要代价 |
| --- | --- | --- | --- | --- |
| A，推荐 | 移植独立核心，重做宿主和界面适配 | 最接近原始语义，可复用上游契约与测试 | 保留，底层共用 | driver、持久化、确认、模型治理和 UI 仍需实做 |
| B | 扩展 dsh 原生 workflow/PTC | 可以逐项补齐，但需要重写大量语义 | 保留 | typed actor、静态分析、journal、hole、amend 几乎都需新增 |
| C | 将工作流 actor 全部转换为 Team teammate | 需要改变定义，难与原版保持一致 | 深度合并 | owner、消息、生命周期、容量与 journal 相互影响，升级耦合更大 |

方案 A 不是把完整 ZCode 嵌入 dsh，也不是把现有旧 JSON Multiagent 改个名称。独立核心的依赖小，适合固定版本后带入；ZCode 产品层的 driver/store/UI 不能直接作为依赖运行。

```mermaid
flowchart TD
    Lead[主智能体] --> Team[保留官方 Agent Teams]
    Lead --> Command[/workflow 与创作 skill]
    Command --> Core[ZCode 编译分析与执行核心]
    Core <--> Journal[插件持久化 journal]
    Core --> Driver[dsh WorkflowDriver 适配层]
    Team --> Subagent[dsh Subagent 服务]
    Driver --> Subagent
    Subagent --> Sessions[独立 actor 或 teammate 会话]
    Journal --> View[原生时间线与运行侧栏]
    Driver --> View
```

## 2. 团队究竟能否合并

### 2.1 可以直接共用的部分

spawn/fork provider、委托权限、Agent/Session、模型配置、continuation、取消和子会话打开可以共用。官方 Team bundle 本来就保留这些服务供 workflow 使用。

### 2.2 不应直接合并的状态

Team 的持久对象是具名 teammate、消息与任务板；workflow 的持久对象是 run、site、instance、actor、node、event。两者任务结果、所有权和完成判定不同：Team 的 `inactive` 不等于 ask 已提交，任务 `completed` 也不是 journal 的 typed result。

Team 的 peer steer 还会把外部消息插入 actor 对话。如果不将消息和生效位置完整纳入 journal，resume 无法重建同样的执行输入。将 workflow actors 全部加入 roster 也会消耗永久成员名额，循环或扇出容易超过 Team bundle 的 8 人上限。

### 2.3 推荐的共存形态

Lead 同时保留团队工具和 `/workflow`。团队负责开放式协作；workflow 负责已编程的阶段、并发、类型化交付和恢复。workflow actors 有自己的归属，不自动写入团队 roster 或任务板。

若需要一个统一入口，后续可增加只读聚合视图，以来源和 run/team ID 分组。若需要双向任务桥接，再单独定义消息、取消、重试、认领和 journal 规则。以上两项都是扩展范围，默认方案 A 不依赖它们。

## 3. 建议插件结构

以下为拟议目录，尚未创建：

```text
dsh-workflow/
  package.json
  cordis.patch.yml
  src/
    host/               run service、tools、commands、skill provider
    driver/             dsh actor/ask/submit/permission/cancel adapter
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

使用 `dsh.bundle.patch` 声明 Host entries，通过 `./client` 和 `dsh.client` 加载浏览器模块。新增服务拟名 `dynamicWorkflow`，不抢占已有 `ctx.workflowEngine`：原生契约只能由一个 engine 实现，且两者脚本语义不同。

创作 skill 通过 `ctx.skills.register` 或独立 provider 注册，定义与 facade 文本从共同来源生成。`/workflow` 通过 dsh command service 扩展成模型任务；这需要适配 dsh handler 默认不自动产生模型消息的行为。

`CreateWorkflow` 等工具调用同一 Host service；前端停止、恢复、保存、修改等操作走同一服务。纯界面展开无需 agent tool，授权动作保留用户专属入口。

## 4. 核心适配必须解决的问题

### 4.1 多轮 actor 与结果提交

拟采用 dsh continuable child 承载 actor，首次 ask 时惰性创建。每个 actor 同时只有一个 active instance，后续 ask 由引擎 FIFO 派发。

在子 Agent scope 安装插件自有的 `submit_result` 和 `escalate`。schema、runId、actorRef、instanceRef 均由 Host 绑定，模型不能自行指定结果归属。typed submit 必须支持校验失败后修正、成功结束当前 turn、下一 ask 更换 schema，以及同一 actor 混合 typed/untyped ask。

不能把一次 activation 的 `outputSchema` 永久绑定给 actor；不能把 `whenIdle()` 当作某次任务提交的证明。应以提交工具结果、已消费的输入和对应 turn 事件关联。

resume 和 amend 的转录恢复需遵循 dsh 完整轮次、消息与工具结果的边界，不能直接用字符串数量套用 ZCode 的 `messageCount`。这是最需要早期验证的适配点之一。

### 4.2 容量与长寿命会话

ZCode 可有许多 actor，只有一部分 ask 在飞；dsh resident child 可能持续占用 activation slot。仅把 ask 并发设为 8 仍可能因已空闲 actor 占位而拒绝创建第 9 个。

需要明确 idle actor 释放/冷恢复策略，并验证保持会话、重新安装 ask tools 和权限不变。如果现有公共 API 无法支撑，才评估另一个受控的 actor backend；不应绕开容量约束创建无管理的顶层 Agent。

Team 和 workflow 共用容量，满载时应形成可解释的等待/拒绝状态，并能取消；不要无限等待依赖自己占用的 slot。

### 4.3 Journal 与 Session log

ZCode `JournalStorePort` 是同步仓储接口，终态和结果需在同一事务写入。建议使用插件拥有的 SQLite journal，具体文件位置通过 Host 支持的存储/配置路径机制确定。

dsh 普通第三方插件不可随意追加自定义 Session event type；内置 experimental `plugin:` record 也不是稳定的第三方持久化契约。run journal 单独持久化，原生 tool result 留 run ID 锚点；Host 查询和受支持的传输路径供客户端订阅投影。

如果采用异步存储服务，必须专门适配同步 journal 契约，不能在同步方法里 fire-and-forget 写磁盘。重启后从 journal 恢复状态、重建会话绑定并协调重复通知；要测试副作用完成但 journal 尚未提交的崩溃窗口。

### 4.4 子进程与文件权限

独立 runtime 可复用程序执行协议和核心语义，但进程启动应接入 dsh 受管理的执行/sandbox 能力。`process.execPath` 在 Electron 里指向应用 EXE，不能照搬普通 Node spawn 默认值；需要验证 bundled Node 或 Electron-as-Node 的正确启动方式。

保留主分支已修复的 realm 边界，审核 VM 与 Host 的数据通道。VM 的纯脚本环境不能替代 dsh 的文件、进程和网络策略。`world.run`、文件读取和产物打开也必须遵循当前会话的策略。

### 4.5 确认流程

ZCode 的启动图、脚本、Allow/Always allow/Deny/Refine 组成用户确认流程，不等同于一般 tool approval。dsh `userApproval` 在 `never` 策略下会直接拒绝，不能假定其含义等于其他产品的 full access。

需要实现适配过的 workflow 启动确认，并保留 dsh 既有权限约束。已保存工作流由用户明确点击 Run 可作为该次启动动作；模型不得替用户批准。精确规则以基线版本和权限模式测试为准。

### 4.6 模型与请求治理

区分子智能体后端、模型 provider、model 与 reasoningEffort。脚本点名的 model 在启动前解析并冻结绑定，非法模型不应进入执行。

run ask 并发、dsh activation 容量和 provider 请求治理是三件事。要复现 ZCode 的 provider 级自适应行为，需要连接 dsh 可用的模型请求观察/准入接口；若公共扩展点不足，必须报告差异，不能宣称一个 semaphore 已实现完全等价。

### 4.7 dsh 原生前端

移植纯时间线/几何模型，重写与 ZCode store、Intl、RPC 相关的边界，使用 dsh 的 React module table、locale 和主题 tokens。

聊天、确认弹窗、右侧栏和工作流中心通过实际支持的 slots/resources 注册。已找到 `conversation.chat.node` 的官方例子；新插件的 node kind、数据来源和右侧栏注册 API 仍需在测试 Host 做精确 inspection，不能仅凭旧插件示例硬编码。

不能 iframe 整个 ZCode、替换 dsh app root、引入第二份 React，或修改安装包。普通 dsh workflow-run 节点是有限状态树，不能仅靠它的 renderer 补出所有新数据。

### 4.8 旧命令与卸载

desktop 当前没有选择旧 `dsh-multiagent`；web 选择了。安装时检测同 scope `/workflow` 是否已注册，冲突则给出明确来源和迁移选项，不改写用户现有插件或 profile 文件。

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
| 官方 Team 共存 | 已保留 workflow 后端 | 不改 Team，验证容量和作用域 |
| ZCode/Claude/Codex 多产品编排 | 部分外部一次性 provider | 非原版 workflow 必备，单独范围 |

默认保存目录建议为项目 `.dsh/workflows/` 和用户 `~/.dsh/workflows/`，格式保持 `.dwf.ts` 与相同元数据语义。路径适配属于宿主差异；如需要双向读取 `.zcode/workflows/`，提供显式导入/导出，不默认写入 ZCode 目录。

## 6. 确认后的实施顺序

1. 冻结基线、许可证与移植文件清单；在独立测试 profile 检查 Host/Client 实际 API 和 slots。
2. 验证最难接口：多轮 typed actor、idle 容量释放与冷恢复、修改前驱的转录边界、同步 journal、受管子进程。此阶段形成明确可运行证据。
3. 接入完整编译/分析/执行/持久化链路；实现所有 tools、skill、模型路由和通知。
4. 完成确认、时间线、run/actor/脚本步骤侧栏、产物、保存中心和全部操作状态。
5. 进行对照验收，再通过 bundle installer 安装到用户选择的 profile，验证卸载与升级。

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
| 共存 | Team 工具和任务板、原生 workflow、旧 `/workflow` 冲突、卸载无遗留 |

使用同一组确定性 fake driver 测试比较核心行为，真实模型只用于验证 dsh adapter、权限、通知和 UI 链路。上游测试可复用，但不能以“上游测试通过”替代 Host 集成测试。

## 8. 已确认范围与当前进度

已确认组合：**方案 A；ZCode 3.18.2 为基线；保留官方 Team，actor 不自动加入团队；工作流信息结构和交互对齐 ZCode，外部控件适配 dsh。**

已完成实现：上游核心移植、SQLite journal、模型绑定、continuable actor/ask 驱动、动态 typed submit/nudge、Host RPC 与工具、保存定义基础、受管 sandbox subprocess、用户审批边界、工作流中心与原生 Client slots。验证包括本地 96 项测试、上游 2,148 项测试、构建和类型检查。本机已通过 `dsh plugin --profile desktop add file:<workspace>` 安装 `dsh-workflow@0.1.0`；检查确认 profile bundle 栈同时包含 `dsh-workflow` 与官方 Agent Team，安装目录含 Host/Client 入口及 skill。当前未检测到运行中的桌面应用，新 bundle 会在下次启动时加载。桌面 profile 由 Electron 应用管理，CLI 的 `--dump-config` 会拒绝读取该 profile。

仍未完成：连接的 dsh Host 集成测试、真实权限/容量/Team 并行验收、restart resume/amend 的完整对照、全部保存参数控件、ZCode 完整图形时间线细节和所有产物类型、桌面实际渲染验收，以及卸载/升级验证。安装期间 CLI 对 profile 中两个 computer-use 插件报告与当前 dsh 版本不兼容；本次未修改这些插件或豁免设置。不得把当前里程碑称作完整复刻。

跨产品调度、历史 `dsh-multiagent` 的 JSON 项目治理，以及像素级复制整个 ZCode 应用壳仍不在已确认范围内。
