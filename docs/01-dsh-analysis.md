# 本机 dsh 的子智能体、审批与工具面

证据编号见 [代码来源](00-sources.md)。运行对象为本机 dsh `0.2.2-rc.3`（`dsh --version`）；行号引用来自 `.research/dsh/` 的 `0.2.2-rc.1` 提取快照，行为判断已用 rc.3 的 profile 日志与版本核对，static 分析不替代 live 验收。

## 1. 本机存在的几种实现

| 实现 | 所在位置 | 已确认状态 |
| --- | --- | --- |
| 官方 Subagent + spawn/fork | desktop 安装包和基础 bundle | 包含在基础组合中 |
| 官方 Agent Teams | `dsh-experimental-agent-team*` | 包内存在可选 bundle；desktop profile 的 `dsh.profile.bundles`（`~/.dsh/profiles/desktop/package.json:17-37`）**未包含** agent-team；本插件不依赖，未做 live 注册检查 |
| 官方 workflow + PTC | `dsh-workflow`、`dsh-workflow-ptc`、`dsh-tool-workflow` | 基础 bundle 包含对应行 |
| 官方 Codex subagent | desktop profile dependency | `0.2.2-rc.3`，已选择 bundle；未执行任务 |
| 旧自定义 Multiagent | web profile `local-plugins/dsh-multiagent` | `0.1.0`，已配置，不能据此判定正在运行 |

`.local/bin/dsh.cmd` 的旧注释写 0.2.0，但实际启动的是当前 desktop 安装包里的 CLI（`dsh --version` = `0.2.2-rc.3`）。desktop、web、headless、acp 是不同 profile，不能把 web 中的旧自定义插件当成 desktop 的官方团队实现。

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

### 2.3 消息、继续执行与常驻会话

直接父子之间可通过 `sendMessage()` 通信；运行中的目标在 step 边界接收 Steer，空闲子会话启动新 turn，已卸载的直接子会话可以冷恢复。浏览器的人类输入另有 Queue/Steer 路径。[D02]

`sendMessage()` 要求精确邻接的 live sender；只有持有常驻 continuable activation 的发送者才能给直接父级发消息。**向常驻 child 发送消息会复用它的 activation slot（D23）**，不会新建席位；空闲目标启动新 turn。这一点对 workflow actor 很关键：

- 同一个 actor 的第 2..n 次 ask 可能落在同一个常驻 agent 上，宿主不保证每次 `sendMessage()` 都触发 `agent/created`。
- 因此 per-ask 状态（当前 `submit_result` schema、`escalate` 闭包、persona、`turn/end` 监听）不能闭包捕获第一次 ask 的 `AskState`，必须挂到 `actor.current`，工具与监听只安装一次并读当前值。
- 若宿主拒绝复用、每次都创建新 agent，同一套“读 current”的实现仍然成立；测试必须覆盖“不触发 `agent/created` 的连续两次 sendMessage”。

子目录由父 Session 的 `subagentCatalog` projection 重建，浏览历史不应重新启动智能体。普通子智能体的公开通信权限是父子邻接关系，不自动提供任意同级通信。

外部后端一般只执行一次，不支持继续输入和冷恢复。已安装 Codex provider 明确采用独立 app-server、临时 thread、单次 turn，不能假定可直接承担 ZCode 多轮 actor。

### 2.4 容量、等待与释放

包默认 `maxDepth=1`，直接 service caller 和具体 tool 可以覆盖自己的深度策略；`maxActiveSubagents=8` 是 activation tree 共享容量，顶层父智能体不占位。创建与冷恢复在让出前**预留**席位；等待、空闲驻留、未领取输入和清理中的 activation 可能继续占位；**dispose 只有在清理完成后才归还席位**。到上限时以 `ACTIVATION_LIMIT_REACHED` 拒绝，不负责排队。[D01,D02,D22]

这些是包默认值，不是本轮测得的实际有效配置。Team、原生 workflow 和新插件会共享这套容量，不能只在新插件里设置一个并发数就认为能启动任意多个 actor。

