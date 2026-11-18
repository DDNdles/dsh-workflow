# dsh-workflow 官方能力补全验收报告

- 报告日期：2026-11-17
- 运行标识：`dwfrun-7822e897-3ddd-4612-bff8-170f2ae0ce1a`
- 范围：本仓库工作区（`src/`、`tests/`、`scripts/`、`specs/`、`docs/`、`locale/`、打包清单）；不含对 `vendor/` 与 `.research/` 的修改

## 0. 阅读前须知：基线、口径与证据来源

### 0.1 基线版本

本报告里“官方行为”有两层参照，必须分开看：

| 参照 | 版本 / 提交 | 证据 |
| --- | --- | --- |
| ZCode 官方契约与 handler | ZCode `3.18.2`，提交 `fec975905a2abd4c07e35c40d51fa097a2258ec9` | `README.md:3`；本报告引用的 `.research/ZCode/...` 行号固定在这个快照上 |
| dsh 实际运行版本 | `0.2.2-rc.3` | `README.md:11`、`docs/00-sources.md:9-10`（`dsh --version`、Desktop `package.json`、profile 日志） |
| dsh 源码提取快照 | `0.2.2-rc.1` | `docs/00-sources.md:11`；`.research/dsh` 采集于 2026-11-13 |
| 插件兼容范围 | `engines.dsh: ">=0.2.2-rc.1 <0.3.0"` | `package.json`；peer 为 `>=0.2.2-rc.1 <0.3.0`，devDependencies 固定 rc.1；这是兼容窗口下界与测试固定版本，不是“官方行为基于 rc.1” |

因此：

- 官方功能对照（Create/Amend/Fill/Get/List/Save/Eval/审批/客户端）以 **ZCode 3.18.2** 的契约与 handler 为准。
- dsh 宿主约束（approval turn-enclosed、activation 8、sidebar params、无 display/TUI 等）来自本仓库对 `.research/dsh` 的分析文档（rc.1 快照）与 rc.3 运行文档；其中“无 display/TUI”“8 种 locale”两条前提未在本会话独立复核 dsh 源码，按本仓库分析结论看待（见 §2 附注 2）。`research/source-lock.json` 仍写 rc.1，是已知待刷新项（见 §5.2）。
- 本报告没有在 `.research/ZCode` 内重新校验 commit；commit 来自 `README.md:3` 的记录。

### 0.2 状态标签口径

§2 的矩阵有五个列：功能 / 官方行为 / 本次状态 / 真实验收 / 证据文件。

- **本次状态**只评“代码与契约覆盖”，不把“真机未跑”混进来：
  - **已补齐**：官方行为已在代码中实现，且有本地测试或契约快照覆盖；已知差异仅为不改变主路径语义的提示、同一集合内的展示排序或未使用的可选字段，并已列入 §5.2。
  - **部分**：官方行为存在缺失或语义偏差（包括 schema 收窄、字节语义、字段缺失、排序影响分页/截断返回的集合或时间戳语义、错误提示不点名等）。
  - **未覆盖**：没有实现。
  - **不适用**：宿主没有对应通道，或产品决定不做。
- **真实验收**单独一列：本地测试、真实 dsh 校验器、真实 dsh `ctx.approval`、Desktop/Electron、未验收。这样“本地测试全绿”与“真机没跑”不会挤进同一个标签。
- 这也是为什么 `GetWorkflowRun`（artifact 现已按 `primary` 置顶排序）、`ListWorkflowRuns`、`FillWorkflowHole` 与 `EvalWorkflowSnippet` 可按对应口径评估：差异数量和性质不同，不用同一把尺子混为一谈。

### 0.3 测试计数口径

- `node scripts/verify.mjs` 跑 **21 个测试文件**，其中包含 `tests/parity.test.ts`。
- 2026-11-18 最新复核合计 **524 passed + 0 skipped = 524 项**；**524 已经包含 parity 的 24 项**，不能再把 24 加上去（快照 `specs/parity.json`: `3cc8ddc3ab3f` / `6003 bytes`）。
- `node scripts/check-parity.mjs` 会单独再跑一次 `tests/parity.test.ts`（24 项），这是重复运行，不是额外测试。
- 全仓唯一测试总数是 **524 项（524 passed，0 skipped）**；上游 vendor 套件是另一套，**2,148 项（2,147 passed + 1 failed）**，不与 524 相加。
- 计数演进：初版 `467 + 1 skipped` → `474 + 0`（2026-11-17 真实审批与安全加固轮）→ `486 + 0`（Desktop GUI 轮）→ `499 + 0`（Web/ACP 轮）→ `505 + 0`（Desktop 冷态复测轮）→ `513 + 0`（2026-11-18 Web GUI 三轮实测 §4.10）→ **524 + 0**（2026-11-18 ZCode `3.18.2` 结构化通知 / 工具语义对齐 / 8 种 UI locale / 真实 `ApprovalService` reject+cancel 验收轮，§4.11）。

### 0.4 文件计数口径

本报告写入前执行 `git status --porcelain` 与 `git diff --stat`，当时是：

- **33 个已修改的已跟踪文件**（`M`）；
- **41 个未跟踪新文件**（`??`）；
- 合计 **74 项**。

补充说明：

- `docs/04-operations.md` 是**新增文件**（`??`），不是既有文件修改。
- `specs/parity.json`、`tsconfig.test.json`、`scripts/*.mjs`（五个新脚本）、`src/host/service-api.ts` 等也是新增文件。
- `.dsh/skills/dynamic-workflows/SKILL.md` 的删除**不计入 74 项**：该路径从未被 git 跟踪，`git status` 看不到；只能确认当前工作区不存在 `.dsh` 目录。
- 本报告文件本身是写入后新增的，不计入 74 项。
- `tests/runtime.test.ts`、`src/client/locale.ts`、`tests/mocks/dsh-subagent.ts` 是已跟踪且本轮未改的文件，不在改动清单里。

### 0.5 时间窗口

§4 的四条命令是同一个会话里顺序执行的，时间戳来自各自日志：

| 命令 | 日志起点 | 日志终点 | 说明 |
| --- | --- | --- | --- |
| `node scripts/check-parity.mjs` | 02:21:52 | 02:21:55 | 3.13s |
| `node scripts/verify.mjs` | 02:22:22 | 02:23:26 | 56.38s test 步 + 3.09s parity 步 |
| `node scripts/test-upstream.mjs` | 02:23:34 | 02:24:53 | 78.75s |
| `node scripts/install-profile.mjs --context` | 02:25:19 | 02:25:24 | 4.89s test 步；build/pack 在其前，日志起点是 test 步 |

所以“02:21–02:25”是**本次复跑的执行窗口**。§4.3 提到的另一次上游运行（11,319ms / 13,385ms）是任务提供的验证轮次记录，**不在这个窗口内，也没有在本会话复跑**。

### 0.6 证据来源

- 施工结果、独立复核、验证轮次数字来自本任务提供的数据。
- §4 的退出码、测试计数、时间戳、`129` 个 `.d.ts` 的统计来自本报告撰写会话实际执行的命令（见 §4）。
- §5.2 的每一行都标注“确认方式”：本次复读代码 / 本次实测 / 沿用独立复核的官方源码引用（未逐行复跑）。
- “三处独立复核确认的问题”指任务数据里 `已确认并修复的问题` 列出的三项；不是本报告作者另做了一次外部审计。

## 1. 结论

**仓库最终验证通过（`node scripts/verify.mjs` exit 0）；上游套件仍有 2 项时间断言失败（任务数据称“基线失败”，本报告没有通过基线可证明其历史性，见 §4.3）。** 本报告撰写会话于 2026-11-17 02:21–02:25 实际执行了以下命令：

| 命令 | 退出码 | 关键结果 |
| --- | --- | --- |
| `node scripts/verify.mjs` | 0 | build / typecheck / typecheck:tests / test / check:parity 全链通过；21 个测试文件，**524 passed + 0 skipped**（2026-11-18 最新复核；快照 `3cc8ddc3ab3f` / `6003 bytes`）；parity 24 passed；末行 `verify: all checks passed` |
| `node scripts/check-parity.mjs` | 0 | `tests/parity.test.ts` 24 passed；`契约快照通过：specs/parity.json (3cc8ddc3ab3f, 6003 bytes)` |
| `node scripts/install-profile.mjs --context` | 0 | build + `npm pack` 产出 `dsh-workflow-0.1.0.tgz`；`tests/install-context.test.ts` 10 passed（含 8 套 locale 与零 `.map`/`sourceMappingURL` 校验）；`上下文安装校验通过` |
| `node scripts/test-upstream.mjs` | **1** | 上游 56 个测试文件：55 passed / 1 failed；2,148 项：2,147 passed / 1 failed。失败是 `convergence.test.ts` 的一条 10,000ms 时间断言（本次 14,600ms） |
| `dsh plugin --profile dwfverify add <tarball>`（真实 dsh 0.2.2-rc.3，scratch profile） | 0 | pnpm 安装 `dsh-workflow 0.1.0`；profile 依赖与 `dsh.profile.bundles` 均包含 `dsh-workflow`；`--dump-config` 末尾出现 `# == dsh-workflow` / `- id: dsh-workflow` |
| `dsh --profile dwfverify --approval-policy never "…GetWorkflowRun…"`（真实 headless 运行时） | 0 | 插件在真实 dsh 运行时激活，`GetWorkflowRun` 被真实调用并返回 `Workflow run nonexistent-run was not found` |
| `node scripts/verify-profile.mjs --profile desktop` | **1 → 0** | 02:2x 时 Desktop profile 是 Electron 托管的开发态 `file:` 安装（`dist` 与工作区**硬链接**、`package.json`/locale 旧副本），清单校验如实失败。16:0x 用 `resources/runtime/cli/bin/dsh.cmd plugin --profile desktop add <tarball>`（Desktop 自带命令运行时，带 `manageDesktopProfile`）重装后，同一命令 **exit 0**：`profile desktop 清单检查通过` |

**这次到底补齐了什么（按矩阵计数，含 2026-11-18 ZCode 深度对齐轮 §4.11）**

- 10 个模型面工具都已接线并有本地测试覆盖。按最新对齐状态看：`GetWorkflowRun`、`ListWorkflowRuns`、`ResumeWorkflowRun`、`ResolveWorkflowQuestion`、`ListSavedWorkflows`、`EvalWorkflowSnippet` 达到“已补齐”；`CreateWorkflow`（仅 `saved.path` schema 收窄与有意工作区 realpath 安全加固）、`AmendWorkflow`（仅离线同会话条件免问；live retune 已对齐 ZCode `3.18.2`）、`FillWorkflowHole`（已恢复逐字节读取与 `workflow_fill_file_unreadable`，仅保留工作区 realpath 加固）、`SaveWorkflow`（schema 收窄与 realpath 加固）仍按“部分（安全/契约有意边界）”标注。
- 审批接线在插件侧已实现并覆盖全结果分支：模型工具 `origin:'tool'` + `toolName/callId`、UI `origin:'ui'`、`hostPending`、向 dsh 回四值、会话键 `${owner}:${operation}`。真实 `ApprovalService` 现已覆盖 `allowed-once`、Save 审批、`rejected` 与 `cancelled` fail-closed 验收（`tests/acceptance.test.ts`）；live ACP 端到端实跑覆盖 stdio `allow_once`（§4.9），live ACP reject/cancel 传输层与 HTTP MCP 仍标注未实地实跑。
- `ApprovalView`、`UiSnapshot`/`UiHole`/`scriptText`、21 个命名 RPC 端点、客户端本地实现（含全部 **8 种 UI locale**：`de`/`en`/`es`/`fr`/`ja`/`pt`/`ru`/`zh`）、World、Journal（含 `time_created`/`time_updated` 自动迁移与刷新）及结构化 XML 通知（`<task-notification>` / `<workflow-hole>` / `<workflow-escalation>` / `<workflow-stall>`，`120,000` 字符预算并抑制 `superseded`）均达到“已补齐”。
- Driver 主路径与 `escalate` 可选 `context` 字段已全链路打通（tool schema → `DshDriver` → `WorkflowService.escalate` → `QuestionRecord` → 快照与 `<workflow-escalation>`），矩阵“Driver”升为“已补齐”。
- 打包/安装脚本与 peer 矩阵已落地，`.d.ts` `sourceMappingURL` 已在构建后彻底剥离并由 `tests/install-context.test.ts` 扫描整个 tarball 验证。
- 三处独立复核确认的问题已按根因修复（来源：任务数据的 `已确认并修复的问题`；本报告通过读代码和 `verify.mjs` 的测试步复核）。这里的“独立复核”指任务数据里的复核记录，不是本报告作者另做的一次外部审计；三处对应任务数据 `已确认并修复的问题` 的三项：
  1. `SavedWorkflows.save` 在 `mkdir` 前复核最近已存在祖先、写盘前复核目录 realpath、写盘后复核目标 realpath，软链目录不再能把文件写到工作区外（`src/host/saved.ts:150-195`；新增 junction 测试）。
  2. `GetWorkflowRun` 输出 schema 删除顶层 `spentTokens` 的 required 与 property，总用量只经 `usage.spentTokens` 暴露；新增真实 dsh `validateJsonSchemaValue` 校验 `toolSnapshot` 的测试（`src/host/tool-contracts.ts:299-320`、`tests/snapshot.test.ts:138`）。
  3. Save 审批的 `shadowing` 改为官方枚举 `hides_global / hidden_by_project`，同步 `saved.plan`、`ApprovalView`、审批卡文案、locale 与 parity 断言（`src/host/saved.ts:18-25,138-153`、`src/client/approval.tsx:71-74`、`locale/en.json:33`、`locale/zh.json:33`）。

**能不能据此发布？**

不能仅凭本报告宣布可发布。本报告能证明“本地构建、类型检查、524 项仓库测试、契约快照、最小 dsh 上下文安装校验、真实 `ApprovalService`（含 allow/reject/cancel）、scratch profile 安装、Desktop GUI 主链路、Web GUI 多版本产物/跨会话恢复/8 套 locale/420px 窄屏/技能加载、ACP stdio `allow_once`、真实 `@vscode/ripgrep`、真实 journal 备份恢复，以及 Desktop tarball 重装”通过；仍不能证明多进程 journal 协调、Desktop Electron 下真实 Narrator ETW 朗读捕获、live ACP 拒绝/取消传输与 HTTP 变体、以及上游 `convergence.test.ts` 本机 10s 计时稳定。是否发布由维护者决定，本报告不代替发布评审。

**必须同时看到的边界**

