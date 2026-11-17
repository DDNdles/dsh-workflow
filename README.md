# dsh-workflow

在 DeepSeek Harness 中实现 ZCode Dynamic Workflow。功能基线为 ZCode `3.18.2`（提交 `fec975905a2abd4c07e35c40d51fa097a2258ec9`），运行基线为本机 dsh `0.2.2-rc.3`。

当前阶段：**代码级交付 + 本地自测 + 真实 dsh 运行时、Desktop GUI 与 Web GUI 验收**（2026-11-17，以 `node scripts/verify.mjs` 为准，21 个测试文件 / 505 passed / 0 skipped）。模型面契约、草稿/保存路径、审批策略与安装校验按本文件描述实现；真实 dsh `0.2.2-rc.3` headless 运行时已激活插件并调用 `GetWorkflowRun`，真实 `ApprovalService` 的 waterfall/audit 与插件 Save 审批已验收。真实 Desktop 里已验收：Create 审批（含插件富审批详情与并发/模型调整）、留白挂起与 `FillWorkflowHole`、真实 provider（`magpie/group/deepseek-v4.1-flash`）的子代理执行、`AmendWorkflow`（含缓存 `resumedFrom`）、GUI 的停止/恢复、Markdown 产物内联正文、运行详情/时间线/源码/已保存。真实 dsh Web GUI（scratch `dwf-web` profile）里已验收：同名产物 v2→v1 版本切换、跨会话选择与刷新恢复（localStorage）、标签方向键/活区语义、420×900 窄屏无横向溢出；ACP stdio 传输下完整审批会话（skill → CreateWorkflow → `session/request_permission` → 运行完成）、真实 `@vscode/ripgrep`（正例 2 命中；lookahead 由 rg 报 `regex parse error`）、真实 journal 的 `VACUUM INTO` 备份 + 恢复演练均已完成；Desktop profile 已用 `npm pack` 产物重装（`verify-profile --profile desktop` 通过）。Desktop 重启后恢复的 run 标签页在所属会话未打开时也能直接渲染详情（只读端点按会话 id 直读 journal），运行详情 tablist 的方向键/Home/End/环绕与 `aria-live` 映射已在真实 Electron 窗口核对（live region 在 UIA 侧为 `LiveSetting=1`）；仍未录制 Narrator 的朗读音频（其 ETW 需要管理员）。不得把当前状态称为“完整复刻”。

## 版本基线

| 对象 | 版本 | 证据 |
| --- | --- | --- |
| dsh 运行版本 | `0.2.2-rc.3` | 本机 `resources/app.asar` 的 `package.json` 读出 `@deepseek-ai/dsh-desktop 0.2.2-rc.3`；`dsh --version` 输出 `0.2.2-rc.3`；`~/.dsh/profiles/desktop/.plugin-manager/logs/operation-00mDnc/pnpm.log:13` 以 `dsh 0.2.2-rc.3` 做兼容性判断 |
| ZCode 功能基线 | `3.18.2`，提交 `fec975905a2abd4c07e35c40d51fa097a2258ec9` | `.research/ZCode/package.json` 的 `name: zcode`、`version: 3.18.2`；版本锁 `research/source-lock.json` |
| 插件兼容范围 | `engines.dsh: ">=0.2.2-rc.1 <0.3.0"` | `package.json` 的 `engines.dsh`；以 `dsh --version` 实际版本校验 |

`.research/dsh/` 的提取快照采集于 2026-11-13，记录的是 `0.2.2-rc.1`；`research/source-lock.json` 目前仍写 rc.1。运行时在 2026-11-16 升级到 rc.3，2026-11-17 复核仍为 rc.3；刷新快照与版本锁属于调研/打包工作区，不在本文档范围。详见 [版本与证据](docs/00-sources.md)。

## 与官方 Agent Team 的关系

本插件**不依赖、也不声称保留或启用**官方 Agent Team。本机 desktop profile 的 `dsh.profile.bundles` 列表（`~/.dsh/profiles/desktop/package.json:17-37`）不含任何 `agent-team` 项；提取到的 `dsh-experimental-agent-team-profile/cordis.patch.yml` 只是安装包内未被该 profile 选中的可选 bundle。

workflow 只使用 `ctx.subagents` 的 activation 容量与会话能力。如果某个 profile 自行挂载了 Team，两者共享 `maxActiveSubagents`（默认 8）的进程级容量；本插件不把 actor 加入团队 roster，也不做 Team 的 live 验收。

