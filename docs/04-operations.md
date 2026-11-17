# 运维手册：安装、升级、诊断与卸载

本文件面向在本机运行 `dsh-workflow` 的用户与维护者。命令以仓库 `package.json` 的 `scripts` 为准；Desktop profile 的安装/卸载只能通过 Electron 应用拥有的命令运行时或 Plugin Manager，不能用 npm CLI 直接管理。

## 1. 前置检查

```powershell
node --version          # 需要 >= 24
dsh --version          # 目标运行版本 0.2.2-rc.3；插件 engines.dsh 为 >=0.2.2-rc.1 <0.3.0
```

- Desktop profile 目录：`~/.dsh/profiles/desktop/`（`package.json` 的 `dsh.profile.bundles` 是实际加载顺序）。
- 插件数据目录：`~/.dsh/dsh-workflow/`（SQLite journal 与 artifact 文件）。
- 草稿与保存定义：项目内 `.dsh/workflow-drafts/`、`.dsh/workflows/`；全局 `~/.dsh/workflows/`。

## 2. 安装校验（默认 `--context`）

```powershell
npm install
npm run verify:install
```

`npm run verify:install` 默认等价于 `node scripts/install-profile.mjs --context`，流程是：

1. `npm run build`；
2. `npm pack` 生成 tarball；
3. 用 vitest 驱动的 `tests/install-context.test.ts` 加载 **打包产物**（不是仓库里手工拼的 `dist`），校验：
   - Host entry 激活（entry state 为 ACTIVE）；
   - `ctx.get('dshWorkflow')` 可用；
   - 真实 `TypertGatewayService.claimsEndpoint('dshWorkflow/call')` 与命名端点；
   - 模型面工具恰为 10 个；
   - `ctx.skills.list` 只有一份 `dynamic-workflows`；
   - tarball 内含 `dist/host/index.js`、`skills/dynamic-workflows/SKILL.md`、`locale/*.json` 与 vendor 运行时。

本轮实测（2026-11-17，dsh `0.2.2-rc.3`）：`node scripts/install-profile.mjs --context` 退出 0；安装上下文测试复核基线为 8 项，集成阶段新增断言后当前 10 项全部通过。该结果证明打包产物能在最小 Cordis Context 中激活；它不启动 Desktop，也不证明真实模型执行。

`--context` 模式不修改任何 profile，适合 CI 和本地提交前检查。`tests/install-context.test.ts` 通过 `vitest.config.ts` 的 alias 补 `dsh-llm` / `dsh-home-paths` / `dsh-subagent`；这些包在本机 `node_modules` 中可能缺失，不能假设裸 Node 能加载 `dist`。

可用参数：

```powershell
node scripts/install-profile.mjs --context          # 默认
node scripts/install-profile.mjs --json             # 机器可读结果
node scripts/install-profile.mjs --profile <name>   # 仅对非 desktop profile 调 dsh plugin add <tarball>
node scripts/install-profile.mjs --uninstall        # 校验 entry 消失
```

`--profile` 模式只对非 Desktop profile 执行 `dsh plugin add <tarball>`；遇到 `desktop` 会打印手工步骤并正常退出（JSON 结果里标注 `manual`），不声称已安装、也不伪造自动化通过。

## 3. Desktop 手工安装

1. `npm run build && npm pack --pack-destination <cache-dir>`，把 tarball 放到一个稳定目录（例如 `~/.dsh/plugin-cache/`）并记下文件名。
2. 用 Desktop 自带的 command runtime 安装该 tarball。它是 `resources/runtime/cli/bin/dsh.cmd`：内部以 `ELECTRON_RUN_AS_NODE=1` 调用 `app.asar` 里的 `@deepseek-ai/dsh-desktop-host/lib/cli.js`，因此带 `manageDesktopProfile: true`，是唯一能管理 `desktop` profile 的 CLI：

   ```powershell
   & "C:\Users\<you>\AppData\Local\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "C:\Users\<you>\.dsh\plugin-cache\dsh-workflow-0.1.0.tgz"
   ```

   （普通安装里的 `dsh.cmd` 或 `dsh plugin --profile desktop ...` 会被 `rejectElectronProfile` 拒绝，报 `profile "desktop" is managed exclusively by the Electron application`。）