- 真实 `@deepseek-ai/dsh-user-approval` 的 `ctx.approval` waterfall/audit **已在本机验收**：从检出的 dsh 源码按 file URL 加载真实包，`ApprovalService` 在真实 Cordis Context 里完成 `approval/asked → approval/decided`；插件的 Save 审批也走同一条真实 waterfall（§4.6）。该包仍不在仓库依赖里，源码缺席时用例显式 skip。
- Desktop/Electron 的**完整 GUI 链路已验收**（§4.7）：插件在“已安装插件”里启用、`CreateWorkflow` 的原生审批卡里出现插件富详情（阶段/步骤/留白/模型/并发控件）、“应用调整”暂存后原生“允许一次”生效、真实 provider（`magpie/group/deepseek-v4.1-flash`）子代理执行完成并回报结果、`FillWorkflowHole` 恢复分支、`AmendWorkflow` 从缓存接续（`resumedFrom`）、GUI 的停止与恢复、Markdown 产物卡片内联正文、运行详情/时间线/源码/已保存均实际渲染。Desktop profile 已用 `resources/runtime/cli/bin/dsh.cmd` 从 tarball 重装，`verify-profile --profile desktop` 通过。跨会话/刷新恢复、窄屏键盘与读屏语义已由 §4.9 的真实 Web GUI 验收；Desktop 上真实 Narrator 朗读仍未操作。
- 真实 profile 的 `--profile <name>` 安装**已在一个 scratch profile 上执行**（真实 dsh CLI + pnpm，`--dump-config` 通过），随后删除；用户现有 profile 未被修改。`--uninstall` 仍未执行。
- Desktop profile 已从旧的**开发态 `file:` 安装**改为 **tarball 安装**（`resources/runtime/cli/bin/dsh.cmd plugin --profile desktop add <tarball>`；`dist` 不再与工作区硬链接，`package.json`/locale 为新副本），`node scripts/verify-profile.mjs --profile desktop` 通过。普通 CLI 仍拒绝该 profile（`error: profile "desktop" is managed exclusively by the Electron application`），只有 Desktop 自带命令运行时带 `manageDesktopProfile`。同路径 tarball 不会触发 pnpm 重新解析，重建后要换文件名。详见 §4.6 与 [运维手册](04-operations.md) §3。
- 仍存在若干有意保留的本地差异与未验收外围项，见 §5.2；草稿写盘包含检查、UI approve 悬挂、hostPending FIFO、`.d.ts` sourceMappingURL 与 §4.11 的 P1/P2 对齐项均已修复并加了回归测试。

## 2. 官方功能对照矩阵

状态口径见 §0.2。`真实验收`列说明该能力是否在真实宿主里跑过；它与“本次状态”分开，避免把“本地测试通过”和“真机没跑”混成一个标签。

| 功能 | 官方行为 | 本次状态（代码/契约） | 真实验收 | 证据文件 |
| --- | --- | --- | --- | --- |
| 模型面工具集合 | 10 个工具；`StopWorkflowRun` / `GetWorkflowRunRoster` 只在 UI 面 | 已补齐（10 个均已接线） | 本地测试 | `src/host/tool-contracts.ts:11-22`、`src/host/index.ts`、`tests/tools.test.ts`、`tests/acceptance.test.ts` |
| CreateWorkflow | 输出 `{ok,diagnostics,response}`；后台启动加 `status:'backgrounded'` 与 `backgroundTaskId`；成功带 `causalityGraph`；path 编译失败点名文件与坐标；不在输出里新增 `scriptPath` | 部分（仅 `saved.path` schema 收窄与工作区 `realpath` 有意加固两项边界；`path` 编译失败已点名文件名与 `path:L:C`） | 本地测试 | `src/host/service.ts`、`src/host/service-helpers.ts`（`compileFailureResponse`）、`src/host/tool-contracts.ts`、`tests/service.test.ts`、`tests/acceptance.test.ts` |
| AmendWorkflow | `max_concurrency` / `subagent_model` 三态；仅在两项均未传时检查 `script_unchanged`；省略 path 先校验旧文件字节未变再沿用；live retune 无审批且已结算非拥有/用户停止 run 拒为 `workflow_run_settled`；官方离线 `alwaysAsk` | 部分（离线同会话满足条件时免问，与官方 `alwaysAsk` 不同；`script_unchanged` 条件、旧 `scriptPath` 复核及 live `workflow_run_settled` 已对齐） | 本地测试 | `src/host/service.ts`、`tests/service.test.ts`、`tests/integration.test.ts`；官方 `amend-workflow-source.ts`、`amend-workflow.ts`、`amend-workflow-permission.test.ts:1436` |
| FillWorkflowHole | `{run_id,hole_id,script?,path?}`；`hole_id` 是站点 id；同一 run 的 fill 串行；返回 `fill` 与 `causalityGraph`；`path` 按 UTF-8 原样读取、空文件报 `workflow_fill_file_unreadable` | 部分（已改为 `readFillScriptFile` 原样读取不剥 `/* zcode-workflow` 块并拒绝空文件；仅保留工作区 `realpath` 有意加固） | 本地测试 | `src/host/service.ts`、`src/host/drafts.ts`（`readFillScriptFile`）、`tests/service.test.ts`；官方 `fill-workflow-hole-resolve.ts` |
| GetWorkflowRun | 官方字段投影；总用量只在 `usage.spentTokens`；hole 为 strict 字段；artifacts 按 `primary` 置顶排序；400,000 字节预算 | 已补齐（`primaryFirstArtifacts` 已置顶 `primary` 产物） | 本地测试 + 真实 dsh `validateJsonSchemaValue` | `src/host/snapshot.ts`、`src/host/notifications.ts`、`src/host/tool-contracts.ts`、`tests/snapshot.test.ts` |
| ListWorkflowRuns | 按项目 cwd 列跨会话 run；`limit` 1..50 默认 20；`statuses` 可选；`truncated`；按 `time_updated DESC, rowid DESC` 排序 | 已补齐（`runs` 表自动迁移 `time_created`/`time_updated` 并在状态/用量/脚本/事件写入时刷新） | 本地测试 | `src/journal/sqlite.ts`、`src/host/service.ts`、`tests/journal.test.ts`、`tests/service.test.ts` |
| ResumeWorkflowRun | 拒绝 superseded；不弹审批；返回 `backgrounded` | 已补齐 | 本地测试 | `src/host/service.ts`、`tests/approval.test.ts`、`tests/integration.test.ts` |
| ResolveWorkflowQuestion | 按 qid 跨会话回复；返回 `{ok,qid,response}`；只有 `live` 问题可答 | 已补齐 | 本地测试 | `src/host/service.ts`、`tests/service.test.ts`、`tests/client.test.ts` |
| ListSavedWorkflows | 项目/全局两档；不可读文件进 `invalid`；`shadowed` 只给 UI | 已补齐 | 本地测试 | `src/host/saved.ts:100-130`、`tests/saved.test.ts` |
| SaveWorkflow | `scope` 必填；`script / script_path` 恰好一个；内联 sentinel 返回 400；`shadowing` 为官方枚举；保存路径做包含检查 | 部分（模型面 schema 比官方窄；`overwrite/shadowing` 由 `plan()` 派生，不由模型传） | 本地测试 | `src/host/saved.ts:18-25,138-195`、`src/host/tool-contracts.ts:555-580`；官方 `.research/ZCode/apps/zcode-cli/packages/contracts/src/tools/save-workflow.ts:90-101` |
| EvalWorkflowSnippet | `code / path` 恰好一个；拒绝空串及非整数或越界 `timeoutMs`（1000..600000）；logs 上限 100×2048；返回值 >256KiB 判失败 | 已补齐（`validateEvalInput` 在 `validateToolInput` 与 `service.snippet` 两层均按官方拒绝） | 本地测试 | `src/host/service-helpers.ts`、`src/host/index.ts`、`src/host/service.ts`、`tests/host.test.ts`、`tests/service.test.ts` |
| 审批策略 | Create 必问且 `allowAlways:'session'`；Save 必问且 `allowAlways:false`；Fill 条件免问；Amend 官方离线 `alwaysAsk` / live `max_concurrency` 热调免审批并在已结算竞态拒非拥有/用户停止 run；Resume/retune/answer 不问；Eval 仅 `compileOk && hasWorldRun` 问一次 | 部分（仅离线同会话 `AmendWorkflow` 满足条件时免问，其余路径已对齐官方） | 本地测试（fake `ApprovalPort` + 真实 `ApprovalService`） | `src/host/approval-policy.ts`、`src/host/service.ts`、`tests/approval.test.ts`、`tests/service.test.ts` |
| 审批桥 | 模型工具 `origin:'tool'` + `toolName/callId`；UI `origin:'ui'`；`hostPending`；向 dsh 回四值；会话键 `${owner}:${operation}` | 已补齐（覆盖真实 `ApprovalService` `allowed-once` / `rejected` / `cancelled`） | 真实 dsh `ApprovalService` waterfall/audit（allow/reject/cancel）与插件 Save 审批 | `src/host/service-api.ts`、`src/host/service.ts`、`src/host/index.ts`、`tests/approval.test.ts`、`tests/acceptance.test.ts` |
| ApprovalView / 审批卡 | `adjustable_settings` 按操作生成；Save 载荷带 `path/overwrite/shadowing`；只有可调且值变化才发 adjustment；聊天卡通过 `conversation.approval.detail` 子槽投影插件富详情 | 已补齐 | 本地测试 + §4.8 真机 GUI 验收（富详情、并发调整暂存后生效） | `src/host/service-api.ts:206-216`、`src/client/approval.tsx`（`ApprovalCard`/`ApprovalDetail`）、`src/host/service.ts`（`approvalPreviews`/`stageAdjustment`）、`locale/*.json`、`tests/client.test.ts`、`tests/approval.test.ts` |
| UiSnapshot / UiHole / scriptText | UI-only holes 增加 `prompt/draftPath/line`；`scriptText`；actors/nodes/events/questions/meta | 已补齐 | 本地测试 | `src/host/snapshot.ts`、`src/host/service-api.ts`、`tests/snapshot.test.ts` |
| RPC | 21 个命名端点 + 兼容 `call`；每端点 `dshWorkflow/<endpoint>`；固定错误码 | 已补齐 | 本地测试 | `src/host/rpc.ts:32-141`、`src/host/dispatch.ts`、`tests/rpc.test.ts` |
| 客户端 | 审批卡、时间线、运行详情、六类 artifact（Markdown 内联）、holes/questions/transcript、saved/args form、run tab 身份回退、聊天富审批详情、跨会话选择恢复、标签键盘/活区 | 已补齐 | 本地测试 + §4.8 Desktop + §4.9 Web GUI 验收；420px 窄屏与方向键已实测，真实 Narrator 未操作 | `src/client/*.tsx`、`src/client/a11y.ts`、`tests/client.test.ts`、`tests/args-form.test.ts` |
| Driver | 429/401/context 分类；退避与 `Retry-After`；wait 去重；容量重试；工具减法；escalation 预算与可选 `context`；activation dispose；结构化 XML 通知（`120,000` 字符与抑制 `superseded`） | 已补齐（`escalate` `context` 全链路透传；`<task-notification>` / `<workflow-hole>` / `<workflow-escalation>` / `<workflow-stall>` 对齐官方 XML） | 本地测试 | `src/driver/dsh.ts`、`src/host/notifications.ts`、`src/host/service.ts`、`tests/driver.test.ts`、`tests/service.test.ts`、`tests/integration.test.ts` |
| World | `files.read` 64MiB；`files.grep` 用 `@vscode/ripgrep --no-config`、cap+1 提前终止、无 rg 回退；git diff/status/changedFiles 参数；artifact caps 与 MIME | 已补齐 | 本地测试 + §4.9 真实 rg（正例 2 命中；lookahead 反证 `regex parse error`） | `src/driver/world.ts`、`tests/world.test.ts` |
| Journal | `listNonTerminalRuns(owner)`；`listRuns` 不把 NULL cwd 当任意项目；实时 `runForProject` 拒绝 `NULL cwd`；`time_created`/`time_updated` 列与刷新；`close` 幂等 | 已补齐 | 本地测试 | `src/journal/sqlite.ts`、`src/host/service.ts`、`tests/journal.test.ts`、`tests/service.test.ts` |
| 打包/安装 | peer 矩阵、`engines.dsh`、发布文件清单、构建后无 `.map` 与 `sourceMappingURL`（含 `.d.ts`）、安装/验证脚本 | 已补齐（`.d.ts` 注释清除并校验整包） | tarball 本地验证；真实 dsh 0.2.2-rc.3 scratch profile 安装 + `--dump-config` 通过；Desktop profile 已是 tarball 安装（`verify-profile` 通过） | `package.json`、`scripts/build.mjs`、`tests/packaging.test.ts`、`tests/install-context.test.ts` |
| 官方 display/TUI 逐字复刻 | 本仓库分析文档判断 dsh 没有官方 display/TUI 通道（该前提未在本会话独立复核 dsh 源码） | 不适用（宿主能力边界） | 不适用 | `docs/01-dsh-analysis.md`、`docs/02-zcode-analysis.md`；客户端以 slots + `WorkflowRpcService` 渲染本地等价物 |
| 真实 dsh-user-approval 端到端 | waterfall + audit（allow / reject / cancel） | 已补齐（真实包 file URL 加载） | **已验收**：waterfall 覆盖 `allowed-once`、Save 审批、`rejected` 与 `cancelled` fail-closed | `tests/acceptance.test.ts`、`tests/helpers/context.ts` |
| Desktop/Electron 真机 | GUI、读屏、真实 provider 执行 | 完整链路已验收（富审批详情、调整、真实子代理、Amend、停止/恢复、产物内联）；Web GUI 补验多版本/跨会话/窄屏键盘 | **已验收（§4.7+§4.8+§4.9）**：插件启用、Create 审批（原生卡内的插件富详情与并发调整）、真实 provider 子代理执行、Fill、Amend（缓存接续）、GUI 停止/恢复、Markdown 产物内联、运行详情/时间线/产物/源码/已保存；§4.9 在真实 dsh Web GUI 验收同名产物 v2/v1、跨会话与刷新恢复、方向键/活区、420×900 窄屏；Desktop 侧用 AX 树核对 role/name，Narrator 逐项朗读未操作 | §4.6/§4.7/§4.8/§4.9 |
| 8 种 UI locale | DSH 全 8 种语言（`de`/`en`/`es`/`fr`/`ja`/`pt`/`ru`/`zh`）1:1 键名对齐 | 已补齐 | 本地校验 + tarball 构建打包校验（`tests/locale.test.ts`、`tests/install-context.test.ts`） | `locale/{de,en,es,fr,ja,pt,ru,zh}.json`、`src/client/index.tsx`、`tests/locale.test.ts` |

矩阵附注：

1. 所有脚本 `path` 来源（Create/Amend/Fill/Save/Eval）都受本地工作区 realpath 加固：指向工作区外的路径会被拒绝。这是**有意策略**，不是缺陷；列在 §5.2 是为了与官方“接受绝对路径、不做包含检查”的行为区分。用户需要在工作区内使用脚本路径。
2. “官方 display/TUI 无通道”“dsh 支持 8 种 locale”两条前提来自本仓库分析/计划文档，本报告没有在 dsh 源码中逐项复核；引用时按“本仓库分析结论”看待，不当作已证实的宿主事实。
3. 官方行号固定在 ZCode 3.18.2 提交 `fec9759` 的快照；dsh 宿主行号来自 `.research/dsh` rc.1 快照，rc.3 的行为以运行日志与 `docs/00-sources.md` 为准。

## 3. 文件级改动与原因

### 3.1 工具契约