## 安装与升级

安装入口统一为 `node scripts/install-profile.mjs --context`（等价于 `npm run verify:install` 的默认模式）。它默认走 `--context`：构建 → `npm pack` → 用 vitest 驱动的安装校验加载打包产物，检查 Host entry 激活、`dshWorkflow` 服务、`claimsEndpoint`、10 个模型面工具和唯一一份 skill。校验依赖 `tests/install-context.test.ts` 与 `tests/mocks/dsh-llm.ts`、`tests/mocks/dsh-home-paths.ts` 的 alias，不假装裸 Node 能直接加载 `dist`。

Desktop profile 由 Electron 应用拥有，npm CLI 拒绝其 plugin-management（`.research/dsh/dsh/node_modules/@deepseek-ai/dsh/README.md:20`）。因此：

- `npm run verify:install` 默认只做 `--context` 校验，不修改 Desktop profile。
- 安装到 Desktop 必须用 Desktop 自带的命令运行时或 Plugin Manager 手工安装 `npm pack` 产物，然后重启应用。
- `npm run verify:install -- --profile desktop` 只打印手工步骤，不伪造自动化通过。
- 不再用 `dsh plugin --profile desktop` 的 `file:` 工作区依赖安装：普通 CLI 会拒绝该 profile，且过去“已安装”的副本是仓库硬链接，重建会直接改写已安装插件。

升级、卸载、诊断与常见失败见 [运维手册](docs/04-operations.md)。

## 模型面工具（10 个）

`src/host/tool-contracts.ts` 是工具名称、字段与输出预算的唯一事实源。模型面只注册以下 10 个工具：

| 工具 | 入参要点 | 输出要点 |
| --- | --- | --- |
| `CreateWorkflow` | `script` / `saved` / `path` 三源恰好一个；`name?`、`args?`、`max_concurrency?`、`subagent_model?` | `ok`、`diagnostics`、`response`、`causalityGraph?`；启动成功再加 `status:"backgrounded"`、`backgroundTaskId` |
| `AmendWorkflow` | `run_id`；`script` / `path` 至多一个（都省略=沿用前驱）；`name?`；`max_concurrency` / `subagent_model` 三态（省略=沿用、`null`=默认、值=设定） | 同 `CreateWorkflowOutput`；只改并发时带 `retuned:{runId,maxConcurrency,previous,defaultConcurrency}` |
| `FillWorkflowHole` | `run_id`、`hole_id`（站点 id，如 `hole#21b40fca`）、`script` / `path` 恰好一个 | 同 `CreateWorkflowOutput`，另带 `fill:{siteId,name,draftPath?,line?}` |
| `GetWorkflowRun` | `run_id` | `summary`、`generatedAt`、`usage`、`phases`、`subagents`、`health`、`pendingQuestions?`、`holes?`、`artifacts?`、`result?`、`error?` 等投影字段 |
| `ListWorkflowRuns` | `limit`（运行时钳到 1..50，默认 20）、`statuses?`；按当前 cwd 列项目内跨会话 run | `runs[]`（`runId`、`label`、`labelSource`、`status`、`stopReason?`、`ownedByThisSession`、时间戳、`spentTokens`）、`truncated?` |
| `ResumeWorkflowRun` | `run_id` | `{ok:true,runId,response,status:"backgrounded",backgroundTaskId}`；`superseded` 拒绝 |
| `ResolveWorkflowQuestion` | `question_id`、`answer` | `{ok:true,qid,response}`；qid 全局唯一，跨会话按项目 cwd 校验后可答 |
| `ListSavedWorkflows` | 无参数；扫描当前 cwd 的项目定义与全局定义 | `workflows[]`（平铺 `name/description/whenToUse/args/scope/path`）、`invalid?:[{path,reason}]` |
| `SaveWorkflow` | `name`、`description`、`script` / `script_path` 恰好一个、`scope` 必填、`whenToUse?`、`args?`、`run_id?` | `diagnostics`、`ok`、`response`、`name`、`scope`、`path`、`overwritten?` |
| `EvalWorkflowSnippet` | `code` / `path` 恰好一个、`timeoutMs?`（1000..600000，默认 60000） | `{ok,diagnostics,logs,response,durationMs}`；logs 100 条 × 2048 字符，顶层返回值 >256KiB 判失败 |