3. 完全退出并重启 Desktop（`taskkill /IM "DeepSeek Harness.exe" /F /T` 后重新启动；不重启不会加载新 bundle）。
4. 校验：`node scripts/verify-profile.mjs --profile desktop` 应通过；`~/.dsh/profiles/desktop/package.json` 的 `dependencies.dsh-workflow` 指向新 tarball，`dsh.profile.bundles` 仍含 `dsh-workflow`；`~/.dsh/profiles/desktop/node_modules/dsh-workflow/dist/host/index.js` 的 mtime 是新构建时间。
5. 打开工作流面板，确认 Host ACTIVE、运行列表可读、`/workflow` 命令可用。

**同路径 tarball 不会触发 pnpm 重新解析**：`pnpm add <同一个文件路径>` 在 lockfile 完整时会复用旧完整性，`dist` 不会更新。重建后要换一个文件名（例如 `dsh-workflow-0.1.0-gui2.tgz`）再 `add`，或先 `remove` 再 `add`。

不要用 `dsh plugin --profile desktop` 的 `file:` 工作区依赖安装：普通 CLI 会拒绝该 profile；即使通过其他方式“安装”成 file: 依赖，插件目录也可能是仓库硬链接，重建仓库会直接改写已安装副本，升级/卸载不可追溯。

不要用 `dsh plugin --profile desktop` 的 `file:` 工作区依赖安装：普通 CLI 会拒绝该 profile；即使通过其他方式“安装”成 file: 依赖，插件目录也可能是仓库硬链接，重建仓库会直接改写已安装副本，升级/卸载不可追溯。

## 4. 升级

```powershell
git pull
npm install
node scripts/verify.mjs       # build + 类型检查 + 测试 + parity（等价 npm run verify）
node scripts/install-profile.mjs --context   # 打包产物安装校验
npm pack                       # 生成新 tarball
```

Desktop：在 Plugin Manager 里对新 tarball 执行更新（或先移除旧版再安装），重启应用。升级后检查：

- `dsh --version` 仍在 `engines.dsh` 范围内；
- 插件 manifest 的 `peerDependencies` 能被当前 profile 解析（缺 peer 会在 entry 激活时报 `ERR_MODULE_NOT_FOUND`）；
- 旧 journal 可读（schema version 1，当前不做迁移）。

回滚：保留上一版 tarball，按同样步骤安装回去并重启；journal 不做破坏性迁移，旧版本应能读取新 journal 的已有表。若不能，先备份 `~/.dsh/dsh-workflow/journal.sqlite`。

## 5. 卸载

Desktop：

1. 在 Plugin Manager 中关闭/移除 `dsh-workflow` bundle；
2. 重启 Desktop；
3. 确认 `~/.dsh/profiles/desktop/package.json` 不再有 `dsh-workflow` 依赖与 bundle 行；
4. 确认 Desktop 日志不再出现该插件的 entry 激活记录。

Context/其他 profile：

```powershell
node scripts/install-profile.mjs --uninstall --profile <name>
```

卸载不会自动删除数据：

- `~/.dsh/dsh-workflow/journal.sqlite` 与 `artifacts/`（run 历史与产物）；
- 项目内 `.dsh/workflow-drafts/`（草稿，gitignore 已忽略）与 `.dsh/workflows/`（用户保存的定义）；
- 全局 `~/.dsh/workflows/`。

确认不需要后再手工删除。不要删除 `.dsh/workflows/` 里用户保存的定义，除非用户明确要求。

## 6. 校验命令

| 命令 | 作用 |
| --- | --- |
| `node scripts/verify.mjs` | 总验收入口：build → typecheck → typecheck:tests → test → check:parity，全部用 `process.execPath`，任一步失败即非零退出；最后打印 `verify: all checks passed` |
| `npm run build` | 构建 Host/Client 与 vendor 产物；`build.mjs` 删除并断言不存在 sourcemap（含 vendor 的 `.map`） |
| `npm run typecheck` | `npx tsc --noEmit`，检查 `src` |
| `npm run typecheck:tests` | `npx tsc -p tsconfig.test.json --noEmit`，检查 `src` + `tests`（含 mocks alias） |
| `npm test` | `npx vitest run --config vitest.config.ts` |
| `npm run check:parity` / `node scripts/check-parity.mjs` | 运行 `tests/parity.test.ts`，并守护 `specs/parity.json` 在普通运行中不被改写；不自己解析 TS |
| `npm run test:upstream` | 在 win32 把 `TEMP`/`TMP` 指到 `<repo>/.tmp-upstream` 后跑上游套件，保留退出码 |
| `npm run verify` | 与 `node scripts/verify.mjs` 等价的 npm 入口（经 npm shim） |
| `npm run verify:install` | 构建 → 打包 → 用打包产物做安装校验（默认 `--context`） |