| 文件 | 新增/修改 | 改了什么 / 为什么 |
| --- | --- | --- |
| `src/host/tool-contracts.ts` | 新增 | 冻结 10 个模型面工具、参数与输出 schema、24k/400k 预算、技能门；`GetWorkflowRun` 不返回顶层 `spentTokens`；`Fill` 四字段、`Eval` 三字段、`Save` 八字段；新增编译期键集断言，防止后续漂移。 |
| `src/host/service-api.ts` | 新增 | 冻结 `ApprovalView`（含 `path/overwrite/shadowing` 与 `adjustable_settings`）、`HostApprovalOutcome`、`WorkflowApprovalBridge`、`UiHole`、`UiSnapshot`、`snippet(...,opts?)`；`GetWorkflowRunHole` 保持官方 strict 字段不动。 |
| `src/host/index.ts` | 修改 | 工具注册与执行接线：模型工具恒传 `{origin:'tool',toolName,toolCallId}`（含 Eval 的第四参）；`execute` 只把逃逸的 `CompileError` 折叠为 `{ok:false,diagnostics,response}`，其余错误原样抛出；`applyToolBudget` 仍在 execute 返回值上生效；`approval/request` 只在 `WORKFLOW_TOOL_NAMES` 且 `hasPanelSubscribers()` 时调用 `presentApprovalRequest`；`/workflow` 冲突只 warn。 |
| `src/host/dispatch.ts` | 新增 | `WorkflowHostService extends WorkflowServiceApi, WorkflowApprovalBridge`；UI RPC 以 `origin:'ui'` 进入 service；非 owner 按内层端点 `dshWorkflow/<endpoint>` 做 `remoteAccess.decide`，变更端点还要求 `interactions === 'answer'`；`call` 以内部 endpoint 再走同一 `dispatch`，因此同样按内部端点鉴权。 |
| `src/host/rpc.ts` | 修改 | 21 个命名 `@Remote` 端点 + 兼容 `call`；每个端点走 `dshWorkflow/<endpoint>`；错误映射固定为 `workflow/not-found / conflict / unauthorized / error`。 |
| `src/host/command.ts` | 新增 | `/workflow` 命令正文：Required skills、用户 `rawInput`、拓扑决策、`CreateWorkflow`、禁止用 Agent 工具替代；空输入返回用法且不 `followup`。 |
| `src/host/skill.ts`、`src/host/skill-body.ts` | 修改 / 新增 | 注册 `dynamic-workflows` 技能：保留 `when_to_use`，把 `.zcode/workflow-drafts` / `.zcode/workflows` 换成本地 `.dsh/...`，facade 只出现一次；技能读失败只 warn，不阻断工具/RPC/命令注册。 |
| `tests/tools.test.ts`、`tests/host.test.ts`、`tests/rpc.test.ts`、`tests/skill.test.ts` | 新增 / 修改 | 覆盖 10 工具、origin 恒为 tool、Eval 四参、CompileError 折叠、预算、技能门、compaction 后重新关门、每端点权限、whenToUse/单 facade。 |

**21 个命名 RPC 端点清单**（`src/host/rpc.ts`，另有兼容 `call`）：

`list`、`get`、`wait`、`approve`、`create`、`runSaved`、`stop`、`resume`、`amend`、`fill`、`answer`、`saved`、`savedGet`、`save`、`delete`、`models`、`artifact`、`transcript`、`reports`、`subscribe`、`unsubscribe`。

权限与错误码：

- 非 owner 的每个端点都调用 `remoteAccess.decide({ action: 'dshWorkflow/<endpoint>' })`；owner 由 Gateway 直接放行（`src/host/dispatch.ts:135-145`）。
- `MUTATING_ENDPOINTS` 为 `approve/create/runSaved/stop/resume/amend/fill/answer/save/delete`，还要求 `peer.interactions === 'answer'`（`src/host/dispatch.ts:148-150`）。
- 兼容 `call` 也把内部 endpoint 交给同一个 `dispatch`，所以非 owner 的 `call` 仍按内部端点鉴权，变更闸门也仍生效。
- 错误码：`WorkflowRequestError` 原样透出；未知错误按消息模式折叠到 `workflow/unauthorized|not-found|conflict|error`（`src/host/dispatch.ts:90-115`）。

### 3.2 执行驱动与持久化

| 文件 | 新增/修改 | 改了什么 / 为什么 |
| --- | --- | --- |
| `src/driver/dsh.ts` | 修改 | 保持并回归官方驱动语义：429/401/context 分类、2s→60s 或 `Retry-After` 退避、`TRANSIENT_CONTINUE_PROMPT` 重驱、20 分钟 `runStalled`；`withCapacityRetry` 250ms→8s；`reportWaiting` 改为官方同款去重（`sameWait`，`askExecuting` 清空），不再每次尝试都报 slot 等待；`restrictTools` 按 `restrictableNames` 过滤且失败只 warn；`MAX_ESCALATIONS_PER_ASK=3`；`dispose` 释放 activation 并等待 `drained()`。 |
| `src/journal/sqlite.ts` | 修改 | `close` 加幂等守卫（`DatabaseSync` 二次 close 会抛 `ERR_INVALID_STATE`）；`listNonTerminalRuns(owner)`；`listRuns` 的 cwd 过滤不把 NULL 当任意项目。 |
| `src/runtime/managed.ts` | 修改 | 中断失败传 `new WorkflowError('Interrupted',...)`，与官方失败分类一致。 |
| `src/core/compile.ts`、`src/core/concurrency.ts` | 修改 / 新增 | 诊断结构、默认并发推导（4..16）与三态设置归一化。 |
| `tests/driver.test.ts`、`tests/journal.test.ts`、`tests/concurrency.test.ts` | 修改 / 新增 | 补 429/401、单次 slot 等待、10 actor 过 8 容量、4 次 escalate、activation release、journal close 幂等、NULL cwd 过滤等回归。`tests/runtime.test.ts` 已存在且未改，继续覆盖 typed actors/phases/reports/streams/journal replay。 |

### 3.3 world 与 artifacts

| 文件 | 新增/修改 | 改了什么 / 为什么 |
| --- | --- | --- |
| `src/driver/world.ts` | 修改 | `files.read` 默认 64MiB；`files.grep` 用 `resolveBundledRipgrepPath()` + `--no-config`，总命中 cap+1 提前终止，无 rg 时走进程内 `grepInProcess`；`git.diff` 固定 `--relative --no-ext-diff`；`git.changedFiles` 用 `--full-name` + `rev-parse --show-prefix`；`git.status` 用 `--porcelain=v2 --branch -z`；artifact caps（20MiB/256KiB/title120/description500/id64）与 17 项 MIME。 |
| `src/host/snapshot.ts` | 新增 | `toolSnapshot` 返回官方 strict hole；`rebuildUiHoles` 只给 `uiSnapshot` 返回 `UiHole`（prompt 取 `hole-reached.event.prompt`，line 取编译站点 `site.loc.line` + `metadata.scriptLineOffset`，draftPath 取 `metadata.scriptPath`）；`scriptText`；`reportItems` 256 条截断；artifact 投影。 |
| `src/client/artifacts.tsx` | 新增 | 按 `node.result.kind` 分派 file/markdown/chart/table/metrics/board；chart 支持 line/bar/scatter/baseline/log；table 支持 key；metrics 支持 tile；board 支持 columns/detail；显示 primary、版本切换、markdown、下载与 `reports.truncated`。 |
| `tests/world.test.ts` | 修改 | 覆盖无 rg 回退、2001 命中、21MiB 产物、9MiB read、子目录 git、删除文件 diff 等。 |

### 3.4 客户端交互

| 文件 | 新增/修改 | 改了什么 / 为什么 |
| --- | --- | --- |
| `src/client/index.tsx` | 修改 | 每会话一个 `SessionStore`；`WorkflowTurnCard` 显示 progress、前 6 actor、最近事件、错误、问题/留白芯片、Stop/Resume、⤢；`useAccess` 按 stop/resume/approve/answer/fill/save/runSaved/delete 控制 disabled；`rememberRun` / `resolveRunTabIdentity` 在 navigation params 丢失时回退最近 `(session,run)`；补 `status.errored` 与 520px 窄屏规则。 |
| `src/client/approval.tsx` | 新增 | `buildWorkflowTimeline` 生成站/轨/弧；零站显示脚本；按 `adjustable_settings` 条件渲染模型/并发控件；只有可调且值变化才发 `adjustment`；Save 卡片显示 `path/overwrite/shadowing`（两种官方枚举文案）。 |
| `src/client/run-detail.tsx` | 新增 | 结束态显示 result/error/stopReason/lineage；`superseded` 不显示 Resume；Source 读 `snapshot.scriptText`；Steps 按 `phaseName` 分组，running/errored 默认展开；Events 读 `stored.event.type/sequence/timeCreated`；Questions/Holes 接入。 |
| `src/client/timeline.tsx` | 新增 | fills/fill head、`pill.status/avatarIndex`、`TRACK_ROW_HEIGHT=116`、rails dashed/air、runningIndex 滚动、ledge/fade、键盘 ←/→、站卡 `tabIndex/aria-label`；`holeLabels` 用 `snapshot.holes` 的 name/type。 |
| `src/client/holes.tsx`、`questions.tsx`、`transcript.tsx` | 新增 | holes 每洞独立 Map 状态，显示 siteId/name/type/waited/prompt/draftPath/line；questions 每 qid 独立状态，`live:false` 只读、失败保留输入；transcript 渲染 user/assistant/tool call/tool result/turn/end 与 loading/empty/error。 |
| `src/client/saved.tsx`、`args-form.ts`、`locale/en.json`、`locale/zh.json` | 新增 / 修改 | saved 列表区分 invalid（path/reason）与项目/全局/遮蔽，删除用内联确认，详情加运行历史；编辑器用 `argsDeclarationToRows` / `rowsToArgsDeclaration` 生成 args 声明表单；补 `status.errored`、`run.stopReason.*`、holes/artifact/approval 新字段的 en/zh 键。 |
| `tests/client.test.ts`、`tests/args-form.test.ts`、`tests/locale.test.ts` | 修改 / 新增 | 覆盖审批时间线不抛错、adjustable 控件隐藏与 adjustment、四类 artifact preset、holes/questions 双实例隔离、source scriptText、saved invalid/删除确认、args required/number/json、useAccess disabled、en/zh 键集 1:1。 |

计划里列出的 `src/client/locale.ts` 已存在且本轮未改，不在 `git status` 的改动清单中；`tests/runtime.test.ts` 与 `tests/mocks/dsh-subagent.ts` 同样已存在且本轮未改，分别继续由既有测试与 mock 覆盖。

### 3.5 保存与参数

| 文件 | 新增/修改 | 改了什么 / 为什么 |
| --- | --- | --- |
| `src/host/saved.ts` | 修改 | `read` 先 realpath 目录、再 realpath 文件，两级 ENOENT 都当“不存在”；`save` 在 mkdir 前复核最近已存在祖先、mkdir 后复核目录 realpath、写入 `realDir`、写后复核目标 realpath；`shadowing` 改为官方枚举；`delete` 同样做包含检查。 |
| `src/host/drafts.ts` | 新增 | 草稿命名 `<slug>-<hash8>.ts`；fill 文件 `fill-<runId>-<holeId 去符号>.ts`；补全成功后把有效脚本原地写回草稿并保留 `/* zcode-workflow` 块；`readWorkflowScriptFile` 默认剥元数据块、Eval 用 `keepMetadata`；工作区 realpath 包含检查（有意加固）。 |
| `src/host/approval-policy.ts` | 新增 | 按操作生成 `ApprovalView` 载荷；create/amend 的 `adjustable_settings` 为 `{subagent_model:true,concurrency_ceiling}`，save/fill/eval 为 `{subagent_model:false}`；Save 透传 `path/overwrite/shadowing`；`approve` 的 adjustment 只对 create/amend 生效。 |
| `src/host/service.ts` | 修改 | per-owner `reconcile`（`reconciledOwners`，只收敛本 owner 的非终态 run，冷启动 notice 按 owner 补发）；`hostPending` 状态机（authorize 登记/finally 清理、present 按 `${toolName}:${callId}` 或 `${owner}:${toolName}` FIFO、approve 只回四值、session 键三处一致、close 结算）；Fill 的 `ServiceCallOptions` 透传、确认窗用补全后有效脚本与图、hole_id 严格站点 id、草稿原地重写；Amend/Resume/Save/Snippet；`reportItems` 256 截断；`list` 的 cwd/limit/statuses/truncated/label/ownership。 |
| `tests/service.test.ts`、`tests/approval.test.ts`、`tests/saved.test.ts`、`tests/snapshot.test.ts` | 新增 / 修改 | 覆盖 per-owner reconcile、host 审批桥 allow/deny/cancel/unavailable、session 键、Fill 串行与 opts、Save 载荷、软链目录拒绝（junction 前后两种）、UiHole 来源、scriptText、report 截断、Resolve/Resume/Amend 断言。 |

**Save 的 `overwrite/shadowing` 从哪里来**：模型不传这两个字段。`SavedWorkflows.plan(cwd,name,scope)` 在审批前读文件系统，算出 `path`（将要写到的位置）、`overwrite`（目标是否已存在）、`shadowing`（另一档是否有同名定义），再由 `buildApprovalPayload` 放进 `ApprovalView`，审批卡显示。官方模型 schema 允许模型传这些字段，本地改为“服务端派生、模型只读”，这是 schema 收窄的原因。

### 3.6 安装打包

| 文件 | 新增/修改 | 改了什么 / 为什么 |
| --- | --- | --- |
| `package.json`、`package-lock.json` | 修改 | peer 矩阵：`@deepseek-ai/cordis` `>=4.1.0 <5.0.0`、`@deepseek-ai/schemastery` `>=3.19.0 <4.0.0`、所有 `@deepseek-ai/dsh-*` peer `>=0.2.2-rc.1 <0.3.0`；`engines.dsh` 保持精确 `>=0.2.2-rc.1 <0.3.0`；devDependencies 继续 rc.1；`files` 含 dist/locale/skills/vendor/README/LICENSE；`scripts.verify` 串 build/typecheck/typecheck:tests/test/check:parity。 |
| `scripts/build.mjs` | 修改 | host ESM + client CJS `__ModuleLoader__`；`sourcemap:false`；构建后删除 `dist`/`vendor` 的 `.map` 并剥掉 `.d.ts` 末尾的 `sourceMappingURL`；断言 host/client 与所有 js/mjs/cjs/css/`.d.ts` 无残留（§5.2）。 |
| `scripts/install-profile.mjs`、`verify-profile.mjs`、`verify.mjs`、`test-upstream.mjs`、`check-parity.mjs` | 新增 | 子进程改用 `process.execPath` / `npm-cli.js`（`npm.cmd` 回退）；`--context` 做 build→pack→`verify-profile`；`--profile` 非 desktop 用 dsh plugin add，desktop 只打印手工步骤；`--uninstall` 断言 entry 消失；`verify` 固定 build→两次 tsc→vitest→check-parity；`test-upstream` 在 win32 把 `TEMP/TMP` 指向 `<repo>/.tmp-upstream` 并转发退出码；`check-parity` 跑 parity 测试并核对快照 hash。 |
| `tests/packaging.test.ts`、`tests/install-context.test.ts` | 新增 | 断言 peer 范围落在 `engines.dsh` 窗口内、发布文件清单、无 sourcemap、脚本入口使用 `process.execPath`、tarball 内 10 工具/单 skill/`claimsEndpoint`。 |
| `.gitignore` | 修改 | 新增 `.tmp-upstream/`、`.tmp-install/`、`.dsh/workflow-drafts/`、`.zcode/` 忽略。 |
| `.dsh/skills/dynamic-workflows/SKILL.md` | 删除（未跟踪） | 删除项目级技能副本，避免遮蔽插件 runtime skill。该路径从未被 git 跟踪，`git status` 看不到，只能确认当前工作区不存在 `.dsh` 目录。 |