`StopWorkflowRun` 与 `GetWorkflowRunRoster` **不是模型面工具**：官方 3.18.2 的模型面没有它们。停止能力保留为 UI RPC（`stop`），roster 数据并入 `GetWorkflowRun` 的 `subagents` / `phases` / `health`。

## 草稿与保存路径

| 用途 | 路径 | 说明 |
| --- | --- | --- |
| 草稿目录 | `<cwd>/.dsh/workflow-drafts/` | 目录内 `.gitignore` 写 `*`；官方 `.zcode/workflow-drafts/` 的本地映射 |
| 内联脚本草稿 | `<cwd>/.dsh/workflow-drafts/<slug>-<hash8>.ts` | Create/Amend 的内联脚本在编译前写入；编译失败也返回草稿路径 |
| saved 来源工作副本 | `<cwd>/.dsh/workflow-drafts/saved-<name>-<hash8>.ts` | 作为 `scriptPath`，不覆盖用户定义 |
| 留白补全文件 | `<cwd>/.dsh/workflow-drafts/fill-<runId>-<holeId 去符号>.ts` | 被拒的补全可原地改一行后按 `path` 重提 |
| 项目保存 | `<cwd>/.dsh/workflows/<name>.dwf.ts` | 官方 `.zcode/workflows/` 的本地映射 |
| 全局保存 | `~/.dsh/workflows/<name>.dwf.ts` | 官方 `~/.zcode/workflows/` 的本地映射 |

保存文件仍以 `/* zcode-workflow` 元数据块开头；元数据形状与官方 `SavedWorkflowMetaSchema` 一致（`description` 必填，`whenToUse`、`args` 可选）。草稿命名与官方 `<slug>.dwf.ts` + `-2` 顺延不同，本地用 `<slug>-<hash8>.ts` 避免并发覆盖；这是宿主差异，不改变“草稿是模型两次提交之间的把手”的语义。

官方 fill 文件名是 `<run-slug>.<hole-slug>.dwf.ts`；本地用 `fill-<runId>-<holeId 去符号>.ts`，便于按 run 定位，诊断与通知都指向这个文件。补全成功后 run 草稿会原地重写为有效脚本、`scriptPath` 不变（与官方「The draft after a fill」一致），保留元数据块与行偏移语义；唯一的本地差异是 fill 文件名。这条差异记录在 [运维手册](docs/04-operations.md)。

## 审批策略

| 操作 | 是否询问 | 会话级允许 |
| --- | --- | --- |
| `CreateWorkflow` | 总是询问（含 yolo/plan） | 可 `allowAlways:"session"`，只影响本会话后续 `CreateWorkflow` |
| `AmendWorkflow` | 本会话拥有、且前驱不是用户亲手停下、且不引入新 provider 时免问；其余询问 | 可 `allowAlways:"session"`，只影响本会话后续 `AmendWorkflow` |
| `FillWorkflowHole` | 与 Amend 同一条 owner 规则 | 可 `allowAlways:"session"`，只影响本会话后续 `FillWorkflowHole` |
| `SaveWorkflow` | 总是询问 | **不允许**会话级放行；UI 隐藏 “Always allow” |
| `EvalWorkflowSnippet` | 仅当编译干净且脚本含 `world.run` 时问一次；编译诊断非空直接放行 | 走普通权限规则 |
| `ResumeWorkflowRun` | 不问（`superseded` 直接拒绝） | — |
| `ResolveWorkflowQuestion` | 不问 | — |

会话级授权键是 `${owner}:${operation}`：Create/Amend/Fill 各记各的，互不覆盖；Save 永不允许会话级放行。审批载荷包含 `operation`、脚本、静态图、留白、`maxConcurrency`、默认并发、子代理模型与 `adjustable_settings`；用户在确认窗里改的 `subagent_model` / `max_concurrency` 在 resolve 前应用。工具来源的审批走 `ctx.approval.request({agent,toolName,callId?,reason?,signal})`：官方只返回 `allowed-once` 且要求 open turn，插件注册 `approval/request` 监听把请求投影到 WorkflowCenter，`presentApprovalRequest` 只向 dsh 返回 `allowed-once|rejected|cancelled|unavailable`。`allowed-session` 是插件在 dsh 之上的本地策略，只写入插件自己的 `${owner}:${operation}`，绝不交给 dsh。UI RPC 常在 turn 外调用，走插件自己的 approvals Map。

## 验证