`specs/parity.json` 是签入快照。契约变更后运行 `node scripts/check-parity.mjs --update`；该命令依赖 `tests/parity.test.ts` 的 `PARITY_UPDATE` 写入路径。若测试未实现写入，脚本会打印“快照未变化”并保持原文件——这时应由 integration 工作区补齐写入并重新生成快照，不要手改快照绕过失败。

## 7. 诊断日志与数据位置

| 位置 | 内容 |
| --- | --- |
| `%APPDATA%\@deepseek-ai\dsh-desktop\logs\` | Desktop 的 `host.log`、`web-boot.log`、`renderer.log`（多为 crash-* 文件）；Host entry 激活失败、renderer 异常先看这里 |
| `~/.dsh/profiles/<profile>/.plugin-manager/logs/operation-*/pnpm.log` | 插件安装/卸载的 pnpm 日志、peer/engines 兼容性告警、包解析错误 |
| `~/.dsh/profiles/<profile>/package.json` | `dependencies` 与 `dsh.profile.bundles`；确认插件是否真的被选中 |
| `~/.dsh/profiles/<profile>/cordis.patch.yml` | 用户级 patch；bundle 的禁用/覆盖状态 |
| `~/.dsh/dsh-workflow/journal.sqlite` | run、actor、node、event、question、artifact 元数据；排查恢复、归属、快照问题 |
| `~/.dsh/dsh-workflow/artifacts/` | 内容型产物的 sha256 文件；不要手工改名 |
| `<cwd>/.dsh/workflow-drafts/` | 内联脚本草稿 `<slug>-<hash8>.ts`、saved 工作副本、fill 文件 `fill-<runId>-<holeId 去符号>.ts`；诊断行号指向这里 |
| `<cwd>/.dsh/workflows/`、`~/.dsh/workflows/` | 用户保存的定义（`.dwf.ts`） |
| `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\versions.json` | bundled Node/pnpm 版本 |

排查前先备份 `journal.sqlite`。不要在 Desktop 运行时用外部 SQLite 工具写入 journal；插件以 WAL + `synchronous=FULL` 使用它，外部写锁会导致 busy。

fill 文件与官方命名的差异：官方 ZCode 写 `<run-slug>.<hole-slug>.dwf.ts`（`core/src/tool/handlers/fill-workflow-hole.ts:105-125`），本地写 `fill-<runId>-<holeId 去符号>.ts`，便于在通知和诊断里直接按 run 定位。补全成功后本地与官方一致：run 的草稿原地重写为有效脚本、`scriptPath` 不变，元数据块与行偏移保留（`docs/dynamic-workflow/launch.md`「The draft after a fill」）；fill 文件本身按提交内容保留。差异只在文件名，不在补全语义。

## 8. 常见失败与处置

### 8.1 `approval unavailable` / 工具一直等到超时

**症状**：Create/Amend/Fill/Save 在 headless、acp 或无面板会话中不返回，或返回 `unavailable`；Desktop 里没有审批卡。

**原因与处置**：

- `ctx.approval.request` 要求 open turn，且没有 answerer 时 fail closed（`dsh-user-approval/README.md:53,164-167`）。headless 会话需要显式组合 answerer，或改用 Desktop/UI。
- UI RPC 的 approve 常在 turn 之外调用，不能直接走 `approval.request`；确认插件注册了 `approval/request` 监听并把请求投影到 WorkflowCenter，且 `inject` 含 `approval`。
- 官方 `ctx.approval` 只返回 `allowed-once` 算允许；插件本地 `ApprovalPort` 额外接受 `allowed-session`（本会话内始终允许），其余 `rejected`/`cancelled`/`unavailable` 都不能继续。
- Save 永远询问且不提供“始终允许”；如果 UI 显示了 Always allow，是客户端契约漂移。
- 插件重载会丢内存中的 pending approvals；`close()` 会拒绝 `approvals`/`questions`、清空 `hostPending` 并让 host 审批结算为 `cancelled`，dsh 的 approval waterfall 不会悬挂；重启后重新发起操作。

桥接规则（模型工具与 UI 面板共用一套载荷，但只把官方 outcome 交回 dsh）：

- 模型工具（含 `EvalWorkflowSnippet`、`FillWorkflowHole`）一律以 `{origin:'tool',toolName,toolCallId}` 调 service；UI RPC 一律 `{origin:'ui'}`。`authorize` 在 `approvalPort.request` 前把 `{key,owner,operation,payload,prepared,parent,signal,adjusted?,feedback?}` 登记到 `hostPending`（有 callId 时键为 `${toolName}:${callId}`，否则按 `${owner}:${toolName}` FIFO），port 返回后 `finally` 删除。
- `presentApprovalRequest(request)` 按同一键取回 pending，找不到时返回 `unavailable`；找到则登记 `PendingApproval` 并返回一个只结算 `HostApprovalOutcome` 的 promise。
- `approve` 对 host 记录：allow / session 都回 `allowed-once`（session 另写插件 `${owner}:${operation}`），deny 回 `rejected` 并记录 feedback，cancel 回 `cancelled`；signal abort 清理 `approvals` 与 `hostPending` 并回 `cancelled`。`allowed-session` 只存在于插件本地，绝不交给 dsh。
- 会话级授权键是 `${owner}:${operation}`：Create/Amend/Fill 各记各的，Save 永不允许。`authorize` 的检查、`ApprovalPort` 返回 `allowed-session` 的写入、`approve` 的 `decision==='session'` 写入三处必须使用同一个键。

### 8.2 `ACTIVATION_LIMIT_REACHED`

**症状**：日志/节点出现容量拒绝，run 卡在 waiting，actor 没有开始执行。

**原因与处置**：dsh 的 activation tree 共享 `maxActiveSubagents=8`，创建与冷恢复都先预留，dispose 清理完才释放；到上限不排队（`dsh-subagent/README.md:53-57`）。检查：

- run 结束后是否对每个 actor 调用 `dispose()` 并等待 `drained`；
- 是否有其他 workflow/Team/子代理占用席位；
- 容量重试是否按 attempt 指数退避（250ms→8s），而不是固定 250ms 刷 `node-waiting`；
- 降低 run 的 `max_concurrency` 或等待已有 actor 完成。不要把 8 当成 run 并发上界——默认并发由 CPU 推导，席位不足是宿主容量问题。

### 8.3 `%TEMP%` 权限导致测试失败

**症状**：`child-source-bundled.test.ts` 6 项失败，esbuild 写 `child-source.mjs` 报 `Access is denied`。

**处置**：

```powershell
$env:TEMP = "<repo>\.tmp-upstream"; $env:TMP = "<repo>\.tmp-upstream"
npm run test:upstream
```

`scripts/test-upstream.mjs` 会自动做这个重定向并在退出时清理。不要通过改上游测试来“修复”环境问题。完整上游套件仍有 `convergence` 两项 10s 时间断言在本机失败（20668ms / 29488ms），这不是全绿。

### 8.4 skill 未加载 / 只看到旧 skill

**症状**：创作工具报 `Load the dynamic-workflows skill...`；或 `ctx.skills.list` 里出现两份 `dynamic-workflows`，加载到的正文没有 DSH facade。

**原因与处置**：

- 创作门只拦提交脚本：Create 的 saved-only 与 Amend 的 settings-only 应放行；其余先调用 `skill({name:"dynamic-workflows"})`。
- 项目级 `.dsh/skills/dynamic-workflows/SKILL.md` 优先于插件注册的 runtime skill；如果存在旧副本，它会遮蔽插件内容。本仓库已不保留该副本（避免遮蔽插件 runtime skill）；若你手工放过一份，删除或移走它，确认 `ctx.skills.list` 只剩一份。
- 技能正文的 `.zcode/workflow-drafts`、`.zcode/workflows` 应被替换为 `.dsh/` 路径；facade 只追加一次（检测 `<!-- facade-dts:start -->`）。
- skill 文件读取失败只应 `logger.warn` 并继续注册其他工具，不应让整个 Host entry 不激活。

### 8.5 profile 版本不匹配

**症状**：Plugin Manager 显示 `incompatible with dsh <version>`；或 entry 激活时报 `ERR_MODULE_NOT_FOUND`。

**处置**：

- 先跑 `dsh --version`，确认在插件 `engines.dsh` 范围内。
- 检查插件 `peerDependencies` 是否覆盖 `@deepseek-ai/cordis`、`schemastery`、`dsh-home-paths`、`dsh-llm`、`dsh-subagent`、`dsh-typert-protocol`；缺 peer 时 `dsh-app-boot` 的兼容性检查不通过，link 安装也不会被 runtime interception 路由。
- 更新插件到匹配版本，或升级 dsh。`dsh plugin allow-version` 的 exact-version 豁免会显式接受风险；不要在未评估时使用。
- 不要直接手改 profile 的 `package.json` 绕过检查；用 Plugin Manager/Desktop 命令运行时管理。

### 8.6 `tools.restrict() names unknown global tool`

**症状**：Desktop 日志出现该错误，actor 没有 `submit_result`/`escalate`，typed ask 无法提交。

**原因与处置**：deny 列表包含当前 profile 未注册的工具（例如未挂载 Team 时的 `spawn_teammate`、`schedule_create`）。驱动必须先按 `scope.tools.view(scope).restrictableNames` 过滤，只在工具存在时加入；交互工具名是 `ask_user_question`，不是 `AskUserQuestion`。修复后重启插件，检查 actor tool 列表包含 `submit_result` 与 `escalate`。

### 8.7 重启后问题/留白状态不对

**症状**：旧 run 仍显示 waiting 问题，或 holes 消失；回答报 `Question is no longer waiting`。

**原因与处置**：进程重启后内存中的 promise 已不存在。服务在首次 snapshot/list/prepare 时做一次收敛：只处理本会话拥有的非终态 run，残留 waiting 问题标 `interrupted`，`pendingQuestions` 的 `live` 为 false。若仍显示可编辑输入，检查客户端是否按 `live` 禁用；holes 应从 `run-launched` + `hole-reached` + `hole-filled` 事件重建，而不是只读内存 engine。

### 8.8 `/workflow` 命令冲突

**症状**：web profile 里已有同名 `/workflow`，安装后行为不确定或注册失败。

**处置**：插件在注册前用 `ctx.commands.find?.(undefined,'workflow')` 检测；冲突时 `logger.warn` 并跳过注册，不覆盖他人命令。查看 `~/.dsh/profiles/web/.plugin-manager/logs/` 或 Host 日志确认冲突来源；由用户决定停用旧插件或改名。

### 8.9 插件 entry 未激活

**症状**：工作流面板空白，Host 日志没有 `dshWorkflow` 服务。

**处置顺序**：

1. Desktop `logs/` 里找 `ERR_MODULE_NOT_FOUND`、`entry`、`activation` 关键词；
2. `~/.dsh/profiles/desktop/package.json` 确认 bundle 与依赖存在；
3. 重跑 `node scripts/install-profile.mjs --context` 确认 tarball 内容完整（skills/locale/vendor 是否被打包）；
4. 检查 peerDependencies/engines；
5. 重启 Desktop；仍失败则回滚上一版 tarball。

### 8.10 journal 备份与恢复

仓库脚本 `scripts/journal.mjs` 把下面步骤做成可执行操作（Node 24 直接剥离 TS 类型加载 `src/journal/backup.ts`，与测试同一实现）：

```powershell
node scripts/journal.mjs verify                       # integrity_check + schema + run 数
node scripts/journal.mjs backup --to D:\backup\journal-20261117.sqlite
node scripts/journal.mjs restore --from D:\backup\journal-20261117.sqlite
```

1. `backup` 在运行中执行也安全：它用 `VACUUM INTO` 生成一个 `journal_mode=delete` 的单文件（无 `-wal`/`-shm`），复制前后都做 `integrity_check` 并核对 schema version 1；目标已存在时默认拒绝，需 `--overwrite`。
2. `restore` 要求先完全退出 Desktop（或停掉持有 journal 的 Host 进程）。它先校验备份，再把现有 journal 及其 `-wal`/`-shm` 改名为 `<journal>.pre-restore-<时间戳>`（不删除），最后把备份复制到同目录、`fsync` 后原子改名。Windows 上文件仍被占用时改名会失败，脚本报 `restore_busy`，不会写坏现有文件。
3. 2026-11-17 实机演练：真实 journal（12 个 run、WAL）`verify` → `backup`（208,896 字节、`journal_mode=delete`）→ 恢复到临时目录 → 再次 `verify` 通过，12 个 run 可读。演练没有替换正在使用的 `~/.dsh/dsh-workflow/journal.sqlite`；替换真实文件仍按“先退出 Desktop”的步骤执行。
4. journal 只存 run/actor/node/event/question/artifact 元数据；内容型产物字节在 `~/.dsh/dsh-workflow/artifacts/`，只备份 journal 不能恢复产物内容。
5. 升级/回滚前都先备份；当前 schema version 为 1，不做破坏性迁移，旧版本应能读取已有表；schema 不是 1 的文件会被 `verify`/`restore` 拒绝。

### 8.11 fill 文件名与官方不同

**现象**：`FillWorkflowHole` 的通知/诊断里出现的是 `fill-<runId>-<holeId 去符号>.ts`，而官方 ZCode 的文档写 `<run-slug>.<hole-slug>.dwf.ts`。

**原因**：本地用 runId 与站点 id 直接生成文件名，便于按 run 定位；这是有意保留的本地差异，不改变补全语义。

**处置**：按通知给出的路径编辑并回传即可。补全成功后 run 的 `scriptPath` 草稿会原地重写为有效脚本（与官方一致），因此 `GetWorkflowRun.scriptPath` 与 `UiHole.draftPath` 指向的是最新有效脚本；`UiHole.line` 是留白在草稿里的真实行号（编译站点行 + 元数据块偏移）。不要把 fill 文件误当成 run 草稿。

### 8.12 子代理启动报 `Cannot read properties of undefined (reading 'id')`

**现象**：Create/Amend/Fill 之后 run 在第一个 `agent().ask()` 上立即失败（`spentTokens: 0`），journal 的 `node-settled.error` 是 `DriverError: Cannot read properties of undefined (reading 'id')`，栈顶在 `@deepseek-ai/dsh-subagent/lib/index.js` 的 `startActivation`。

**原因**：dsh 0.2.2-rc.3 把 activation spec **拍平**了——`parent`/`cwd`/`prompt`/`agentOptions`/`maxDepth` 在顶层，而 rc.1 把它们放在 `request` 下。插件同时发送两种形状（顶层字段 + 嵌套 `request`），各版本忽略对方的多余键；只为 rc.1 构造嵌套形态会让 rc.3 读 `spec.parent.id` 时炸掉。同一处还有两个真实宿主差异：rc.3 的 `sessionPersistence.stat` 对未知 id 抛错，新 actor 的确定性 id 在宿主里还没有会话，driver 必须把这次抛错当成“没有旧会话”并走 `startActivation`；`exec.agent` 可能是工具作用域的 facade（缺 `session.header`），host 需要用 `ctx.agents.get(agent.id)` 取回真实 live agent 再交给 service。

**处置**：升级到包含这三个修复的版本（`src/host/index.ts` 的 live parent 解析、`src/driver/dsh.ts` 的双形态 activation spec 与 stat 兜底）；`tests/driver.test.ts` 与 `tests/acceptance.test.ts` 各有一条在旧代码上失败的回归。

### 8.13 `AmendWorkflow` 报 `missing_boundaries`

**现象**：对已完成的 run 调 `AmendWorkflow` 被拒：`missing_boundaries: run ... has completed ask without a transcript boundary`。

**原因**：journal 的 ask 节点缺少 `messageBoundary`（该 ask 结束时子代理会话的消息条数）。引擎结算会用 `putNode` 整条替换节点，driver 若在结算**之前**写边界，边界会被覆盖掉。

**处置**：升级到包含 `src/driver/dsh.ts` `finishAsk` 的版本（边界在 `askTurnEnded`/`askSubmitAttempted` 之后写）；随后 `AmendWorkflow` 可以从已完成工作导入缓存并新起 run（`GetWorkflowRun` 的 `resumedFrom` 指向前驱）。已经缺边界的旧 run 无法补齐，需要重新 Create 一次。

### 8.14 ACP 传输验收（`scripts/verify-acp.mjs`）

```powershell
$dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
& $dsh --profile dwf-acp --from-default-profile acp --dump-config | Out-Null   # 建 scratch profile
# 把已配置 provider 的 patch（例如 acp profile 的 llm-pi-ai + agent-default-model）复制到
# ~/.dsh/profiles/dwf-acp/cordis.patch.yml，并把 acp 行的 provider/model 指到真实路由
& $dsh plugin --profile dwf-acp add "C:\Users\30959\.dsh\plugin-cache\dsh-workflow-0.1.0-gui10.tgz"
node scripts/verify-acp.mjs --profile dwf-acp --timeout 240000
```

脚本启动真实 ACP stdio 服务（用 `ELECTRON_RUN_AS_NODE=1` 直接调 `DeepSeek Harness.exe` + `dsh-desktop-host/lib/cli.js`，避开 cmd.exe 对含空格安装路径的引号问题），依次 `initialize`（protocol 1）、`session/new`、`session/prompt`；模型调用 `skill` 与 `CreateWorkflow` 时，脚本收到 `session/request_permission`，自动选择 `allow_once`。成功标准：`initialized`、`sessionId`、至少一条 permission、`sawCreateWorkflow`、`promptResponse.stopReason` 均存在且退出码 0。2026-11-17 实测 run `dwfrun-cc99f047-…` 完成 `{"ok":true,"answer":2}`。未覆盖：在 permission 上选拒绝/取消、`session/cancel`、HTTP MCP 与跨进程 resume。

### 8.15 Web GUI 验收（scratch `dwf-web`）

```powershell
& $dsh --profile dwf-web --from-default-profile web --dump-config | Out-Null
# 复制 provider patch 后
& $dsh plugin --profile dwf-web add "…\dsh-workflow-0.1.0-gui10.tgz"
& $dsh --profile dwf-web --host 127.0.0.1 --port 38471 --no-open
# 输出形如 http://127.0.0.1:38471/?token=…
```

浏览器打开该带 token 的 URL。工作流中心在左侧固定面板“工作流”；`/workflow` 从会话输入框发送（组合键 Enter 只换行时点“发送消息”）。验收点：聊天原生审批卡内的插件富详情、同名产物 `v2`/`v1` 切换、刷新与面板会话切换后的 run 选择恢复、tablist 方向键、420×900 窄屏无横向溢出。Desktop 重启后 dsh 会恢复上次的 run 标签页；所属会话未打开时，插件按会话 id 直读 journal 并正常渲染详情（早期版本会显示裸英文 `The owning DSH session must be open` 并卡在“加载中…”，那是插件自身缺陷，已修）。

### 8.16 真实 ripgrep 的解析与排查

profile 安装只有插件本身，没有 `@deepseek-ai/dsh-tool-fs-search`；`@vscode/ripgrep` 的 JS 包位于 `app.asar` 内，无法从 profile 的 `require` 基座解析。插件在 `@vscode/ripgrep` 解析失败后，直接查找：

```
%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app.asar.unpacked\dsh\node_modules\
  @vscode\ripgrep-win32-x64\bin\rg.exe