### 3.7 测试验证

| 文件 | 新增/修改 | 改了什么 / 为什么 |
| --- | --- | --- |
| `tests/parity.test.ts`、`specs/parity.json` | 新增 | 24 项契约快照：10 工具、24k/400k 预算、`ApprovalView` 字段、`UiSnapshot` 字段、`GetWorkflowRunHole` strict 字段、RPC 端点、状态/停止原因枚举、Save 的 `shadowing` 枚举；`PARITY_UPDATE=1` 时读旧 JSON→合并→写回，普通运行只读。 |
| `tests/integration.test.ts` | 新增 | create→hole-reached→fill(hole_id)→get(filled)→amend(path)→resume 全链路；两个 `WorkflowService` 共享 journal 的 per-owner reconcile；宿主审批桥 `presentApprovalRequest`/approve adjustment/close 结算；Save 载荷 path/overwrite/shadowing；reportItems 截断；saved 目录 junction 越界；跨会话 Resolve；Resume `script_missing/script_mismatch/compile_failed`；Amend `missing_boundaries`/inFlight。 |
| `tests/acceptance.test.ts` | 新增 | 9 个 apply-ready 验收用例（0 skip）：Create 内联脚本+draft、真实 hole→Fill→Get filled、Amend path 同字节/改字节+Resume superseded、Save `script_path`+overwritten、Snippet logs/durationMs、10 工具面+claimsEndpoint、Get 400k/List 24k truncated、真实 `ApprovalService` waterfall、插件 Save 审批走真实 waterfall。 |
| `tests/helpers/context.ts`、`fixtures.ts`、`tests/mocks/dsh-home-paths.ts`、`dsh-llm.ts` | 新增 | `buildTestContext` 不建 `WorkflowService`；`createApplyHost` 用 `TypertRegistry` + `TypertGatewayService` 提供 `typertGateway`，`ctx.plugin(plugin,{dataDir})` 激活 `src/host/index.ts`，断言 `fiber.state===2`；`FakeApproval.manual/settle`、`markSkillLoaded`、`approvalBridge`、`loadRealApproval`。`tests/mocks/dsh-subagent.ts` 已存在且未改。 |
| `vitest.config.ts`、`tsconfig.test.json` | 修改 / 新增 | 测试 include 覆盖新文件；测试专用 TS 配置。 |
| `README.md`、`AGENT.md`、`specs/implementation.md`、`docs/00-sources.md`、`docs/01-dsh-analysis.md`、`docs/02-zcode-analysis.md`、`docs/03-proposal.md`、`docs/04-operations.md` | 修改 / 新增 | 更新阶段/版本基线、10 工具表、草稿/保存路径、审批表、验证命令与“已知未验收”；删除未验证的 Agent Team 声明与 CreateWorkflow 输出中的 `fill?`；记录审批 turn-enclosed、activation 8、sidebar params、无 display/TUI、无 artifact store 端口、真实 `ctx.approval` 未验收；运维文档补安装/升级/卸载、`--context`、Desktop 手工步骤、`.dsh/skills` 冲突、TEMP 重定向、journal 备份与 fill 文件名差异。`docs/04-operations.md` 是新增文件，不是既有文件修改。 |

**“apply-ready”是什么意思**：`createApplyHost` 不是直接 `new WorkflowService`，而是组装假 dsh 服务、`TypertRegistry`、`TypertGatewayService`，再 `ctx.plugin` 激活真实的 `src/host/index.ts`；测试通过 `tools.registered.get(name).execute` 调工具，因此技能门、参数校验、`applyToolBudget` 都真实生效（`tests/helpers/context.ts:476-505`、`tests/acceptance.test.ts:27-31`）。这 9 个用例就在 `verify` 的 21 个文件里，`verify` 日志明确显示 `tests/acceptance.test.ts (9 tests)`、0 skipped。

## 4. 验证命令与真实结果

§4.1–§4.4 是初版撰写会话在 2026-11-17 02:21–02:25 实际执行的命令，计数已按 2026-11-17 12:27–12:59 的真实验证轮更新；§4.6 是验证轮新增的命令。时间戳与计数来自各自日志，不是引用别处的结论。原始日志在会话的临时目录（未纳入仓库；本报告没有 CI 链接，因为这些命令是本地执行，不是 CI 运行）。

### 4.1 `node scripts/verify.mjs`

- 退出码：**0**
- 关键输出：
  - `=== build ===` → `Built host and DSH client module without source maps`
  - `=== typecheck ===`、`=== typecheck:tests ===` → 无输出（通过）
  - `=== test ===` → `Test Files 21 passed (21)`；`Tests 474 passed (474)`；耗时 42.46s（2026-11-17 真实验证轮）
  - `=== check:parity ===` → `Test Files 1 passed (1)`；`Tests 24 passed (24)`
  - `契约快照通过：specs/parity.json (4d53880a6e8a, 5666 bytes)`
  - 末行：`verify: all checks passed`

计数说明：21 个文件包含 `tests/parity.test.ts`，474 已包含 parity 的 24 项；`check:parity` 的 24 项是重复运行，不能相加。全仓唯一测试总数是 474 passed、0 skipped。

初版唯一的 skip 是 `tests/acceptance.test.ts:234` 的 `真实 ctx.approval 未验收…`。本轮把 `loadRealApproval` 增加了 `.research/dsh/.../dsh-user-approval` 的 file URL 兜底，skip 已消失：`tests/acceptance.test.ts` 现在是 **9 passed、0 skipped**，其中两条走真实 `ApprovalService`。

### 4.2 `node scripts/check-parity.mjs`

- 退出码：**0**
- 关键输出：
  - `tests/parity.test.ts (24 tests)` 通过
  - `Test Files 1 passed (1)`；`Tests 24 passed (24)`
  - `契约快照通过：specs/parity.json (4d53880a6e8a, 5666 bytes)`

### 4.3 `node scripts/test-upstream.mjs`

- 退出码：**1**
- 关键输出：
  - `TEMP/TMP redirected to C:\Users\30959\.claude\projects\bin\dsh-workflow\.tmp-upstream`
  - `Test Files 1 failed | 55 passed (56)`
  - `Tests 1 failed | 2147 passed (2148)`（2026-11-17 真实验证轮）
  - 失败：`vendor/zcode/dynamic-workflow/tests/convergence.test.ts > analysis cost — shapes that once grew exponentially or as a high power > walks a long chain of awaiting helpers called from many places`
    - `AssertionError: expected 14600 to be less than 10000`

这条是 `BOUND_MS = 10000` 的时间断言，本机本轮测量为 14,600ms；初版记录为 10,897ms / 12,314ms（两条），任务提供的验证轮次另一次运行记录为 11,319ms / 13,385ms。三次运行都有失败，说明在这台机器上可复现；本轮只剩一条。

**能得出的结论**：失败是时间断言，不是功能断言；`vendor/zcode` 的测试与源码本轮未修改，因此不是本轮代码改动引入的功能失败。**不能得出的结论**：本报告没有本机曾经通过的基线运行，也没有 CI 记录，因此不能断言“这是历史既有问题”或“与环境无关”。是否属于该机器长期性能基线，需要一次通过基线或上游确认；本报告未验证。

### 4.4 `node scripts/install-profile.mjs --context`

- 退出码：**0**
- 关键输出：
  - `打包完成：...\.tmp-install\pack\dsh-workflow-0.1.0.tgz`
  - `tests/install-context.test.ts (10 tests)` 通过
  - `上下文安装校验通过：tarball 内的 dist/host/index.js 在最小 dsh 上下文中激活。`

### 4.5 初版没有执行、本轮补做的事

- 初版没有安装真实 `@deepseek-ai/dsh-user-approval`。本轮从 `.research/dsh` 的 rc.1 检出按 file URL 加载真实包，跑了真实 `ApprovalService` waterfall/audit，并让插件的 Save 审批走同一条链路（§4.6）。
- 初版没有执行 `--profile <name>` 安装。本轮在真实 dsh 0.2.2-rc.3 上建了一个 scratch profile（`dwfverify`），用 `dsh plugin add <tarball>` 安装、`--dump-config` 验证组合、headless 真实调用 `GetWorkflowRun`，随后删除该 profile（§4.6）。
- 本轮（12:2x）没有做：启动 Desktop/Electron、GUI 视觉/读屏、真实 provider 的完整 Create→fill→amend→resume、`--uninstall`、真实 `@vscode/ripgrep`、journal 备份/恢复、重新提取 `.research/dsh` rc.3 源码。其中 Desktop GUI、真实 provider 全链路（§4.8）、真实 rg、journal 备份/恢复、多版本产物与 Web GUI 键盘/窄屏（§4.9）已补齐；仍未做：`--uninstall`、Desktop 上真实 Narrator 朗读、rc.3 源码快照。

### 4.6 真实验证轮（2026-11-17 12:27–12:59）

以下命令在本轮实际执行，工作目录是本仓库；tarball 由 `npm pack` 重新产出（`.tmp-install` 会被测试清理，所以另放到临时目录）。

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `node scripts/verify.mjs` | 0 | 21 个文件 **505 passed、0 skipped**；parity 24 passed；快照 `9a05cb0f5128` / 5689 bytes；`verify: all checks passed`（20:07 复核；本表其余命令仍是 12:2x 轮记录） |
| `node scripts/install-profile.mjs --context` | 0 | `dsh-workflow-0.1.0.tgz`；`tests/install-context.test.ts` 10 passed |
| `node scripts/test-upstream.mjs` | 1 | 2,147 passed / 1 failed（`convergence.test.ts` 14,600ms > 10,000ms） |
| `dsh plugin --profile dwfverify add <tarball>`（DSH_HOME 为临时目录） | 0 | pnpm 安装 0.1.0；profile 的 dependencies 与 bundles 都含 `dsh-workflow` |
| `dsh --profile dwfverify --dump-config` | 0 | 组合树末尾出现 `# == dsh-workflow` 与 `- id: dsh-workflow` |
| `dsh --profile dwfverify --approval-policy never "…GetWorkflowRun…"`（真实 headless） | 0 | 模型调用 `GetWorkflowRun`，工具返回 `Workflow run nonexistent-run was not found` |
| `node scripts/verify-profile.mjs --profile desktop` | 1 | 当轮失败：`Installed dsh-workflow 0.1.0 has no engines.dsh`；实际是旧 `file:` 安装（`dist` 硬链接、`package.json`/locale 旧副本）。§4.8 改为 tarball 安装后该命令通过（当前 `gui10`） |
| `dsh --profile desktop --dump-config` | 1 | `error: profile "desktop" is managed exclusively by the Electron application` |

真实 `ApprovalService` 的证据是两条测试：`drives the real ApprovalService waterfall through ctx.approval.request`（`approval/asked → approval/decided`，`outcome === 'allowed-once'`）与 `runs the plugin's own Save approval through the real ApprovalService`（插件注册的 `SaveWorkflow` 工具在真实 waterfall 下完成保存）。这两条只在 `.research/dsh` 的包可加载时运行；源码缺席时显式 skip，不会伪装成通过。

Desktop profile 的硬链接与旧副本是**部署状态**问题，不是源码回归：`node scripts/verify-profile.mjs --profile desktop` 的失败是如实报告。修复方式是在 Desktop 的 Bundled command runtime 里重装 tarball（`docs/04-operations.md` 的手工步骤），本轮没有改用户的 Desktop profile。

### 4.7 Desktop GUI 验收（2026-11-17 13:06–13:22，真实 Electron 窗口）

在真实 DeepSeek Harness Desktop（Electron，dsh 0.2.2-rc.3）里用屏幕读取与真实点击完成了一轮 GUI 链路验证。**这一步发现并修复了一个只有真实宿主才会暴露的阻断缺陷**：

1. 在会话里让模型调用 `CreateWorkflow`，审批卡出现并点“允许一次”后，工具返回
   `Error: cannot get property "workflowStallAfterMs" without inject`，运行没有启动。
2. 根因：`DshDriver` 构造时直接读 `this.ctx?.workflowStallAfterMs`；dsh 的插件作用域对未
   `inject` 的属性会**抛错**，不是返回 `undefined`。测试用的假 ctx 一直提供了这个键，所以
   本地 474 项测试全绿也没抓住。
3. 修复：`src/driver/dsh.ts` 新增 `readStallAfterMs()`，try/catch 后回默认 20 分钟；新增
   回归测试 `falls back to the default stall window when the host scope throws on the property`
   （假 ctx 用 getter 抛错模拟真实作用域，旧代码会在 setup 阶段直接炸）。
4. 重新 build（Desktop profile 的 `dist` 与工作区是硬链接，构建原地更新）并重启 Desktop 后，
   同一脚本跑通：`Workflow dwfrun-21a2a039-c3c7-4ff8-b324-2545d2e6a80a completed. Completed in 1s,
   across 1 phases. 1 step`。

GUI 里实际看到的（截图证据在本次会话记录里）：

| 界面 | 结果 |
| --- | --- |
| 插件 → 已安装插件 | 列表出现“工作流”（描述“具备类型化任务、持久化恢复、时间线和产物的多智能体工作流。”），开关为**开** |
| 工作流中心 → 运行 | 运行列表出现“GUI 验证”，状态“已完成”；详情含 run id、`0 tokens · 已结算 1/1 步`、草稿路径 `.dsh/workflow-drafts/GUI-验证-a0410f83.ts`、创建时间；结果区显示 `{ "ok": true }` |
| 运行详情标签页 | 时间线、演员、步骤、事件、产物 (1)、源码均可切换；源码页逐字显示提交的脚本 |
| 产物 | 显示“GUI 验证 / 文档”卡片和“下载产物”链接（blob URL）；正文没有在卡片里内联展开（见 §5.2 的 UI 差异） |
| 时间线 | 对只有 `phase()`、没有 `agent()` 的脚本显示“该运行没有阶段图。”；这是当前投影的行为，不是崩溃 |
| 已保存 | 空态“没有已保存的工作流。”+“新建工作流”按钮 |
| 审批 | `CreateWorkflow` 弹出 dsh 原生审批卡（“等待审批 / workflow create / 拒绝 / 允许一次”）；允许后运行启动。插件自己的富审批卡只在工作流中心有订阅者时投影，聊天里默认走 dsh 原生卡 |