对本插件的约束：

- run 结束后必须对每个 actor 的 activation 调用 `dispose()` 并等待（`drained`），否则连续多次 run 会把 8 个席位耗尽。
- 容量拒绝要按 attempt 指数退避（250ms 起、上限 8s），只在首次或 attempt 变化时上报 `waiting({cause:'slot'})`，避免每个 250ms 循环都写一条 `node-waiting`。
- 不能把固定 8 当成 run 并发上界；run 的默认并发由 CPU 推导（见 [ZCode 分析](02-zcode-analysis.md)），席位不足是宿主容量问题，应表现为可解释的等待/拒绝，而不是工作流逻辑失败。

### 2.5 结构化结果的关键边界

`outputSchema` 在本地 activation 上注册 `structured_output` 工具。模型提交时进行 schema 校验并结束 turn；提交成功后，guard 阻止继续调用工具，activation 输入也会关闭。[D02，约 878-970、1590 行]

这适合“一个 activation 返回一个结构化结果”，但 ZCode 是“一个 actor 保留对话，多次 ask，每次有自己的结果类型”。直接复用该参数，会在后续 ask 遇到输入关闭或缺少新 schema 的问题。

适配方案需要在 continuable child 上安装 **ask 作用域的提交工具**，由当前 instance 决定 schema 和结果归属；提交只结束当前 turn，不永久关闭 actor。结果必须在工具成功提交和 turn 收尾后可靠关联，不能只等 `whenIdle()` 或从最终自然语言中截取 JSON。

### 2.6 审批服务（approval）

dsh 的审批是一个独立 Cordis 服务，服务名 `approval`，由 `dsh-user-approval` 提供；工具要使用它必须把 `approval` 放进 `inject`。公开面是 `ctx.approval`：[D19,D20]

```text
request({ agent, toolName, callId?, reason?, signal })
  -> 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
```

硬约束（`dsh-user-approval/lib/index.js:153-168`、README:53）：

- **必须在 open turn 内调用**。空闲或 turn 之外调用会在写审计前抛错，因为 `approval/asked` + `approval/decided` 必须是 turn 封闭的一对。
- 只有四种 outcome；`allowed-once` 是**唯一**授权，没有 `allow-always`、没有规则存储、没有撤销/授权库。
- 没有 answerer 或 answerer 抛错时返回 `unavailable`（fail closed），服务本身从不弹窗。
- `signal` 取消后请求结算为 `cancelled`，迟到的回答被丢弃。
- 每次请求写 `approval/asked` 与 `approval/decided` 两条 log-only 审计事件。

对 workflow 的含义：

- Create/Amend/Fill/Save 的确认不能只存在插件内存里；有 `ctx.approval` 时必须走 `approval.request`，否则 headless/acp/无面板会话只能等工具超时，且没有 dsh 审计。
- `ctx.approval` 没有“本会话始终允许”。ZCode 的 `allowAlways:"session"` 是插件在 dsh 之上的本地策略：`ApprovalPort` 在官方四值之外增加本地 `allowed-session` 结果，或由 `approval/request` 监听器在 UI 返回 `decision:"session"` 时写入 `sessionAllowed`；它只影响 Create/Amend/Fill，不影响 Save。
- 审批载荷要带 `operation` 与 `allowAlways`（`"session"` 或 `false`），确认窗据此决定是否显示 “Always allow”；Save 恒为 `false`，客户端必须隐藏该按钮。
- UI RPC 的 approve 经常在 turn 之外调用，**不能**直接调 `approval.request`（会抛 open-turn 错误）；UI 来源走插件自己的 approvals Map，工具来源优先走 `ctx.approval`。
- 审批卡只是 answerer 的一种呈现；插件应注册 `approval/request` 监听，只处理 `WORKFLOW_TOOL_NAMES`，有订阅者时投影到 WorkflowCenter 并等待 approve，无订阅者时 `next()`。