```

（其它平台按 `ripgrep-<platform>-<arch>/bin/rg` 拼装，roots 来自 `process.resourcesPath` 与可执行文件旁的 `resources/`）。判断某次 `files.grep` 是否真的走了 rg：在脚本里用只有 Rust regex 不支持的写法（如 lookahead `(?=…)`）。走 rg 时 run 以 `DriverError: files.grep: rg: regex parse error` 失败；进程内 JS 回退则会正常命中。注意 `rg` 默认跳过隐藏文件/目录：探针不要放在 `.tmp-*` 这类点目录里，否则即使 rg 正常工作也会 0 命中。

## 9. 不编辑 vendor

`vendor/zcode/` 是带许可的上游源码/构建产物，**不要手工修改**。需要更新时用 `npm run vendor` 重新生成，并在 `THIRD_PARTY_NOTICES.md` / `SOURCE.json` 记录来源。若问题出在 vendored 适配层，先证明它属于本仓库的包装代码，再在 evidence 里说明；上游行为差异应回到 ZCode 源码确认，而不是在 vendor 里打补丁。

## 10. 安全与数据

- 不要在日志、issue 或提交里粘贴 `~/.dsh` 下的凭据、会话内容或完整 profile 配置；只提取版本与 bundle 列表。
- 产物目录 `~/.dsh/dsh-workflow/artifacts/` 与 journal 可能含用户代码/结果，分享前先脱敏。
- 升级/卸载前备份 `journal.sqlite`；不要用外部工具在运行中写它。
- 安装、升级、卸载不需要也不应该修改 `vendor/`、`.research/` 或 `dist/` 的已发布内容；`dist/` 只由构建生成。