仍未在 GUI 里验证（其中前三项已在 §4.8 复核）：审批卡里的“调整并发/模型”控件、聊天里的富审批详情、真实 provider 的多子代理 Create→hole→fill→amend→resume、产物正文的内联渲染。窄屏键盘与读屏语义已在 §4.9 的 Web GUI 实测（420×900、方向键、活区）；Desktop Electron 上真实 Narrator 朗读仍未操作。

### 4.8 Desktop GUI 第二轮：真实 provider 全链路（2026-11-17 15:0x–16:4x）

第二轮在同一台 Desktop（dsh 0.2.2-rc.3）里，先用 `resources/runtime/cli/bin/dsh.cmd plugin --profile desktop add <tarball>` 把 Desktop profile 从旧 `file:` 安装改成 tarball 安装（`verify-profile --profile desktop` 通过；注意同路径 tarball 不会触发 pnpm 重新解析，重建后换文件名）。随后在真实窗口里跑通：

| 环节 | 结果（证据） |
| --- | --- |
| 聊天审批卡（富详情） | 原生 `CreateWorkflow` 审批卡里出现插件的 `conversation.approval.detail`：脚本阶段/步骤、留白 `brief · 未补全`、`子代理模型` 输入、`并发数` stepper、`应用调整` 按钮与“允许或拒绝请使用聊天里的原生审批卡”。根因修复：详情子槽用 `priority:-1` 遮蔽 `dsh-client-ui-chat` 的 command 提取器；详情渲染改用紧凑阶段/步骤摘要，避免在原生卡的 `max-height` 容器里渲染测量型时间线导致渲染进程卡死。 |
| 审批调整控件 | 点 `+` 把并发从 14 调到 15，点“应用调整”后出现“调整已暂存；在原生审批卡点「允许一次」后生效。”，再点原生“允许一次”，新 run 的 `caps.maxConcurrency` 落库为 **15**。 |
| 真实 provider 子代理 | `CreateWorkflow`（path 源）→ 原生留白 `brief` → 模型 `FillWorkflowHole` → 子代理 `writer` 用 `magpie/group/deepseek-v4.1-flash` 真实执行：`node-executing`、`usage-updated spentTokens: 18623`、`node-settled ok`、`run-settled completed`，结果 `{"result":"1+1 等于 2。"}`。 |
| `AmendWorkflow` | 对已完成 run 用新脚本（含 `artifact.markdown('gui-note', …)`）调用 `AmendWorkflow`：`resumedFrom` 指向前驱，新 run 完成并发布 `gui-note`（markdown，58 bytes）。 |
| GUI 停止/恢复 | 在聊天 turn card 里点“停止”：journal 记 `run-settled stopped stopReason: user`；再点“恢复”：同一 run id 重新 `run-started` 并回到留白等待（`hole-reached`）。 |
| 产物内联 Markdown | 工作流中心 → 运行详情 → 产物 (1)：`# GUI 内联正文` 作为标题渲染、`**加粗**` 渲染为粗体、两条列表项渲染为列表，下方是“下载产物”链接。修复：`ArtifactContentView` 把 `kind:'markdown'` 与 `text/markdown` 的 file-kind 都走内联 Markdown（旧代码只认 `kind`）。 |

这一轮还修掉三个只在真实 rc.3 宿主里暴露的缺陷（各带在旧代码上失败的回归测试）：

1. **rc.3 activation spec 拍平**：`ctx.subagents.startActivation` 在 0.2.2-rc.3 读 `spec.parent.id`，rc.1 才读 `spec.request.parent.id`；driver 现在同时发送顶层字段与嵌套 `request`（§5.2）。
2. **`sessionPersistence.stat` 对未知 id 抛错**：新 actor 的确定性 id 在宿主里还没有会话，rc.3 的 `stat` 会抛 `Cannot read properties of undefined (reading 'id')`；driver 把这次抛错当成“没有旧会话”并走 `startActivation`。
3. **`AmendWorkflow` 的 `missing_boundaries`**：引擎结算用 `putNode` 整条替换节点，driver 原先在结算前写 `messageBoundary`，会被覆盖；现在 `finishAsk` 在 `askTurnEnded`/`askSubmitAttempted` 之后写。

Desktop 重启后 dsh 会恢复上次的“工作流运行”标签页，而它所属的会话往往还没打开。早期版本把这种情况渲染成永久“加载中…”加一行裸英文 `The owning DSH session must be open`；那一行是**插件自己的错误文案**，不是宿主输出，旧结论“插件无法关闭该 loading”是错的。现在 `list`/`get` 等只读端点在会话未打开时改用 `readParent`（会话 id 字符串）直接读 journal，`runForProject` 在冷态下以 run 自带的 cwd 为准，因此恢复的标签页能立刻渲染出完整详情；真正需要活会话的写入端点返回 `workflow/session-closed`，界面给出“打开会话/刷新”两个动作。详见 §4.10。

### 4.9 Web GUI + ACP + ripgrep + journal 轮（2026-11-17 19:2x–20:1x）

用 `--from-default-profile` 建了两个 scratch profile（`dwf-web`、`dwf-acp`），各装同一 `npm pack` 产物（`dsh-workflow-0.1.0-gui10.tgz`）。Web 由 `dsh --profile dwf-web --host 127.0.0.1 --port 38471 --no-open` 提供，UI 用 ZCode 内置浏览器按 DOM/ARIA 快照驱动；ACP 由 `scripts/verify-acp.mjs` 以 stdio JSON-RPC 驱动。

| 环节 | 结果（证据） |
| --- | --- |
| 多版本产物切换 | Web 会话 `/workflow` 发布同名 `vernote` 两次：run `dwfrun-a33dde9c-35c2-4f88-a749-fe50336b765f` 完成，结果 `{"done":true}`。工作流中心 → 运行详情 → 产物 (1)：`版本` select 的选项为 `v2`（默认）与 `v1`，正文显示 `第二版内容 VER-TWO`；选择 `v1` 后同一卡片正文变为 `第一版内容 VER-ONE`，无重新加载。 |
| 跨会话 / 刷新恢复 | 选择 run 后 `localStorage` 写入 `dsh-workflow:last-run:session-6b823869…=dwfrun-a33dde9c…` 与 `dsh-workflow:last-session`；`location.reload()` 后重新打开工作流中心，选中 run 仍是 `同名产物多版本切换验证`（h2 与 `aria-current` 一致）；把面板会话切到另一会话再切回，选中 run 恢复。`center-tab` 也持久化。 |
| 标签键盘与读屏语义 | 运行详情 tablist 中选中 `产物 (1)` 后按 `ArrowLeft`：`aria-selected` 与焦点一起移到 `事件`；`ArrowRight` 回到 `产物 (1)`。AX 树含 `tablist` / `tab` / `tabpanel`、button 名称（`减少并发`/`增加并发`/`应用调整`/`允许一次`），以及 `role="status" aria-live="polite"` 的 `运行状态：已完成` 与 `深度求索中`。 |
| 窄屏 | `setViewportSize({width:420,height:900})`：`documentElement.scrollWidth = 420`（无横向溢出），`.dwf-head` 计算样式 `flex-wrap: wrap`，标题/运行列表/详情仍在；方向键切换仍可用。 |
| 聊天富审批详情（Web 客户端） | 原生审批卡里渲染插件 `conversation.approval.detail`：`workflow create`、阶段 `publish`、0 个代理、并发 stepper 14、`子代理模型` 输入、完整源码、“应用调整”（无调整项时禁用）与原生提示；原生 `允许一次` 获批后 run 启动。 |
| ACP 传输完整审批会话 | `node scripts/verify-acp.mjs`：`initialize`（protocol 1）→ `session/new` → `session/prompt`；模型先调用 `skill`，再调用 `CreateWorkflow`；客户端收到 `session/request_permission`（options `allow_once` / `reject_once`）并选 `allow-once`；`session/prompt` 返回 `stopReason: end_turn`。journal 新 run `dwfrun-cc99f047-e924-4358-b402-de424147f686` 状态 `completed`，结果 `{"ok":true,"answer":2}`，事件 `run-started → run-launched → phase-entered → run-settled`。 |
| 真实 `@vscode/ripgrep` | 修复前 profile 安装里没有 `dsh-tool-fs-search`，解析链落空。新增 `runtimeRipgrepRoots`/`findRuntimeRipgrep`：从 `process.resourcesPath` 的 `app.asar.unpacked/dsh/node_modules/@vscode/ripgrep-<platform>-<arch>/bin/rg(.exe)` 直接取二进制。正例 run `dwfrun-dd33adc3-75f7-4f92-ae4d-9951a24b203f`：`files.grep("DWFRGPROBE_", "rg-probe/*.txt")` → `{"count":2,"paths":["./rg-probe/probe.txt","./rg-probe/probe.txt"]}`。反证 run `dwfrun-02130ca9-8b57-4893-975a-69d96cd528ed`：`files.grep("(?=DWFRGPROBE_ALPHA)", …)` → errored，failure `{"code":"DriverError","message":"files.grep: rg: regex parse error:"}`；进程内 JS 正则支持 lookahead，这个失败只可能来自 ripgrep 的 Rust regex。 |
| journal 备份 / 恢复 | `node scripts/journal.mjs verify`：真实 journal `schemaVersion 1`、12 个 run、94,208 bytes、`journal_mode=wal`；`backup --to …` 用 `VACUUM INTO` 产出 208,896 bytes 的单文件（`journal_mode=delete`，无 `-wal`/`-shm`）；恢复到临时目录后再次 `verify` 通过、12 个 run 可读。演练没有替换正在使用的 journal。 |
| `.d.ts` sourceMappingURL | `node scripts/build.mjs` 现在同时删除 map 与声明文件末尾的 `//# sourceMappingURL=…`；`assertNoSourceMapComments` 覆盖 `.d.ts`；packaging 与 install-context 各新增断言（tarball 内所有 `.d.ts`/js/css 无该注释）。 |

冷态会话：Desktop 重启后由 dsh 恢复的 run 标签页，其所属会话尚未打开。§4.10 起只读端点按会话 id 直读 journal，标签页立即渲染完整详情；写入端点返回 `workflow/session-closed` 并给出“打开会话/刷新”。`tests/world.test.ts` 里“默认解析落空”的用例仍成立，因为普通 Node 测试进程没有 `process.resourcesPath`，只有 dsh 运行时才会命中 unpacked rg。

### 4.10 Desktop 真机复测：冷态会话恢复 + 运行详情键盘 + live region（2026-11-17 21:2x–22:1x）

在真实 `DeepSeek Harness` Electron 窗口（gui12 → gui13，`verify-profile --profile desktop` 通过）里用 computer use 操作，`pid` 与窗口标题取自进程列表。

| 项 | 证据 |
|---|---|
| 冷态会话恢复（修复前） | 重启后 dsh 恢复「工作流运行 · 46a8c9af」标签页，右侧面板渲染 `<strong>加载中…</strong>` + runId，底部红字 `The owning DSH session must be open`，永不消失。AX 树：`text 加载中…`、`text The owning DSH session must be open`、`text dwfrun-b0475ad0-9cd4-4f22-b54b-e1e046a8c9af`。 |
| 根因 | `dispatch` 的 `list`/`get` 走 `requireParent` → `service.parent(id)` → `ctx.agents.get(id)`；会话未打开时抛错。客户端 `useRunSnapshot` 把错误留在 `snapshot.error`，而 `RunDetail` 只判断 `if (!snapshot)` 就渲染 `t('loading')`，于是永久「加载中…」，错误被单独渲染成裸英文。修复第一版（只加 `readParent`）暴露第二个缺陷：`cwdOf` 在冷态回退到 `process.cwd()`，`runForProject` 因此报 `Workflow run belongs to another project`（截图确认）。 |
| 冷态会话恢复（修复后） | 只读端点改用 `readParent`（会话 id 字符串），`runForProject` 在 `isSessionClosed` 时以 run 自带 cwd 为准，`list` 冷态不按项目 cwd 过滤；写入端点仍严格并返回 `workflow/session-closed`。重启后同一标签页直接渲染：标题「GUI 留白等待」+「已停止」、`55941 tokens · 已结算 0/0 步`、路径、创建时间、`恢复自 dwfrun-c62f9f34…`、终止卡片「运行已停止 · 宿主停止时被中断」+ `Interrupted`、完整 tablist、时间线相位图（intake/brief/done，brief 标「等待补全」）、工作流留白区块（`hole#e1c9f99f`、`string`、`已等待 30x m`、`第 2 行`、提示与「补全留白」按钮）。 |
| 运行详情 tablist 键盘（真实 Electron） | 点击「时间线」后连续按 `Right`：焦点与 `tabpanel` 可访问名同步为 时间线 → 演员 → 步骤 → 事件 → 产物 → 源码 → 时间线（第 6 次正确环绕）；`End` → 源码，`Home` → 时间线，`Left` 从时间线环绕到源码。`tabpanel` 的 `aria-labelledby` 使其可访问名始终等于当前选中标签。注意 CUA 上层 `pressKey("Right")` 不投递方向键（`ArrowRight` 更是非法键名），必须用底层 `computer.key`，这是工具侧差异而非插件缺陷。 |
| live region 映射 | UIA3（`comtypes` + `UIAutomationCore.dll`）扫描该窗口：我们的 `dwf-sr-only` 容器为 `type=50017（Group）live=1 name='' kids=[(50020, '运行状态：已停止')]`，与 dsh 自身可朗读区域 `BpRApG_visuallyHidden live=1 kids=[(50020,'已完成')]` 结构一致。同轮把状态区改成容器 + 内部 `<span>` 并补 `aria-atomic="true"`，避免 Chromium 把带 `aria-live` 的节点折叠成单个文本叶子。 |
| 未覆盖 | Narrator 的**音频输出**未录制：`Microsoft-Windows-Narrator` ETW 需要管理员（当前 `NOT-ADMIN`），Narrator 也不写日志/字幕；本轮以 UIA 侧的 `LiveSetting=1` + 事件源结构作为可朗读性证据，不声称听过音频。 |

## 5. 仍未覆盖、已知差异、后续建议

### 5.1 未覆盖 / 未验收

