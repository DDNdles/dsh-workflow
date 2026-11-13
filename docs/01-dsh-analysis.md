# 本机 dsh 的子智能体与团队

证据编号见 [代码来源](00-sources.md)。对象为本机 `0.2.2-rc.1`，不是网上最新版本的推测。

## 1. 本机存在的几种实现

| 实现 | 所在位置 | 已确认状态 |
| --- | --- | --- |
| 官方 Subagent + spawn/fork | desktop 安装包和基础 bundle | 包含在基础组合中 |
| 官方 Agent Teams | `dsh-experimental-agent-team*` | desktop profile 已选择该 bundle；未做 live 注册检查 |
| 官方 workflow + PTC | `dsh-workflow`、`dsh-workflow-ptc`、`dsh-tool-workflow` | 基础 bundle 包含对应行 |
| 官方 Codex subagent | desktop profile dependency | `0.2.2-rc.1`，已选择 bundle；未执行任务 |
| 旧自定义 Multiagent | web profile `local-plugins/dsh-multiagent` | `0.1.0`，已配置，不能据此判定正在运行 |

`.local/bin/dsh.cmd` 的旧注释写 0.2.0，但实际启动的是当前 desktop 安装包里的 CLI。desktop、web、headless、acp 是不同 profile，不能把 web 中的旧自定义插件当成 desktop 的官方团队实现。

## 2. 子智能体基础设施

### 2.1 核心对象与生命周期

`ctx.subagents` 是具名 provider 注册表和统一生命周期管理器，不是直接调用一次 LLM 的封装。关键调用为：

```text
startActivation({ provider, label, request, signal, delivery })
  -> { childId, messageId?, result, dispose }

request: { parent, prompt, cwd?, agentOptions?, agentPreset?, outputSchema?, maxDepth? }
```

这里的 provider 有两层含义：`spawn`、`fork`、`codex` 是子智能体后端；`request.agentOptions.provider` 是模型提供商。插件界面和配置必须区分两者。

管理器负责 exact live parent 校验、身份占用、容量预留、权限继承、子会话创建、输入投递、结果捕获、父子关系及清理。返回意味着任务已被接纳，不意味着任务已经完成。`signal` 管理发表前的取消，已接受的执行通过返回句柄的 `dispose()` 取消并等待清理。[D01-D03]

`delivery: 'parent'` 将结果作为父智能体通知投递；`delivery: 'caller'` 让程序等待结果并避免重复的父模型通知。官方 workflow 采用 caller 模式。[D02,D10]

### 2.2 Spawn 与 Fork

| 维度 | spawn | fork |
| --- | --- | --- |
| 会话上下文 | 新会话，不带父对话 | 父会话已完成轮次的快照 |
| 当前未完成的父轮次 | 不继承 | 不继承 |
| 工具/权限 | 独立子 scope，继承委托策略 | 独立子 scope，继承委托策略 |
| 独立 preset | 支持 | 拒绝 |
| 用途 | 独立探索、实施、审查 | 需要已有对话背景的后续任务 |

两者默认在同一 Host 进程运行，各自有 Session 和 Agent；会话隔离不等于 OS 进程隔离。子工作目录可独立指定，默认捕获父智能体当前目录，父目录后来改变不回写到子会话。[D01,D03,D04]

fork 复制历史不复制父智能体的完整权限身份。源码中 `prepareContinuable()` 提供历史 seed，而公共管理器继续建立子级元数据和委托权限。

### 2.3 消息与继续执行

直接父子之间可通过 `sendMessage()` 通信；运行中的目标在 step 边界接收 Steer，空闲子会话启动新 turn，已卸载的直接子会话可以冷恢复。浏览器的人类输入另有 Queue/Steer 路径。[D02]

子目录由父 Session 的 `subagentCatalog` projection 重建，浏览历史不应重新启动智能体。普通子智能体的公开通信权限是父子邻接关系，不自动提供任意同级通信。

外部后端一般只执行一次，不支持继续输入和冷恢复。已安装 Codex provider 明确采用独立 app-server、临时 thread、单次 turn，不能假定可直接承担 ZCode 多轮 actor。

### 2.4 容量和深度

包默认 `maxDepth=1`，直接 service caller 和具体 tool 可以覆盖自己的深度策略；`maxActiveSubagents=8` 是 activation tree 共享容量，顶层父智能体不占位。等待、空闲驻留和清理中的 activation 可能继续占位；到上限时拒绝，不负责排队。[D01,D02]

这些是包默认值，不是本轮测得的实际有效配置。Team、原生 workflow 和新插件会共享这套容量，不能只在新插件里设置一个并发数就认为能启动任意多个 actor。

### 2.5 结构化结果的关键边界

`outputSchema` 在本地 activation 上注册 `structured_output` 工具。模型提交时进行 schema 校验并结束 turn；提交成功后，guard 阻止继续调用工具，activation 输入也会关闭。[D02，约 878-970、1590 行]

这适合“一个 activation 返回一个结构化结果”，但 ZCode 是“一个 actor 保留对话，多次 ask，每次有自己的结果类型”。直接复用该参数，会在后续 ask 遇到输入关闭或缺少新 schema 的问题。

适配方案需要在 continuable child 上安装 **ask 作用域的提交工具**，由当前 instance 决定 schema 和结果归属；提交只结束当前 turn，不永久关闭 actor。结果必须在工具成功提交和 turn 收尾后可靠关联，不能只等 `whenIdle()` 或从最终自然语言中截取 JSON。