`node scripts/verify.mjs` 是总验收入口（不经 npm shim，所有子进程用 `process.execPath`）：build → `npx tsc --noEmit`（src）→ `npx tsc -p tsconfig.test.json --noEmit`（src+tests）→ `npx vitest run --config vitest.config.ts` → `node scripts/check-parity.mjs`。`npm run verify` 与之等价，以 `package.json` 的 `scripts` 为最终定义。

`node scripts/check-parity.mjs` 只运行 `tests/parity.test.ts`，并守护签入快照 `specs/parity.json`（普通运行不允许它被改写）；脚本不自己解析 TypeScript。它校验：10 个模型面工具、Fill/Eval/Save 字段、dsh 子集 JSON Schema、skill 路径替换、en/zh 键集 1:1、状态/停止原因枚举、默认并发与产物上限。快照更新用 `node scripts/check-parity.mjs --update`，由 `tests/parity.test.ts` 的 `PARITY_UPDATE` 写入路径负责；若测试未实现写入，脚本会打印“快照未变化”，此时应补齐测试而不是手改快照。

`node scripts/install-profile.mjs --context` 是安装校验入口：构建 → `npm pack` → `tests/install-context.test.ts` 加载打包产物，断言 Host entry 激活、`dshWorkflow` 服务、真实 `TypertGatewayService.claimsEndpoint` 的命名端点、10 个模型面工具、唯一一份 skill 与 tarball 文件清单。它不修改任何 profile。

已知未验收：Desktop 自动安装/卸载、Desktop Electron 上真实读屏软件（Narrator）逐项朗读、ACP 的拒绝/取消分支与 HTTP 变体、官方 tool-artifact store 语义、多进程 journal 租约、上游 2,148 项全绿。Web GUI 已覆盖跨会话/刷新恢复、方向键与 420px 窄屏；ACP stdio 已覆盖 `allow-once` 的完整审批会话；真实 `@vscode/ripgrep` 与 journal 备份/恢复已演练（`node scripts/journal.mjs`、`node scripts/verify-acp.mjs`，见运维手册 §8.10/§8.14–§8.16）。已知本地差异：fill 文件名为 `fill-<runId>-<holeId>.ts`（官方 `<run-slug>.<hole-slug>.dwf.ts`）。上游 `convergence` 仍有 1 项 10s 时间断言在本机失败（最近一次 14,600ms；历史 10,897/12,314/13,385ms），不把上游写成全绿；`child-source-bundled` 的 6 项失败是本机 `%TEMP%` 写权限问题，重定向后通过。Desktop profile 已用 Desktop 自带的命令运行时（`resources/runtime/cli/bin/dsh.cmd`）从 `npm pack` 产物重装，`verify-profile --profile desktop` 通过；重装重建的 tarball 需要换文件名（pnpm 对同路径 tarball 不重新解析）。详见 [版本与证据](docs/00-sources.md) 与 [运维手册](docs/04-operations.md)。

## 文档

- [本机 dsh：子智能体、审批、工具面与容量](docs/01-dsh-analysis.md)
- [ZCode：命令、skill、10 个工具契约、执行引擎和前端](docs/02-zcode-analysis.md)
- [候选方案、功能对照、实施与验收](docs/03-proposal.md)
- [版本、代码来源与复查方法](docs/00-sources.md)
- [安装、升级、诊断与常见失败](docs/04-operations.md)
- [机器可读版本锁](research/source-lock.json)

## 代码快照

| 本地目录 | 内容 |
| --- | --- |
| `.research/ZCode/` | 实现基线 ZCode 3.18.2，锁定提交见版本锁 |
| `.research/ZCode-v3.17.2/` | 与本机 ZCode 版本对应的官方 tag 工作树 |
| `.research/zcode-plugins/` | 官方插件市场源码 |
| `.research/dsh/` | 本机 dsh ASAR 中的包文档、编译后代码及前端（rc.1 快照） |
| `.research/zcode-local/` | 本机 ZCode ASAR 中的宿主与前端构建代码 |

这些目录已采集，仅保留在本机并被 Git 忽略。远程仓库保存调研、版本锁和只读提取工具，避免重复上传完整上游仓库、安装包或机器配置。

3.17.2 只用于验证本机安装版本差异；实现以最新开源版 3.18.2 为准。跨产品调度和旧 `dsh-multiagent` 的 JSON 项目治理不属于已确认范围。