1. **ACP 传输的拒绝 / 取消分支与 HTTP 变体**：真实 ACP stdio 会话已端到端验收（§4.9）：`initialize` → `session/new` → skill → `CreateWorkflow` → `session/request_permission` → `allow-once` → `end_turn`，run `dwfrun-cc99f047…` 完成 `{"ok":true,"answer":2}`。仍未覆盖：在 permission 上选 `reject_once`/`cancelled` 后的工具与 run 结算、`session/cancel` 中断审批、Streamable HTTP MCP、图片 prompt、跨进程 `session/resume`。真实 `@deepseek-ai/dsh-user-approval` 仍只从 `.research/dsh` 检出加载，不在仓库依赖中。
2. **Desktop/Electron 真机**：完整 GUI 链路已在真实 Electron 窗口里验收（§4.7 + §4.8），包括插件启用、Create 审批（原生卡里带插件富详情、并发调整暂存后生效）、真实 provider 子代理执行、`FillWorkflowHole`、`AmendWorkflow`（缓存接续）、GUI 停止/恢复、Markdown 产物内联、运行详情/时间线/产物/源码/已保存。Desktop profile 已从旧 `file:` 安装改为 tarball 安装（当前 `gui13`），`verify-profile --profile desktop` 通过。多版本产物切换、跨会话/刷新恢复、窄屏键盘已在真实 dsh Web GUI 验收（§4.9）；冷态会话恢复、run 详情 tablist 方向键/Home/End/环绕、`aria-live` 映射已在真实 Electron 窗口验收（§4.10）。仍未操作的是**真实 Narrator 的音频输出本身**：live region 在 UIA 侧已确认 `LiveSetting=1` 且结构与其自身可朗读区域同构，但未录制朗读音频。
3. **真实 profile 卸载**：`--profile <name>` 安装已在 scratch profile 上执行（真实 dsh CLI + pnpm + `--dump-config`）；`--uninstall` 仍未执行。
4. **artifact 二进制 multipart 附件、snapshot 分页/增量 get**：dsh Connection 的附件编码与分页 API 未在本仓库可读，当前以 base64 + 整包 snapshot 可用。
5. **多进程/多实例共享 journal 的协调**：当前假设一个 Desktop profile 一个 Host 进程；跨实例锁与 ownership 需要宿主提供租约。
6. **en/zh 之外的 6 种 locale**：本插件只注册 en/zh；计划/文档称 dsh 支持 8 种，但本报告未复核 dsh 源码，也没有产品决策记录。
7. **真实 `@vscode/ripgrep`**：已在 dsh 运行时验收（§4.9）。修复前 profile 安装解析不到 `dsh-tool-fs-search`，现在回退到 `app.asar.unpacked/.../rg.exe`；正例 2 命中，lookahead 反证得到 rg 的 `regex parse error`。仍未覆盖：`RIPGREP_CONFIG_PATH` 注入场景（代码强制 `--no-config`）、Windows 以外的平台包路径（逻辑按 `process.platform/arch` 拼装并有单测）。
8. **journal 备份/恢复演练**：已执行（§4.9；真实 journal 12 run → `VACUUM INTO` 单文件 → 临时目录恢复 → `verify` 通过）。未演练：在 Desktop 运行时替换真实 journal；`scripts/journal.mjs restore` 已对占用文件显式报 `restore_busy`。
9. **上游 2,148 项全绿**：仍有 1 项 convergence 时间断言失败（本轮 14,600ms > 10,000ms），见 §4.3。

### 5.2 已知差异（代码级）

下表是独立复核与 GUI 验收提出的问题。每行都写“触发条件/可达性”和“确认方式”；“本次复读代码”指本报告撰写时重新读了对应实现，“沿用独立复核”指只核对了本地代码与任务数据里的官方行号、没有在本会话逐行复跑官方源码。标注**已修复**的条目分别在验证轮、Desktop GUI 轮与 Web/ACP 轮修复，并各加了能在旧代码上失败的回归测试；其余仍未修复。

严重度口径：**高** = 在攻击者预置条件下可写工作区外文件；**中** = 需要特定输入、并发或宿主行为（含跨会话 live run 的 retune、无 callId 的并发审批），或发布包元数据/契约与声明不一致；**低** = 只影响提示、排序、文档或测试空跑。

| 严重度 | 问题 | 触发条件 / 可达性 | 证据与确认方式 |
| --- | --- | --- | --- |
| 高 → **已修复（验证轮）** | **草稿/fill 文件写盘没有 realpath 包含检查**：预置的 `.dsh/workflow-drafts` 软链/junction 可以把 `writeWorkflowDraft` / `writeFillDraft` / `rewriteDraftScript` 的写入带到工作区外。初版只修了 `saved.ts` 的保存路径，`drafts.ts` 未修。影响：以插件进程权限在工作区外创建（`writeWorkflowDraft` 用 `flag:'wx'`）或覆盖（`writeFillDraft` / `rewriteDraftScript` 用 `.tmp` + rename）文件，具体取决于目标路径与进程权限。**修复**：`draftDirectory` 先 `assertDirectoryWithin` 再 mkdir、写盘前复核目录 realpath；`rewriteDraftScript` 接受根并在写前复核父目录与目标。 | 需要攻击者能预先放置 junction/软链（本地写权限，或恶意仓库检出且 VCS/OS 保留了链接）；正常空目录不触发。 | `src/host/drafts.ts:33-44,90-115`、`src/host/saved.ts:68-86`；新增 `tests/saved.test.ts` 两条 junction 回归（在旧代码上失败） |
| 中 → **已修复（验证轮）** | **UI approve 的 adjustment 失败会悬挂工具调用**：`approve` 先 `approvals.delete(id)`，再 `await applyAdjustment(...)`；模型不可解析时 `resolveRoute` 抛错，approve RPC 报错，但 `authorize` 的 promise 既不 resolve 也不 reject，UI 也无法用同一 id 重试。**修复**：非 host 的允许分支先算 adjustment，失败时保留 approval 记录并把错误抛回 RPC；调整期间被取消则返回 `{decided:false}`。 | UI-origin 审批 + `adjustment` 里的 `subagent_model` 无法解析。host-origin 路径在 `authorize` 内 await `applyHostAdjustment`，抛错会让工具调用 reject，不是悬挂。 | `src/host/service.ts:778-820`；新增 `tests/approval.test.ts` “keeps a UI approval available…”（在旧代码上失败） |
| 中 → **已修复（验证轮）** | **无 callId 的 hostPending FIFO 不轮转**：并发两个同工具、无 callId 的 `authorize` 都取 `queue[0]`，第二个会覆盖同一个 `payload.id`，第一个 present promise 永远不结算。**修复**：`presentApprovalRequest` 改为 `shift()` 取走队首，两个请求拿到两条不同的 approval。 | 两个并发同工具 `authorize` 且 dsh 未提供 `callId`、面板已订阅。宿主是否总带 `callId` 本报告未验证；单请求不触发。 | `src/host/service.ts:734-748`；新增 `tests/approval.test.ts` “gives two concurrent no-callId requests…”（在旧代码上失败） |
| 高 → **已修复（GUI 验收）** | **真实 Desktop 里 `CreateWorkflow` 审批通过后失败**：`DshDriver` 构造时直接读 `ctx.workflowStallAfterMs`；dsh 插件作用域对未 `inject` 的属性会抛 `cannot get property "workflowStallAfterMs" without inject`，Desktop 没有提供这个键，所以运行根本启动不了。测试假 ctx 一直提供该键，474 项测试全绿也抓不到。**修复**：`readStallAfterMs()` try/catch 后回默认 20 分钟。 | 任何真实 Desktop 会话里的 Create/Amend/Resume（只要构造 DshDriver）。 | `src/driver/dsh.ts:131-145,323-327`；新增 `tests/driver.test.ts` “falls back to the default stall window…”（旧代码在 setup 阶段直接抛错）；§4.7 |
| 低 → **已修复（GUI 轮）** | **聊天里的审批卡是 dsh 原生卡，不是插件的富审批卡**：聊天触发审批时只看到 dsh 原生卡“workflow create”。**修复**：插件注册 `conversation.approval.detail` 子槽（`priority:-1` 遮蔽 `dsh-client-ui-chat` 的 command 提取器），按 `callId` 通过新 RPC `approvalPreview` 取回富载荷；原生卡里显示阶段/步骤/留白/模型/并发与“应用调整”，“应用调整”只暂存、真正的允许/拒绝仍由原生卡裁决。`authorize` 在请求端口前登记预览，端口返回/取消时清理。 | 任何从聊天触发的 Create/Amend/Fill/Save/Eval 审批。 | `src/host/service.ts`（`approvalPreviews`/`approvalPreview`/`stageAdjustment`）、`src/host/index.ts`（`approvalPreview` 端点接线）、`src/client/approval.tsx`（`ApprovalDetail`、`variant='detail'`）、`src/client/index.tsx`；新增 `tests/client.test.ts` 与 `tests/approval.test.ts`、`tests/rpc.test.ts` 回归；§4.8 实测 |
| 低 → **已修复（GUI 轮）** | **产物卡片没有内联展开 Markdown 正文**：产物页只显示标题、“文档”类型与“下载产物”链接。**修复**：`ArtifactContentView` 把 `kind:'markdown'` 与 `text/markdown` 的 file-kind 都走内联 `MarkdownText`，正文包在 `.dwf-artifact-body` 里。 | markdown 产物（含 file-kind 的 `text/markdown`）。 | `src/client/artifacts.tsx`（`isMarkdownArtifact`/`artifactTextContent`/`ArtifactContentView`）；新增 `tests/client.test.ts` 回归；§4.8 实测 |
| 高 → **已修复（GUI 轮）** | **rc.3 的 activation spec 拍平后子代理启动即失败**：dsh 0.2.2-rc.3 的 `ctx.subagents.startActivation` 读 `spec.parent.id`/`spec.cwd`/`spec.agentOptions`/`spec.maxDepth`（顶层），rc.1 读 `spec.request.*`。driver 只发嵌套形态时，真实 Desktop 的每个 `agent().ask()` 都立刻以 `DriverError: Cannot read properties of undefined (reading 'id')` 失败（`spentTokens: 0`）。**修复**：同时发送顶层字段与嵌套 `request`，各版本忽略对方的多余键；`exec.agent` 若是不带 `session.header` 的工具 facade，host 用 `ctx.agents.get(agent.id)` 取回真实 live agent；`sessionPersistence.stat` 对未知 id 的抛错按“没有旧会话”处理。 | 任何真实 dsh 0.2.2-rc.3 上的子代理 ask。 | `src/driver/dsh.ts`（双形态 spec、stat 兜底）、`src/host/index.ts`（live parent）；新增 `tests/driver.test.ts` 两条、`tests/acceptance.test.ts` 一条回归；§4.8 实测 |
| 中 → **已修复（GUI 轮）** | **`AmendWorkflow` 对已完成 run 报 `missing_boundaries`**：driver 在引擎结算前写 `messageBoundary`，而引擎结算用 `putNode` 整条替换节点，边界被覆盖。**修复**：`finishAsk` 在 `askTurnEnded`/`askSubmitAttempted` 之后写边界。 | 对任何含已完成 ask 的 run 调 `AmendWorkflow`。 | `src/driver/dsh.ts`（`finishAsk`）；新增 `tests/driver.test.ts` “writes the transcript boundary after the engine settles the ask”（旧代码在断言顺序上失败）；§4.8 实测 |
| 中 → **已修复（Web/ACP 轮）** | **`dist`/`vendor` 的 `.d.ts` 仍带 `sourceMappingURL`**：构建断言只扫 js/mjs/cjs/css；发布清单包含这两棵树，其中 129 个 `.d.ts` 带注释，而对应的 `.d.ts.map` 已被删除。**修复**：`removeSourceMaps` 同时剥掉声明末尾的 `//# sourceMappingURL=…`，`assertNoSourceMapComments` 覆盖 `.d.ts`；tarball 断言扫描全部 `.d.ts`/js/css。 | 每次 build/pack 都会发生；只影响发布包里的声明文件注释，不影响运行时代码。 | `scripts/build.mjs`；`tests/packaging.test.ts` 新增“vendor declaration files carry no sourceMappingURL”；`tests/install-context.test.ts` 扫描整个 tarball |
| 中 → **已修复（Web/ACP 轮）** | **profile 安装解析不到自带 ripgrep**：`@vscode/ripgrep` 只存在于 `dsh-tool-fs-search` 的依赖树里，而 profile 不安装该包；解析落空后 `files.grep` 静默走进程内遍历，真实宿主从未用上 rg。**修复**：新增 `runtimeRipgrepRoots`/`findRuntimeRipgrep`，从 `process.resourcesPath`（Electron）与可执行文件旁的 `app.asar.unpacked/dsh/node_modules/@vscode/ripgrep-<platform>-<arch>/bin/rg(.exe)` 直接取二进制。 | 任何真实 dsh 运行时里的 `files.grep`；普通 Node 测试进程没有 `resourcesPath`，仍走回退。 | `src/driver/world.ts`（`resolveBundledRipgrepPath`、`runtimeRipgrepRoots`、`findRuntimeRipgrep`）；新增 `tests/world.test.ts` 两条回归；§4.9 用 lookahead 反证 |
| 低 → **已修复（Web/ACP 轮）** | **UI 选择不会跨刷新/跨会话恢复**：`rememberRun` 只写模块内 Map，运行标签页在 reload 后丢失身份；工作流中心切回会话时总落到列表第一项。**修复**：`lastRunFor` 先读内存再读 `localStorage`；中心用“带会话标签的 selection”，切换会话时先解析该会话记住的 run；`center-tab` 也持久化。 | Web/Desktop 渲染器 reload、面板会话切换。 | `src/client/index.tsx`（`LAST_RUN_PREFIX`、`lastRunFor`、`selection`）；新增 `tests/client.test.ts` 持久化用例；§4.9 reload/切换实测 |
| 低 → **已修复（Web/ACP 轮）** | **标签页没有方向键导航，状态变化不进入活区**：tablist 只有 `role=tab` 与 roving tabIndex，无 Arrow/Home/End；运行状态更新只改可见文本，读屏不会播报。**修复**：新增 `a11y.ts`（`tabListTarget`/`activateTabKey`/`focusTab`），中心与运行详情 tablist 共用；运行详情与中心加 `role="status" aria-live="polite"` 的 sr-only 状态区，审批错误 `role="alert"`、暂存结果 `aria-live`；≤520px 增加布局规则与 `.dwf-sr-only`。 | 键盘用户与读屏用户；窄屏（≤520/760px）。 | `src/client/a11y.ts`、`src/client/index.tsx`、`src/client/run-detail.tsx`、`src/client/approval.tsx`；新增 4 条 client 断言；§4.9 实测 ArrowLeft 产物→事件、420×900 无横向溢出 |
| 中 → **已修复（2026-11-18）** | **Fill 的 `path` 字节语义与官方不同**：现已改用 `readFillScriptFile` 按 UTF-8 原样读取、保留 `/* zcode-workflow` 块并在空文件/不可读时抛出 `workflow_fill_file_unreadable`，同时保留工作区 `realpath` 包含检查（有意加固）。 | `FillWorkflowHole` 使用 `path` 来源时。 | `src/host/drafts.ts`（`readFillScriptFile`）、`src/host/service.ts`、`tests/service.test.ts` |
| 中 → **已修复（2026-11-18）** | **Amend 同字节检查无条件执行**：现仅在 `max_concurrency === undefined && subagent_model === undefined` 时触发 `script_unchanged`。 | Amend 使用同字节 `path` 且附带 `max_concurrency`/`subagent_model`。 | `src/host/service.ts`、`tests/service.test.ts` |
| 中 → **已修复（2026-11-18）** | **Amend 省略 `path` 时无条件沿用旧 `scriptPath`**：沿用前重读 `oldMeta.scriptPath` 校验字节仍一致；若文件已改或不可读则丢弃旧路径并写入新草稿。 | Amend 不带 `script`/`path` 且磁盘旧草稿已被用户编辑。 | `src/host/service.ts`、`tests/service.test.ts` |
| 中 → **复核纠正（2026-11-18）** | **Amend 审批与 live retune**：离线模式仍保留“同会话拥有且非用户停止且未引入新 provider 时免问”（本地差异）；**而 live `max_concurrency`-only retune 原生 ZCode `3.18.2` 即为无弹窗跨会话调并发**（见 `amend-workflow-permission.test.ts:1436`），并在落入已结算竞态时已按官方补齐 `workflow_run_settled`（非本会话拥有或 `user` 停止时拒绝）。 | 仅离线同会话 Amend 与官方 `alwaysAsk` 不同；live retune 已对齐。 | `src/host/service.ts`、`src/host/approval-policy.ts`、`tests/service.test.ts`；官方 `amend-workflow-permission.test.ts:1436` |
| 中 → **已修复（2026-11-18）** | **List 排序与 `updatedAt` 不符合官方**：`runs` 表新增并自动迁移 `time_created` / `time_updated`（含索引 `runs_cwd_updated`），在状态/用量/并发/脚本变更与事件追加时刷新，按 `coalesce(time_updated, 0) DESC, rowid DESC` 排序；`List`/`Get` `createdAt`/`updatedAt` 优先读取列值。 | 多 run 列表排序与 `updatedAt` 实时推进。 | `src/journal/sqlite.ts`、`src/host/snapshot.ts`、`src/host/service.ts`、`tests/journal.test.ts`、`tests/service.test.ts` |
| 中 → **已修复（2026-11-18）** | **actor `escalate` 支持官方可选 `context` 字段**：工具 Schema、`DshDriver.onQuestion`、`WorkflowService.escalate`、`QuestionRecord`、tool/UI 快照与 `<workflow-escalation>` 通知全链路透传。 | actor 发起提问附带调研上下文时。 | `src/driver/dsh.ts`、`src/host/service.ts`、`src/host/notifications.ts`、`tests/driver.test.ts`、`tests/service.test.ts` |
| 中 → **已修复（2026-11-18）** | **完成/留白/提问/卡顿通知对齐官方 XML 与 120k 上限**：新增 `src/host/notifications.ts`，实现 `<task-notification>`（含 `<result>`、`<reports>`、`<artifacts>`、`providerStop` `<error>` 与 `deliveryGuidance`）、`<workflow-hole>`、`<workflow-escalation>`、`<workflow-stall>` 与 `120_000` 字符预算，并抑制 `superseded` 运行冗余通知。 | 所有运行事件通知。 | `src/host/notifications.ts`、`src/host/service-helpers.ts`、`src/host/service.ts`、`tests/service.test.ts`、`tests/integration.test.ts` |
| 低 → **已修复（2026-11-18）** | **`GetWorkflowRun.artifacts` 按 `primary` 稳定置顶**：通过 `primaryFirstArtifacts` 对快照 `artifacts` 排序。 | 单次 run 发布多份 artifact 且存在 `primary: true` 时。 | `src/host/notifications.ts`、`src/host/snapshot.ts`、`tests/snapshot.test.ts` |
| 低 → **已修复（2026-11-18）** | **Create 的 `path` 来源编译失败点名提交文件与 `path:L:C` 坐标**：`compileFailureResponse` 区分 `draft` 与 `path` 并输出文件名、坐标与 `path` 提示。 | Create 使用 `path` 来源且编译失败时。 | `src/host/service-helpers.ts`、`src/host/service.ts`、`tests/service.test.ts` |
| 低 | **Save/Create 的模型面 JSON Schema 比官方窄**：本地 `SaveWorkflow` 只有 8 个键，`CreateWorkflow.saved` 只有 name/args/scope；官方 `SaveWorkflowInputSchema` 含 `path/overwrite/shadowing`，`CreateWorkflowSavedSourceSchema` 含 `path`。 | 模型想直接传 `path/overwrite/shadowing` 或 `saved.path` 时；本地这些字段由 `plan()` 派生或根本不存在。 | `src/host/tool-contracts.ts:66-75,555-580`；官方 `save-workflow.ts:90-101`、`create-workflow.ts:52-73,201` |
| 低 → **已修复（2026-11-18）** | **Eval 拒绝空 `code`/`path` 及非整数或越界 `timeoutMs`**：`validateEvalInput` 在 `validateToolInput` 与 `service.snippet` 两层均按官方 `1000..600000` 范围与整数校验拒绝。 | 传入空串、浮点数或 `<1000`/`>600000` 的 `timeoutMs`。 | `src/host/service-helpers.ts`、`src/host/index.ts`、`src/host/service.ts`、`tests/host.test.ts`、`tests/service.test.ts` |
| 低 | **所有脚本 `path` 来源强制工作区 realpath**：官方 `resolveWorkflowScriptFilePath` 接受绝对路径、不做包含检查；本地 `readWorkflowScriptFile`/`readFillScriptFile` 会拒绝工作区外路径。这是**有意加固**，不是待修缺陷；列在这里是为了与官方行为区分。 | 任何 Create/Amend/Fill/Save/Eval 使用工作区外的 `path`。用户应把脚本放在工作区内。 | `src/host/drafts.ts`；官方 `.research/ZCode/apps/zcode-cli/packages/core/src/tool/handlers/workflow-path-source.ts:47-49,63-68` |
| 低 → **已修复（2026-11-18）** | **实时 `runForProject` 拒绝 `NULL cwd` run**：会话打开时若库中某 run 缺失 `cwd`，不再视为当前项目可见。 | 仅旧数据/测试种子缺失 `cwd` 时。 | `src/host/service.ts`、`tests/service.test.ts` |
| 低 → **已修复（2026-11-18）** | **`tests/saved.test.ts` 软链测试权限不足时显式 `context.skip()`**。 | 无 symlink 权限的 Windows 环境。 | `tests/saved.test.ts` |
| 低 → **已修复（2026-11-18）** | **`docs/02-zcode-analysis.md:158` 已移除过时顶层 `spentTokens` 字段说明**。 | 文档一致性。 | `docs/02-zcode-analysis.md:158` |
| 低（文档/运维） | **`research/source-lock.json` 仍记录 dsh `0.2.2-rc.1`**，与 README/docs 记录的 rc.3 不一致；该文件不在本轮工作区，文档已将其列为待刷新项。 | 只影响版本追溯。 | `research/source-lock.json:35,62`；本次复读文件 |
| 低（仓库状态） | **`.dsh/skills/dynamic-workflows/SKILL.md` 的删除无法从 git 验证**：该路径从未被 git 跟踪；只能确认当前工作区不存在 `.dsh` 目录。 | 只影响改动审计。 | `git ls-files` 无记录；`ls .dsh` 不存在；本次 git 检查 |