本插件的抽象是：

```text
ApprovalPort = {
  available(): boolean
  request(req: { agent, toolName, callId?, reason?, signal })
    : Promise<'allowed-once' | 'allowed-session' | 'rejected' | 'cancelled' | 'unavailable'>
}
```

适配器把官方 `allowed-once` 原样映射；`allowed-session` 是插件层扩展，不会写进 dsh 的 outcome 词汇。

### 2.7 工具注册、作用域与 restrict

`ctx.tools.register(definition, options)` 在调用者 agent scope 注册工具；scoped 工具遮蔽全局，同层重名与保留名 `run_code` 会失败。`ctx.tools.restrict(filter)` 只作用于调用者 agent scope：[D21]

```text
restrict({ allow?: string[], deny?: string[] }): () => void
```

- 没有 scoped context（`agent.ctx`）时抛错：全局 restriction 会遮蔽所有 agent。
- 空过滤器（`{}`、`allow: []` 且 `deny: []`）抛错，避免“配置物化成空”静默放行。
- `run_code` 等保留 transport 名不能出现在 allow/deny。
- **未知全局工具名抛错**；已知集合来自 `this.view(scope).restrictableNames`（`dsh-tools/lib/index.js:453-467,488-506`）。

对 workflow actor 的含义：

- `deny` 列表必须先按当前 scope 的 `restrictableNames` 过滤，再传给 `restrict`；否则 profile 没装 Agent Team/某些工具时，`spawn_teammate`、`schedule_create` 这类名字会让整个 restrict 抛错，Cordis 只把异步监听异常记日志，actor 因此缺少 `submit_result`/`escalate`。
- 只在工具存在时才加入 deny；大小写与真实注册名一致：dsh 的交互工具是 `ask_user_question`（不是 `AskUserQuestion`），子代理工具名是 `subagent`。
- workflow 子代理的完整 deny 集合至少覆盖：`subagent`、`ask_user_question`、`CreateWorkflow`、`AmendWorkflow`、`FillWorkflowHole`、`SaveWorkflow`、`EvalWorkflowSnippet`、`ResumeWorkflowRun`、`ResolveWorkflowQuestion`、`GetWorkflowRun`、`ListWorkflowRuns`、`EnterPlanMode`、`ExitPlanMode`、`ReadTopicResource`（后三个存在才加）。
- 每个 agent 的 ctx 只安装一次工具与 guard；schema 变化时先 dispose 旧 registration 再注册，无法重注册时退回 generic schema，而不是丢失 `submit_result`/`escalate`。
- 安装 `submit_result`/`escalate` 的外层要有 try/catch，失败时走 `sink.askFailed`，不要留下一个没有提交工具的 ask。

`tools.register` 的同名冲突也是 `/workflow` command 之外的另一处闸门；`ctx.commands.find?.(undefined,'workflow')` 用于检测 command 冲突（`dsh-commands/lib/index.js:266-270` 同名插入抛错）。

## 3. 官方智能体团队

### 3.1 数据和权限

Team 在 Subagent 之上增加 Lead、具名 roster、共享任务板和任意成员间消息。roster 与 task 记录在 Lead 的持久化日志中，接收方自己的 inbox 负责已接受消息的恢复。[D05-D07]

只有 Lead 可创建和中断 teammate；任意成员可互相通信并管理任务板。名字永久占用，失败创建也不复用。状态 `inactive` 只表示没有 turn 在执行，不代表任务成功。

任务有依赖、owner、revision、状态和 advisory write scopes。任务更新使用 compare-and-set，旧 revision 不能覆盖新状态；依赖未完成的任务不可 claim。写入域重叠只发警告，不构成文件隔离。[D06]

包默认最多 16 个 teammate、256 个 active task、单消息 65,536 字节、清理超时 5 秒；Team bundle patch 把 `maxMembers` 配成 **8**。实际运行仍受 Subagent activation 容量约束。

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