## 3. 官方智能体团队

### 3.1 数据和权限

Team 在 Subagent 之上增加 Lead、具名 roster、共享任务板和任意成员间消息。roster 与 task 记录在 Lead 的持久化日志中，接收方自己的 inbox 负责已接受消息的恢复。[D05-D07]

只有 Lead 可创建和中断 teammate；任意成员可互相通信并管理任务板。名字永久占用，失败创建也不复用。状态 `inactive` 只表示没有 turn 在执行，不代表任务成功。

任务有依赖、owner、revision、状态和 advisory write scopes。任务更新使用 compare-and-set，旧 revision 不能覆盖新状态；依赖未完成的任务不可 claim。写入域重叠只发警告，不构成文件隔离。[D06]

包默认最多 16 个 teammate、256 个 active task、单消息 65,536 字节、清理超时 5 秒；本机 Team bundle patch 把 `maxMembers` 配成 **8**。实际运行仍受 Subagent activation 容量约束。

### 3.2 九个团队工具

```text
spawn_teammate
send_message
list_agents
wait_agent
interrupt_agent
team_task_create
team_task_list
team_task_get
team_task_update
```

工具注册在每个 Team member 的 `agent.ctx` 下，配套角色和协作提示。`tryMembership()` 会检查 roster 和 subagent descriptor；没有进入 roster 的普通子智能体不会自动成为 teammate。[D06,D07]

### 3.3 Team bundle 做了什么

patch 禁用 `tool-subagent-control`、`tool-subagent`、`tool-subagent-fork` 三行，以免和团队工具重名；插入 Team service、Team tools、Team UI。它没有删除 `ctx.subagents` 或 spawn/fork provider，也没有关闭 workflow。[D08,D18]

因此官方已经支持“Lead 同时拥有 Team 和 workflow 能力”。但 workflow 子会话不在团队 roster，不能直接用 Team 的 `send_message` 当作工作流任务的提交/路由接口。

### 3.4 前端

团队界面通过会话 header slot 显示 roster 和只读任务板，读取 Session projections 和 live status，不自行维护另一份团队状态。可打开 Lead/teammate 会话；任务的创建、认领和修改由工具完成。[D14]

普通 Subagent UI 提供子会话树、右侧栏打开和续聊。它比原生 workflow-run 节点的“仅正在运行成员可点击”更广，后者不能直接满足工作流历史会话跳转需求。[D12,D13]

### 3.5 团队当前不具备的能力

- 不支持团队成员分别绑定不同工作目录；当前是共享 checkout。
- 不提供跨 Host 进程团队协调。
- 不自动回收任务 owner，不因中断而释放任务认领。
- 不提供 ZCode 的 TypeScript site 分析、typed ask、执行 journal、hole、amend、产物系统。
- 不提供通过有限静态图表达完整程序的编排语义。

## 4. dsh 已有 workflow，差在哪里

官方链路为 `dsh-tool-workflow -> ctx.workflowEngine -> dsh-workflow-ptc -> ctx.subagents`。[D09-D11]

脚本是普通 JavaScript body，使用 `agent(prompt, opts)`、`parallel()`、`pipeline()`、`phase()`、`log()`。每次 `agent()` 是一次委托，不是 ZCode 那种持有上下文的 actor handle。

前台 tool 等待完成；后台模式返回 `{ jobId, runId }`，由 `ctx.jobs` 管理取消和完成通知。已有 run/member 展示事件可恢复 UI 历史，**这不等于执行状态可恢复**：没有脚本节点 journal、resume 或 amend。[D11]

PTC 在单独 Node 进程执行脚本，文件策略来自父会话；VM 不等同于 OS 安全边界，受选定 PTC 和 sandbox provider 的实际约束。新插件不能直接另开不受策略管理的 Node 进程来替代这一层。

原生 workflow UI 是可折叠 run/phase/member 树，只显示身份和状态。它没有源码、静态拓扑、完整日志/用量、产物、恢复和修改控制。因此更换 UI 只能补视觉，无法补执行语义。[D12]

## 5. 旧自定义 dsh-multiagent 的价值与限制

web profile 已有 `dsh-multiagent 0.1.0`，提供 JSON 节点工作流、标准目录、CLI/SDK/desktop adapter 等。它与相邻 `Multiagent` 目录的项目说明吻合，但这些历史要求不自动成为本次新增范围。

它的 dsh adapter 使用 `ctx.agents.create()` 建顶层可见会话，`followup()` 派活，再通过 `whenIdle()` 和 snapshot events 取结果。这条调用链没有直接使用官方 Subagent activation 管理，也没有 ZCode 的 typed ask/journal/site 分析。

可参考它已有的配置字段和项目目录约定；不能以“已有 `/workflow`”判定它完成了本次目标。若未来同时安装到同一 profile，`/workflow` command 名称会冲突，应通过显式兼容迁移解决，不能依赖注册顺序覆盖。

## 6. 结论

官方团队可以保留，编排引擎不宜合并成同一个状态机。新 workflow 可以共用 spawn/continuation、会话、权限、模型路由、UI slot 和取消能力；typed ask、journal 和运行界面需要独立实现适配。

本轮确认的是静态可行性和边界。实际服务签名、Client slots、有效配置和并存行为，需要方案确认后在测试 profile 中进行 live inspection 和运行验收。