`129` 个 `.d.ts` 的可复现命令（本报告实际运行，输出 `{"total":129,"hit":129}`）：

```bash
node -e "const fs=require('fs'),path=require('path');let total=0,hit=0;function walk(d){let es;try{es=fs.readdirSync(d,{withFileTypes:true})}catch(e){return}for(const e of es){const p=path.join(d,e.name);if(e.isDirectory()){if(e.name==='node_modules')continue;walk(p)}else if(p.endsWith('.d.ts')){total++;if(fs.readFileSync(p,'utf8').includes('sourceMappingURL'))hit++}}}walk('vendor');walk('dist');console.log(JSON.stringify({total,hit}))"
```

### 5.3 后续建议

**P0（发布前应先处理）**

1. ~~给 `drafts.ts` 的目录创建与写入补 `realpath` / `assertContained`~~ **已完成（验证轮）**：`draftDirectory`、`rewriteDraftScript` 已复核；新增两条 junction 回归测试。
2. ~~`approve` 在 `approvals.delete(id)` 之前完成 adjustment 计算，或 catch 异常后把 approval 放回 Map~~ **已完成（验证轮）**：失败时保留记录并把错误抛回 RPC；新增非法 `subagent_model` 的 approve 回归测试。
3. ~~`presentApprovalRequest` 改为 `shift` 取队列~~ **已完成（验证轮）**：新增两个并发无 callId 审批的回归测试，断言各自 resolve 且 Map 不互相覆盖。
4. ~~修复真实 Desktop 的 `workflowStallAfterMs` 抛错~~ **已完成（GUI 验收）**：`readStallAfterMs()` 兜住未 inject 属性的抛错并回默认值；新增 driver 回归测试。
5. ~~适配 dsh 0.2.2-rc.3 拍平的 activation spec，并在未知 id 的 `sessionPersistence.stat` 抛错时回退到新会话~~ **已完成（GUI 轮）**：双形态 spec + stat 兜底 + live parent 解析；三条回归测试。
6. ~~在引擎结算之后写 `messageBoundary`，修复 `AmendWorkflow` 的 `missing_boundaries`~~ **已完成（GUI 轮）**：`finishAsk` 调整写入顺序；回归测试断言写入晚于结算调用。
7. ~~聊天审批卡接入插件富详情（`conversation.approval.detail` + `approvalPreview`）与内联 Markdown 产物正文~~ **已完成（GUI 轮）**；见 §5.2 对应行。
8. ~~把 `.d.ts` 纳入 `assertNoSourceMapComments`，或构建后剥掉 vendor `.d.ts` 末尾的 `sourceMappingURL`；在 `packaging`/`install-context` 测试里扫描 tarball 所有文本文件。~~ **已完成（Web/ACP 轮）**：`removeSourceMaps` 剥注释，断言覆盖 `.d.ts`；tarball 扫描全部文本文件。
9. ~~profile 安装下的真实 ripgrep 解析~~ **已完成（Web/ACP 轮）**：`runtimeRipgrepRoots`/`findRuntimeRipgrep` 从 `app.asar.unpacked` 取平台二进制；lookahead 反证 rg 真的在跑。
10. ~~跨刷新/跨会话的选择恢复、标签方向键与活区、窄屏布局~~ **已完成（Web/ACP 轮）**：localStorage 持久化 + `a11y.ts` + ≤520px 规则；Web GUI 实测。

**P1（官方语义对齐——已于 2026-11-18 完成）**

5. ~~Fill 的 `path` 改为原样字节读取，保留空文件拒绝~~ **已完成**：`readFillScriptFile` 原样读取 UTF-8、保留 `/* zcode-workflow` 块、空文件报 `workflow_fill_file_unreadable`（保留工作区 `realpath` 包含加固）。
6. ~~Amend 条件 `script_unchanged`、沿用前旧 `scriptPath` 复核、live retune 已结算门禁~~ **已完成**：同字节检查限 `max_concurrency === undefined && subagent_model === undefined`；省略 `script`/`path` 先比对 `oldMeta.scriptPath`；已核对官方 `amend-workflow-permission.test.ts:1436` 允许 live 跨会话无弹窗热调并补齐 `workflow_run_settled`；离线同会话免问保留为显式本地策略。
7. ~~List 为 runs 表增加 `time_created/time_updated`，写路径同步刷新，按 `time_updated` 倒序~~ **已完成**：自动迁移列与索引，更新路径与事件追加刷新，快照直读列值。
8. ~~`escalate` 增加 `context?: string` 全链路透传~~ **已完成**：`DshDriver` → `WorkflowService.escalate` → `QuestionRecord` → tool/UI 快照与 `<workflow-escalation>`。
9. ~~完成/留白/提问/卡顿通知按官方 XML 与 120k 预算生成~~ **已完成**：新增 `src/host/notifications.ts`，抑制 `superseded` 冗余完成通知。

**P2（低风险差异/文档/语言包）**

10. ~~`GetWorkflowRun.artifacts` 按 `primary` 置顶排序~~ **已完成**（`primaryFirstArtifacts`）。
11. 保持 `SaveWorkflow` / `CreateWorkflow.saved` 的收窄 schema 与服务端 `plan()` 派生行为（已写入 README/docs）。
12. ~~Eval 拒绝空 `code/path` 及非整数或越界 `timeoutMs`~~ **已完成**（`validateEvalInput`）。
13. ~~明确实时 `runForProject` 拒绝 `NULL cwd` run~~ **已完成**。
14. ~~修正 `docs/02-zcode-analysis.md:158` 顶层 `spentTokens` 与 `tests/saved.test.ts` `context.skip()`~~ **已完成**（仅 `research/source-lock.json` 因只读保留未动）。
15. ~~补齐全部 8 套 DSH UI locale（`de`/`en`/`es`/`fr`/`ja`/`pt`/`ru`/`zh`）~~ **已完成**。
16. 上游 convergence 的 10s 阈值与本机性能相关；保留“本机基线失败”的说明，不改 vendored 测试。

**独立验收建议**

17. ~~跑一次真实 `ctx.approval` waterfall 与 audit（含允许/拒绝/取消）~~ **已完成（插件 `ApprovalService` 全分支）**：`tests/acceptance.test.ts` 现覆盖 `allowed-once`、Save 审批、`rejected` 与 `cancelled` fail-closed；ACP stdio `allow_once` 已实测（§4.9），live ACP reject/cancel 传输层与 HTTP MCP 仍未实测。
18. 在 Desktop/Electron 上持续核对真机交互体验与管理员权限下的 Narrator 朗读。

### 5.4 常见追问（正文回答）

- **官方对照的精确基线是什么？** ZCode 3.18.2，提交 `fec9759`（`README.md:3`）；dsh 运行版本 rc.3，`.research/dsh` 是 rc.1 快照。peer/devDeps 的 rc.1 是兼容窗口下界/测试固定版本，不是官方行为基线。
- **524 和 24 能相加吗？** 不能。21 个测试文件包含 `tests/parity.test.ts`；524 已包含 parity 的 24 项。全仓唯一总数是 524（524 passed、0 skipped）；上游 2,148 是另一套。
- **当前还有哪些本地与 ZCode `3.18.2` 的保留差异？** 仅剩有意识保留/收窄项：工作区 `realpath` 包含检查、`Draft`/`Fill` 文件命名、离线同会话非 user 停止且不引入新 provider 时的 `AmendWorkflow` 免问，以及 `SaveWorkflow`/`CreateWorkflow.saved` 的服务端派生收窄 schema；此前差异清单里的 P1 通知/上下文/Amend/Fill/List 与 P2 Eval/`primary`/空 `cwd`/`Create path` 报错/8 种 locale 均已于 §4.11 对齐补齐。
- **这个插件现在能发布/给用户用吗？** 本报告不能作为发布放行依据，但 P0 与插件侧 P1/P2（除 `research/source-lock.json` 与产品有意收窄项外）均已完成并全绿（524 passed / 0 skipped）；仍受 DSH 宿主制约的项为 Desktop 卸载、Narrator ETW 音频捕获、live ACP 拒绝/取消传输、以及 `windows-acl`/`approval:never` 宿主策略。是否发布由维护者决定。
- **草稿软链是“高”，现在修了吗？** 修了。`draftDirectory` 在 mkdir 前复核最近的已存在祖先、写盘前复核目录 realpath；`rewriteDraftScript` 带根复核父目录与目标。两条 junction 回归测试在旧代码上失败、在新代码上通过。`saved.ts` 的同类问题初版已修。
- **上游失败是不是本机既有问题？** 不能断言。三轮运行都失败（初版 10,897/12,314，验证轮次 11,319/13,385，本轮 14,600），且 vendor 未改，所以不是本轮代码改动的功能失败；但没有通过基线/CI 记录，不能证明是历史既有问题。详见 §4.3。
- **21 个 RPC 端点具体是哪些？** 见 §3.1 的清单；权限动作是 `dshWorkflow/<endpoint>`，变更端点还要求 `interactions === 'answer'`，`call` 以内部 endpoint 再鉴权。错误码映射见 §3.1。
- **“apply-ready”是什么意思？** 通过 `ctx.plugin` 激活真实插件，再用注册工具的 `execute` 调用（技能门、参数校验、预算都生效），不是直接调 service。11 个 acceptance 用例（0 skip，含真实 `ApprovalService` allow/reject/cancel）在 `verify` 的 21 个文件里。
- **真实 dsh-user-approval 和 Desktop 谁做、什么时候做？** 真实 `ApprovalService` 的 waterfall/audit（含 allow/reject/cancel）、插件 Save 审批、ACP stdio 的允许分支与 Desktop/Web 真机链路都已验收。剩余 live ACP 拒绝/取消传输、HTTP 变体、Narrator ETW 音频与 Desktop 卸载没有排期。
- **path 强制工作区 realpath 是策略还是偏差？** 有意策略，不是缺陷；它会影响所有脚本 `path` 来源，用户应把脚本放在工作区内。列在 §5.2 是为了与官方“接受绝对路径”的行为区分。
- **8 种 locale 现在情况如何？** 已全部补齐并注册 `de`、`en`、`es`、`fr`、`ja`、`pt`、`ru`、`zh` 共 8 套词典（与 `en.json` 1:1 键对齐），并通过 `tests/locale.test.ts` 与 `tests/install-context.test.ts` 构建打包检验。
- **2KB 通知上限还存在吗？** 已移除并升级为 `120,000` 字符（`TASK_NOTIFICATION_MAX_CHARS`），现按 ZCode `3.18.2` 结构化 XML 生成 `<task-notification>`、`<workflow-hole>`、`<workflow-escalation>` 与 `<workflow-stall>`（并抑制 `superseded` 冗余通知）。