**本机 desktop profile 没有选中这个 bundle**（bundle 列表里没有 agent-team 项），所以上述 Team service/tools/UI 在当前桌面里不存在。本插件不依赖 Team，也不声称“保留官方 Agent Team”；如果用户在其他 profile 里自行挂载 Team，两者共享 `ctx.subagents` 的 8 个 activation 席位，workflow actor 也不会写入 Team roster。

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

本轮的三个硬边界是：审批必须接 `ctx.approval`（open turn、只给 `allowed-once`、无 allow-always）；actor 工具面必须按 `restrictableNames` 过滤后 restrict；activation 容量必须显式释放并处理 `ACTIVATION_LIMIT_REACHED`。静态分析确认的是可行性与边界；真实服务签名、有效配置和并存行为仍需在 rc.3 桌面做 live inspection 与运行验收。

## 7. 写进设计约束的本机事实

以下限制不是实现细节，而是方案的前提；任何“等价”声明都必须先满足或显式降级这些约束。

| 事实 | 证据 | 设计约束 |
| --- | --- | --- |
| `ctx.approval.request` 是 turn-enclosed，只返回 `allowed-once` / `rejected` / `cancelled` / `unavailable`，没有 allow-always 或规则库 | `dsh-user-approval/lib/index.js:153-168`、`README.md:53,164-167` [D19,D20] | 模型工具（含 `EvalWorkflowSnippet`）以 `{origin:'tool',toolName,toolCallId}` 走 `ctx.approval.request`；UI RPC 在 turn 外调用，走插件自己的 approvals Map；会话级允许是插件本地策略，键为 `${owner}:${operation}`，`presentApprovalRequest` 只向 dsh 返回四种官方 outcome，`allowed-session` 绝不交给 dsh；无 answerer 时 fail closed。 |
| activation 容量默认 8，创建/冷恢复先预留，dispose 清理完才释放，到上限直接拒绝、不排队 | `dsh-subagent/README.md:53-57` [D22] | run 结束必须对每个 actor `dispose()` 并等待 `drained`；容量拒绝按 attempt 指数退避（250ms→8s），只在首次/变化时上报 `waiting({cause:'slot'})`；不能把 8 当成 run 并发上界，默认并发由 CPU 推导为 4..16。 |
| `sidebar.right.pane.tab` 的 navigation params 不是持久 layout state；slot 只给 hookContext，不注入 sessionId | `dsh-client-ui-sidebar-right/README.md:76`、`lib/client.js:1596` | run tab 身份不能只靠 params；客户端用模块级映射/Store 记住最近一次 `(sessionId, runId)`，params 缺失时回退，并在空态提供“从工作流中心打开”的入口。 |
| dsh 没有官方 display/TUI payload 端口 | `ctx.tools.register` 只有 execute 钩子；`dsh-client-ui-workflow-run` 只提供有限状态树 [D12] | 客户端以 slots + `WorkflowRpcService` 投影本地等价物（时间线、审批卡、产物看板、转录）；图只传 bounded display payload，不宣称与 ZCode React/TUI 组件逐字一致。 |
| dsh 没有官方 tool-artifact store 端口 | 插件侧无对应 service；artifact 只有本地文件与 journal 元数据 | 产物落在 `~/.dsh/dsh-workflow/artifacts/<sha256>.<ext>`，内容型产物走 `artifact` RPC 的字节，chart/table/metrics/board 走节点 `result.spec` + `reports`；retention/记账/读回语义不声称与 ZCode 官方 store 等价。 |
| 真实 `@deepseek-ai/dsh-user-approval` 的 headless/acp 端到端尚未验收 | 该包不在仓库依赖中；现有 `tests/approval.test.ts`、`tests/host.test.ts` 用 fake `ApprovalPort`/最小 Context，`tests/acceptance.test.ts` 对真实包显式 `it.skip` | 只能声明“插件侧审批契约通过”；真实 answerer、audit（`approval/asked`/`approval/decided`）与 fail-closed 行为留给安装该包的 Host 集成验收。 |