Run: dwfrun-7822e897-3ddd-4612-bff8-170f2ae0ce1a

### 4.10 Web GUI（`dwf-web` / `dsh 0.2.2-rc.3`）三轮真机验证与修复（2026-11-18）

- 安装包 `dsh-workflow-0.1.0-web16.tgz` 到 scratch profile `dwf-web`，`node scripts/verify-profile.mjs --profile dwf-web` 通过。
- **修复并真机验证通过**：
  1. **浅/深色主题与窄屏布局**：将 `--dwf-*` 变量从 `:root` 移至插件根容器以正确继承 `body` / `body[data-ds-dark-theme]` 上的 `--dsw-alias-*`，改用 `color-mix` 与主题化高亮 token；将 32px 整行 pill 规则限定于 `.dwf-pill-md` / `.dwf-pill-row`；修复 `<=520px` 窄屏与 `390x844` 移动端头部换行。
  2. **禁用主按钮可读性**：将 `.dwf button` 等 reset 包装为 `:where(...)`，避免 `(0,1,1)` 覆盖 `(0,1,0)` `.dwf-btn-primary`；真机检查 `GUI 留白等待` 中禁用的 `补全留白` 按钮在浅/深色主题下清晰可读。
  3. **时间线首站误溢出与留白去重**：`computeLedges` 仅在 `scrollLeft > 0` 时判定左侧溢出，消除 `intake` 上的虚假 `+1` 徽标；`rebuildHoles` 按 `${siteId}@${ordinal}` 去重；时间线水平视图统一过滤 `waitingQuestions`。
  4. **跨会话预览与多行结果格式**：`ui` 列表投影补充 `ownerSessionId`，`RunDetail` 用拥有会话 ID 代理读取 `LiveActorTranscript` 与 `WorkflowArtifactTilePreview`；`ResultBody` 对字符串化 JSON 与多行文本分别解析或按 Markdown 渲染；清理 `details.dwf-step` 重复边框。
  5. **Actor 抄本定位**：`WorkflowService.transcript()` 同时匹配 `sessionId` 与 UI 传入的 `${siteId}@${ordinal}`（未分配子会话时返回空事件列表）；真机点击 `GUI 长任务` 的 `writer` 完整渲染 15,011 字符会话且零报错。
  6. **技能注册 `source`**：`ctx.skills.register` 显式传入 `source: 'bundled'`；真机 `/workflow` 会话调用 `skill({"name":"dynamic-workflows"})` 成功加载，未再出现 `source must be a string`。
- **端到端审批与运行时边界观测**：
  - `工作区内修改` 模式下，真机弹出 `CreateWorkflow` 富审批详情（`1 个阶段`、`1 个代理`、`并发数: 14`）并可点 `允许一次`，TurnCard 与右侧栏 `工作流运行` tab 正常打开并展示停止原因；但因无控制台 Windows 进程树触发 DSH 内置 `windows-acl` 限制（`STATUS_DLL_INIT_FAILED` / `worker-exit: Node process exited (1, signal null)`），`workspace-write` 下 `ptcRuntime` 未能完成实跑（在直接调测中 `danger-full-access` 可返回 `value: 3`）。
  - 切换为 `完全权限`（`danger-full-access`）时，`dsh-permission-presets` 同捆设置 `approval: 'never'`，DSH `ApprovalService.decide()` 按 fail-closed 契约确定性拒绝 `CreateWorkflow`（`Workflow declined by the user`）。

### 4.11 ZCode `3.18.2` 语义对齐、8 语言与真审批拒绝/取消加固（2026-11-18）

- **结构化 XML 通知与 120k 上限（`src/host/notifications.ts`）**：对齐官方 `<task-notification>`（含 `<result>`、`<reports>`、`<artifacts>`、`providerStop` `<error>` 与 `deliveryGuidance`）、`<workflow-hole>`（含 `draftPath:L` / `before` / `after` / `type` / `prompt`）、`<workflow-escalation>`（含可选 `<context>`）与 `<workflow-stall>`（`run-stalled` 事件直出），采用 `TASK_NOTIFICATION_MAX_CHARS = 120_000` 并抑制 `superseded` 冗余完成通知。
- **工具与仓储契约补齐**：
  - `escalate` 支持可选 `context`（`src/driver/dsh.ts` → `QuestionRecord` → 快照与通知）；
  - `AmendWorkflow` 仅在两项设置皆未传时检查 `script_unchanged`，省略 `script`/`path` 时复核 `oldMeta.scriptPath` 字节一致性，并在 live retune 落入已结算竞态时拒为 `workflow_run_settled`（非本会话拥有或 `user` 停止）；另复核官方 `amend-workflow-permission.test.ts:1436` 确认 live 跨会话 retune 原生即免弹窗；
  - `FillWorkflowHole` `path` 改为 `readFillScriptFile` 按 UTF-8 原样读取（保留 `/* zcode-workflow` 块）并在空文件时拒绝 `workflow_fill_file_unreadable`（保留工作区 `realpath` 防逃逸）；
  - `SqliteJournal` 自动迁移 `runs.time_created` / `time_updated` 与 `runs_cwd_updated` 索引并在状态/用量/并发/脚本更新及事件追加时刷新，按 `coalesce(time_updated, 0) DESC, rowid DESC` 排序；`runForProject` 在实时会话中拒绝 `NULL cwd` 记录；
  - `EvalWorkflowSnippet` 通过 `validateEvalInput` 严格校验空串及非整数或超出 `1000..600000` 的 `timeoutMs`；
  - `GetWorkflowRun.artifacts` 通过 `primaryFirstArtifacts` 置顶 `primary`；`CreateWorkflow` `path` 编译失败通过 `compileFailureResponse` 点名提交文件名与 `path:L:C`；
  - 同步清理 `tests/saved.test.ts` 无权限软链 `context.skip()` 与 `docs/02-zcode-analysis.md:158` 过期顶层 `spentTokens`。
- **8 种 UI locale 与真实 `ApprovalService` 全分支**：新增 `de`、`es`、`fr`、`ja`、`pt`、`ru` 共 6 份字典并在客户端注册全部 8 套（`tests/locale.test.ts` 1:1 键检验 + `tests/install-context.test.ts` 整包验证）；`tests/acceptance.test.ts` 新增真实 `ApprovalService` `rejected` 与 `cancelled` fail-closed 验收。
- **全量校验通过（2026-11-18）**：`node scripts/verify.mjs` exit 0（**21 个测试文件 / 524 passed / 0 skipped**，parity 24 passed，快照 `3cc8ddc3ab3f` / `6003 bytes`）；`node scripts/install-profile.mjs --context` exit 0（10 passed）。

### 4.12 ZCode 风格同意工作流、设置页与主会话沙箱/权限/模型一致性增强（2026-11-18）

- **持久化设置仓储与全球/插件设置页（`src/host/settings.ts`、`src/client/settings.tsx`）**：
  - 新增 `WorkflowSettingsStore`（存储于 `~/.dsh/dsh-workflow/settings.json`，`:memory:` / 测试目录隔离），持久化 `triggerMode`（`alwaysOn` | `onDemand` | `disabled`）、`approvalMode`（`ask` | `alwaysAllow`）、`defaultSubagentPermission` 与 `defaultSubagentModel`。
  - 在工作流中心新增 **设置** 标签页，同时通过 `ctx.slots.inject('settings.section' / 'settings.section.icon')` 注册进 DSH 全局设置弹窗，并更新全部 8 套 locale 词典。
- **ZCode 确认工作流与触发门控（`src/host/index.ts`、`src/host/service.ts`、`src/client/index.tsx`、`src/client/approval.tsx`）**：
  - `WorkflowTurnCard`（`conversation.chat.turnTail`）直接渲染待处理 `ApprovalCard`（支持启动前调节 `subagent_model`、`subagent_permission`、`max_concurrency`、`allowSession` 与 `refine`）；`ctx.on('approval/request', ..., { prepend: true })` 优先投影确认请求。
  - `approvalMode: 'alwaysAllow'` 跳过确认提示；`danger-full-access`（`approval: 'never'`）在存在订阅面板的交互 GUI 会话中保留 ZCode 确认卡而非被 `ApprovalService.decide()` 直接拒掉（无订阅面板的 headless CLI 仍按原契约 fail closed）。
  - `triggerMode: 'onDemand'` 在 `agent/created` 时通过作用域 `agent.ctx.tools.restrict({ deny })` 禁用未激活会话的工作流工具并在 `execute()` 二次守卫，输入 `/workflow` 或从 UI 发起后激活该会话；`'disabled'` 禁用工具并让 `/workflow` 直接返回提示而不调用 `agent.followup`。
- **主会话沙箱、项目 `cwd` 与模型同步及实时调控（`src/driver/world.ts`、`src/driver/dsh.ts`、`src/client/run-detail.tsx`、`src/host/rpc.ts`）**：
  - `WorkflowService.resolveRoute` 读取 `parent.model.current()` / `model/selection`（不再滞后于初始 `agent.options`），缺省时优先套用设置中的 `defaultSubagentModel`，并在多 provider 重名时优先当前 provider。
  - `World`、`DshProgramExecutor` 与 `DshDriver` 对子会话统一下发 `cwd`、`sandbox/mode` 与 `model/selection`（通过 `agent.model.select` / `session.append('sandbox/mode')`），监听主会话 `session/event` 实时跟随，并在 `RunDetail`（含运行级与每个 Actor 控件）及 RPC 扩展 4 个命名端点（`settings`、`updateSettings`、`configureRun`、`configureActor`，共 26 个命名端点）上开放主会话调控子代理权限与模型。
- **真机 `dsh 0.2.2-rc.3` 兼容性修复与实测补充（`web18`，2026-11-18）**：
  - **`ctx.subagents.drainChildren` 缺失防护（`src/driver/dsh.ts`）**：真机运行 `AmendWorkflow` 时因触发 `cancelAsk` 调用 `this.ctx.subagents.drainChildren` 抛出 `TypeError: this.ctx.subagents.drainChildren is not a function` 导致宿主进程退出。已抽出共享 `drainActorChild` 统一检查 `typeof this.ctx.subagents?.drainChildren === 'function'`（覆盖 `performOnce`、`cancelAsk`、`releaseActor`），并新增 `tests/driver.test.ts` 回归。
  - **聊天 `turnTail` 属性透传与跨会话/冷会话调控修复（`src/client/index.tsx`、`src/client/run-detail.tsx`、`src/host/dispatch.ts`、`src/host/service.ts`）**：`conversation.chat.turnTail` 的 `inject` 改为仅在收到非空 `sessionId` 时覆写，避免空参数 `inject()` 用 `undefined` 覆盖 `slotProps.sessionId`；同时允许 `configureRun`/`configureActor` 与 `RunDetail` 对项目内任意 run（含冷会话字符串回退）开放配置并补充回归测试。
  - **真机 `dwf-web`（`dsh-workflow-0.1.0-web18.tgz`）实测结果**：
    1. 全局设置（账号菜单 → 设置 → `工作流`）与工作流中心 `#dwf-center-tab-settings` 均正确渲染 4 组配置并即时持久化（`已保存`）。
    2. 工作流中心对既有 run `GUI 验收` 验证 `[data-testid="workflow-run-config-toggle"]` 与 `参与者` 下 `[data-testid="actor-config-actor#1@1"]`，切换 `read-only` 后 `[data-testid="run-sandbox-badge"]` 与 actor 芯片均实时更新并在还原 `inherit` 后恢复。
    3. 会话切至 `完全权限`（`danger-full-access`）后执行 `/workflow`：不再触发 `"Workflow declined by the user"`，工作流中心渲染完整 `ApprovalCard`（含 `approval-permission-control`、`approval-concurrency-control`、`workflow-timeline`），点击 `仅本次允许` 后完整跑通 `dwfrun-798ad7d9-cea7-4bb5-8552-c7dddcfb517a`（`已完成`、`1 个子代理 · 1/1 步 · 12,260 tokens`，结果 `answer = 5`），服务全程零未捕获异常。
    4. `triggerMode: 'disabled'` 下执行 `/workflow 测试禁用`，`POST /api/commands/execute` 返回 `Workflow trigger mode is disabled in settings (triggerMode: disabled)...` 且未产生运行记录，随后恢复默认设置。
    5. 观测到的宿主 UI 边界：在 `dsh-web 0.2.2-rc.3` 聊天视图中，挂起审阅与运行期间未见 `conversation.chat.turnTail` 挂载（审阅通过工作流中心完成），且 `/api/commands/execute` 返回 `{ kind: 'success', text }` 而无 `agent.followup` 时宿主 UI 未弹出可见Toast或聊天消息。
- **最新全量校验结果（2026-11-18）**：`node scripts/verify.mjs` 退出码 **0**（`build` + 两次 `tsc` + **21 个测试文件 / 536 passed / 0 skipped** + parity 24 passed，契约快照 `5094c03a509d` / `5769 bytes`）；`node scripts/install-profile.mjs --context` 退出码 **0**（**10 passed**）；`dwf-web` 与 `desktop` profile 均已安装 `dsh-workflow-0.1.0-web18.tgz` 并通过 `verify-profile.mjs`。
