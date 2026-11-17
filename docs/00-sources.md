# 版本与证据

调研日期：2026-11-13；本轮复核：2026-11-16/17，Asia/Shanghai。结论来自本轮读取的源码和本机安装包；静态分析不能替代运行时验收。

## 1. 基线与采集

| 对象 | 版本或提交 | 证据 |
| --- | --- | --- |
| dsh 当前命令 | 用户目录 `.local/bin/dsh.cmd` | 转发到 DeepSeek Harness desktop 自带 CLI；`dsh --version` 本轮输出 `0.2.2-rc.3` |
| DeepSeek Harness 运行版本 | `0.2.2-rc.3` | 本机 `resources/app.asar` 的 `package.json` 读出 `@deepseek-ai/dsh-desktop 0.2.2-rc.3`（只读提取）；`dsh --version`；`~/.dsh/profiles/desktop/.plugin-manager/logs/operation-00mDnc/pnpm.log:13` 的兼容性判断文本；profile 依赖 `@deepseek-ai/dsh-subagent-codex` 为 `0.2.2-rc.3` |
| dsh 提取快照 | `0.2.2-rc.1`，commit `c59d10aff167ad7eefead4b3a9082fb57c8fbfe8` | `.research/dsh/dsh/package.json:2-4`（`@deepseek-ai/dsh-desktop-runtime` / `0.2.2-rc.1`）；采集于 2026-11-13 |
| dsh Node | `24.21.0` | `resources/runtime/versions.json` 与用户 runtime 元数据 |
| 本机 ZCode | `3.17.2` | ASAR 根 `package.json`；EXE 产品版本 `3.17.2.9661` |
| ZCode 对应源码 | `v3.17.2`，`a9fe401eede6e6e5e01be9048679c206fe6f02d9` | 官方 tag，独立只读用途工作树 |
| ZCode 实现基线 | `3.18.2`，`fec975905a2abd4c07e35c40d51fa097a2258ec9` | `.research/ZCode/package.json:2-3`（`zcode` / `3.18.2`）；源码位于 `.research/ZCode/` |
| 官方插件市场 | `326805e8e6f7249fdec9c98f3478be468c14a064` | `zai-org/zcode-plugins` |
| 本机旧自定义插件 | `dsh-multiagent 0.1.0` | web profile manifest 与插件文件 |

完整 SHA256、路径及验证状态见 [source-lock.json](../research/source-lock.json)。注意：`research/source-lock.json` 仍把 installed version 记为 `0.2.2-rc.1`，与 2026-11-16/17 实测的 rc.3 不一致；刷新版本锁与 `.research/dsh/` 提取快照属于调研/打包工作区，本文档只记录差异，不改写调研快照。

## 2. 本轮复核（2026-11-16/17）

实际执行或读取：

| 检查 | 命令/路径 | 结果 |
| --- | --- | --- |
| dsh 运行版本 | `"$USERPROFILE/.local/bin/dsh.cmd" --version` | `0.2.2-rc.3` |
| dsh 安装包版本 | `node scripts/inspect-asar.mjs "$LOCALAPPDATA/Programs/DeepSeek Harness/resources/app.asar" '^package.json$' <临时目录>` | `@deepseek-ai/dsh-desktop 0.2.2-rc.3`（只读提取到临时目录，未改安装包） |
| desktop profile 依赖 | `~/.dsh/profiles/desktop/package.json:13` | `"dsh-workflow": "file:C:/Users/30959/.claude/projects/bin/dsh-workflow"` |
| desktop profile bundle 列表 | 同文件 `:17-37` | 19 个 bundle，含 `dsh-workflow`；**不含任何 `agent-team` 项** |
| Agent Team 可选 bundle | `.research/dsh/dsh/node_modules/@deepseek-ai/dsh-experimental-agent-team-profile/cordis.patch.yml:14-29` | 包内存在该可选 bundle，但未被 desktop profile 选中；不能写成“已保留/已启用官方 Team” |
| 安装方式 | `.research/dsh/dsh/node_modules/@deepseek-ai/dsh/README.md:20` | `desktop` 名称由 Electron 拥有，CLI 拒绝其 boot、config-dump 与 npm plugin-management；只能用 Desktop 安装的命令运行时或 Plugin Manager |
| 插件管理日志 | `~/.dsh/profiles/desktop/.plugin-manager/logs/operation-*/pnpm.log` | pnpm 安装日志与兼容性告警；rc.3 的版本判断文本在 `operation-00mDnc/pnpm.log:13` |
| 桌面应用日志 | `%APPDATA%\@deepseek-ai\dsh-desktop\logs\` | `host.log` / `web-boot.log` / `renderer.log` 的 crash 记录；当前仅有 crash-* 文件 |
| 上游 vendor map | `find vendor -name "*.map"` | 复核开始时 129 个（`vendor/**/dist/**/*.d.ts.map` 等）；打包工作区在 build 中清理后，当前为 **0** |
| 本地 dist map | `find dist -name "*.map"` | 复核开始时 1 个（`dist/host/index.js.map`）；build 后当前为 **0** |

### 2.1 2026-11-17 证据命令（dsh rc.3）

本轮代码级验收直接以仓库脚本为准；下列命令均已实际执行：

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 源类型检查 | `npx tsc --noEmit` | 退出 0 |
| 源+测试类型检查 | `npx tsc -p tsconfig.test.json --noEmit` | 退出 0 |
| 总验收 | `node scripts/verify.mjs` | 复核基线为 20 个测试文件 / 377 项；集成阶段新增断言后 21 个文件 / 465 项（464 passed + 1 skipped）；2026-11-17 真实验证轮、Desktop GUI 轮与 Web/ACP 轮后最终 **21 个测试文件 / 499 passed + 0 skipped**，build → 两次 tsc → `vitest run` → `check-parity` 无失败，最后一行 `verify: all checks passed` |
| 契约快照 | `node scripts/check-parity.mjs` | 复核基线 17 项、`741508d800a6`（3931 bytes）；集成阶段新增 approval/UI snapshot/hole 断言后 24 项通过，快照 `4d53880a6e8a`（5666 bytes）；GUI 轮新增 `approvalPreview` 端点后最终快照 `9a05cb0f5128`（5689 bytes） |
| 安装上下文 | `node scripts/install-profile.mjs --context` | build → pack → `tests/install-context.test.ts` 通过，退出 0；复核基线 8 项，集成阶段新增断言后当前 10 项 |
| 上游历史基线 | 2026-11-16 的完整上游套件记录 | 重定向 `TEMP` 后 **2146 passed / 2 failed**；两项 `convergence` 10s 断言在 20668ms / 29488ms 失败（历史注记，2026-11-17 未重跑） |

这些结果证明的是仓库内契约、单元/集成测试与打包产物加载；不证明真实 Desktop 模型执行、真实 `ctx.approval` answerer 或跨会话 UI 流程。

`.research/dsh/` 仍是 rc.1 的 ASAR 提取结果；rc.3 的行为判断应优先以本机 profile 日志、`dsh --version` 和安装包为准，或重新提取后再引用行号。

## 3. 本机代码的真实形态

dsh 安装包大部分业务包提供 `README.md`、`README.zh.md`、带注释的编译后 `lib/index.js`、客户端 `lib/client.js`。少量 Cordis 基础包保留 TypeScript 源文件。**不能把全部提取结果称为原始 TypeScript 源码**：例如本机 `dsh-subagent` 没有 `.ts` 文件，manifest 声明的 `.d.ts` 也没有实际打包。

因此以实际存在的代码为准，并同时核对 README、实现和 bundle patch。已发现 `dsh-workflow` README 的“仅前台”说明落后于 `dsh-tool-workflow` 实现，后者明确支持后台 job。

ZCode 本机 ASAR 是打包后的宿主 JS 和前端 chunks；官方源码已完整提供 workflow，因此主要分析对应版本开源代码，本机包用于确认版本与构建中确有相应工具和界面。

## 4. dsh 证据索引

以下路径相对 `.research/dsh/dsh/node_modules/@deepseek-ai/`。

| ID | 路径 | 已核实的内容 |
| --- | --- | --- |
| D01 | `dsh-subagent/README.md` | provider、continuation、容量、权限、结构化输出 |
| D02 | `dsh-subagent/lib/index.js` | `startLocal`、`startActivation`、`sendMessage`、`attachStructuredRuntime` |
| D03 | `dsh-subagent-spawn-in-process/lib/index.js` | spawn capability advertisement 与无父上下文 |
| D04 | `dsh-subagent-fork-in-process/README.md` | fork 只取父会话已完成轮次 |
| D05 | `dsh-experimental-agent-team/README.md` | 团队、共享目录、任务板、限制 |
| D06 | `dsh-experimental-agent-team/lib/index.js` | `tryMembership`、`spawnAdmitted`、CAS 任务更新 |
| D07 | `dsh-experimental-tool-agent-team/lib/index.js` | 九个 scoped tools，仅安装到 Team member |
| D08 | `dsh-experimental-agent-team-profile/cordis.patch.yml` | 关闭旧 delegation tools，保留基础服务；**该 bundle 未被 desktop profile 选中** |
| D09 | `dsh-workflow/README.md` | workflow 公共契约与无 journal/resume 的限制 |
| D10 | `dsh-workflow-ptc/lib/index.js` | `startChild` 使用 `startActivation`、caller delivery |
| D11 | `dsh-tool-workflow/README.md`、`lib/index.js` | 前台/后台 job、持久化展示事件 |
| D12 | `dsh-client-ui-workflow-run/lib/client.js` | Conversation definition 与 `conversation.chat.node` slot |
| D13 | `dsh-client-ui-subagent/README.md` | 子会话树、右侧栏、冷历史与消息控制 |
| D14 | `dsh-experimental-client-ui-agent-team/README.md` | roster、只读任务板、前端 projection |
| D15 | `dsh-agent-preset/skills/cordis-plugin-development/` | 本机插件设计、UI、存储、生命周期规则 |
| D16 | `dsh-commands/README.md` | slash command 的注册、执行与作用域 |
| D17 | `dsh-storage/README.md` | 独立于 Session log 的持久化能力 |
| D18 | `dsh-base/cordis.patch.yml` | spawn/fork、PTC、workflow 的默认组合；无 agent-team 行 |
| D19 | `dsh-user-approval/README.md:53`、`lib/index.js:153-168` | `ctx.approval.request({agent,toolName,callId?,reason?,signal})`；只返回四种 outcome；`allowed-once` 是唯一授权；必须 open turn；`approval/asked` + `approval/decided` 审计 |
| D20 | `dsh-user-approval/README.md:164-167` | 只有一次性授权，没有 allow-always / 规则存储；无内置 answerer 时 `unavailable` 并 fail closed |
| D21 | `dsh-tools/lib/index.js:453-467` | `tools.restrict({allow?,deny?})` 要求 scoped context；空过滤器、`run_code`、未知全局工具名都抛错；已知集合来自 `view(scope).restrictableNames` |
| D22 | `dsh-subagent/README.md:53-57` | `maxActiveSubagents=8`；创建与冷恢复先预留；dispose 清理完才释放；到上限 `ACTIVATION_LIMIT_REACHED`，不排队 |
| D23 | `dsh-subagent/README.md:61,69` | `sendMessage()` 对常驻 continuable child 复用其 slot；空闲目标启动新 turn；只有精确邻接的 live agent 可发 |
| D24 | `dsh-commands/lib/index.js:266-270` | `NamedEntries.insert` 同名插入抛错；注册 `/workflow` 前必须检测冲突 |
| D25 | `dsh-api-gateway/README.md:27-39` | 业务 Service 用 `TypertRemoteService` + `@Remote`；按 endpoint 做 `remoteAccess.decide`；`signal` 是最后一个 Host 参数 |

其他本机证据：`~/.dsh/profiles/desktop/package.json`、`~/.dsh/profiles/web/package.json`；仅提取 package/bundle 信息到报告，没有上传原始机器配置。

## 5. ZCode 证据索引

以下 ZCode 路径以实现基线 commit `fec975905a2abd4c07e35c40d51fa097a2258ec9` 为准，本地位于 `.research/ZCode/`。`.research/ZCode-v3.17.2/` 仅用于本机版本差异核查。

| ID | 路径 | 已核实的内容 |
| --- | --- | --- |
| Z01 | `docs/dynamic-workflow.md` | 整体设计、生命周期、术语、旧 Workflow 区别 |
| Z02 | `apps/zcode-cli/packages/bootstrap/src/builtin-workflow-command.ts` | `/workflow` 已是内置 prompt command，曾经属于插件 |
| Z03 | `apps/zcode-cli/packages/bundled-skills/skills/dynamic-workflows/SKILL.md` | 创作判断、完整 authoring contract、运行后的处理 |
| Z04 | `apps/zcode-cli/packages/dynamic-workflow/src/facade/dts.ts` | 脚本 API 的共同真源 |
| Z05 | `apps/zcode-cli/packages/dynamic-workflow/src/compiler/compile.ts` | strict TypeScript 编译与 ES2022 环境 |
| Z06 | `apps/zcode-cli/packages/dynamic-workflow/src/analysis/` | 稳定 site、图分析、schema、phase/hole |
| Z07 | `apps/zcode-cli/packages/dynamic-workflow/src/engine/types.ts` | `WorkflowDriver`、`JournalStorePort`、typed submit、repair/nudge |
| Z08 | `apps/zcode-cli/packages/dynamic-workflow-runtime/src/harness.ts` | 独立运行时、Node 子进程、NDJSON |
| Z09 | `apps/zcode-cli/packages/bootstrap/src/app/workflow-driver.ts` | 真正的持久 actor 会话驱动 |
| Z10 | `apps/zcode-cli/packages/bootstrap/src/app/workflow-driver-submit-bridge.ts` | 按当前 ask 路由 typed result |
| Z11 | `apps/zcode-cli/packages/core/src/tool/handlers/create-workflow-graph-bounds.ts` | 从分析图到有限 display payload |
| Z12 | `packages/ui/src/components/workflow-timeline/timeline-model.ts` | UI 共用的纯时间线模型 |
| Z13 | `packages/ui/src/components/workflow-timeline/WorkflowTimeline.tsx` | DOM + 少量 SVG 弧线，不是 React Flow canvas |
| Z14 | `packages/ui/src/app-shell/WorkflowRunSidePane.tsx` | run 侧栏、phase spine、问题、产物、设置 |
| Z15 | `docs/dynamic-workflow/launch.md` | 创建、确认、保存、修订、恢复、工作流中心 |
| Z16 | `docs/dynamic-workflow/concurrency.md` | ask 并发与 provider 请求治理器 |
| Z17 | `docs/dynamic-workflow/transcript-and-notifications.md` | 通知、摘要、子代理转录、完成卡 |
| Z18 | `packages/ui/package.json` | React 19、Zustand、Radix、Tailwind 等 UI 依赖 |
| Z19 | `apps/zcode-cli/packages/contracts/src/tools/*.ts` | 10 个模型面工具的输入/输出 schema；Fill/Eval/Save/Create/Amend 的字段以这里为准 |
| Z20 | `apps/zcode-cli/packages/core/src/tool/handlers/{create,save,amend,fill-workflow-hole,eval-workflow-snippet}.ts` | 审批策略：Create/Amend/Fill `alwaysAsk` + `allowAlways:"session"`；Save `allowAlways:false`；Eval 仅 `world.run` 才 ask；Resume `needsApproval:false` |
| Z21 | `apps/zcode-cli/packages/bootstrap/src/app/workflow-default-concurrency.ts:16-35` | 默认并发 `max(4,min(16,availableParallelism()-2))`；`normalizeRunConcurrency` |
| Z22 | `apps/zcode-cli/packages/dynamic-workflow/src/facade/artifact-caps.ts:21-37` | 20MiB / 256KiB / 32 件 / title 120 / description 500 / id 64 |
| Z23 | `apps/zcode-cli/packages/bootstrap/src/app/workflow-artifact-publish.ts:480-500` | `EXTENSION_CONTENT_TYPES` 官方 17 项 |
| Z24 | `apps/zcode-cli/packages/core/src/tool/handlers/workflow-drafts.ts:9,74-100` | 官方草稿目录 `.zcode/workflow-drafts/`，文件名 `<slug>.dwf.ts`，同名 `-2`/`-3` 顺延，`.gitignore` 写 `*` |

实现使用 3.18.2 的 actor 搜索预算、模型绑定、UI 时间线模型和 VM 跨 realm 隔离语义。本机 ZCode 仍为 3.17.2；本插件不会修改该安装版本。VM 隔离相关测试位于上游 `dynamic-workflow-runtime/tests/security.test.ts`。

市场结构证据来自 [zcode-plugins](https://github.com/zai-org/zcode-plugins/tree/326805e8e6f7249fdec9c98f3478be468c14a064)：`AGENTS.md`、`marketplace.json`、`docs/PLUGIN_DEVELOPMENT.md`、`UI_PLUGIN.en.md`。

## 6. 上游测试复现（Windows）

以下命令与数字是 **2026-11-16 的历史实测记录**；2026-11-17 本轮**没有重跑**这两组上游测试，只保留复现方式与已知失败，避免把上游写成全绿。`scripts/test-upstream.mjs` 已就绪，但上游结论仍以历史记录为准，直到在 rc.3 机器上重新执行。

### 6.1 `%TEMP%` 权限导致的 6 项失败

```powershell
npx vitest run --config vitest.upstream.config.ts vendor/zcode/dynamic-workflow-runtime/tests/child-source-bundled.test.ts
# 6 failed：esbuild 子进程写 %LOCALAPPDATA%\Temp\child-source.mjs 报 Access is denied

$env:TEMP = "<repo>\.tmp-upstream"; $env:TMP = "<repo>\.tmp-upstream"
npx vitest run --config vitest.upstream.config.ts vendor/zcode/dynamic-workflow-runtime/tests/child-source-bundled.test.ts
# 6 passed
```

`scripts/test-upstream.mjs` 的目标行为就是在 win32 把 `TEMP`/`TMP` 指到 `<repo>/.tmp-upstream`、运行后清理，并保留退出码；它只做环境重定向，不改上游断言。

### 6.2 `convergence` 的两项时间断言

重定向 `TEMP` 后跑完整上游套件，结果是 **2146 passed / 2 failed**，不是 2148 全绿：

- `convergence` 的两项 10s 时间断言在本机分别耗时 20668ms 与 29488ms 而失败。
- 这是机器时间/调度差异，不是产品逻辑失败；不应通过改上游断言来“变绿”。若需要干净的上游结果，应在更快的 CI 机器上跑，或把这两项按环境 skip 并单独记录。

### 6.3 结论

上游测试通过不能替代 dsh Host 集成测试。当前仓库的本地测试复核基线是 **20 个文件 / 377 项**（2026-11-17 本轮实测，`npx vitest run --config vitest.config.ts`）；集成阶段新增断言后，`node scripts/verify.mjs` 的最终输出为 **21 个文件 / 499 项（499 passed + 0 skipped）**。新增测试覆盖工具契约、审批策略、快照投影、驱动、世界面、客户端、打包与 apply-ready 验收；Web/ACP 轮新增 journal 备份恢复、跨会话选择持久化、标签键盘/活区、runtime ripgrep 解析与 `.d.ts` sourceMappingURL 断言。

## 7. 复查与重新提取

只读 ASAR 工具为 [inspect-asar.mjs](../scripts/inspect-asar.mjs)。不提供 destination 时只列文件；提供时写到指定研究目录，不修改安装包。

```powershell
node scripts/inspect-asar.mjs "$env:LOCALAPPDATA/Programs/DeepSeek Harness/resources/app.asar" '^package.json$'
node scripts/inspect-asar.mjs "$env:LOCALAPPDATA/Programs/DeepSeek Harness/resources/app.asar" '^dsh/node_modules/@deepseek-ai/' .research/dsh
node scripts/inspect-asar.mjs "$env:LOCALAPPDATA/Programs/ZCode/resources/app.asar" '^(package.json$|out/)' .research/zcode-local
git -C .research/ZCode rev-parse HEAD
git -C .research/ZCode-v3.17.2 rev-parse HEAD
git -C .research/zcode-plugins rev-parse HEAD
git -C .research/ZCode diff a9fe401eede6e6e5e01be9048679c206fe6f02d9 HEAD -- apps/zcode-cli/packages/dynamic-workflow-runtime
```

dsh 已升到 `0.2.2-rc.3`，而 `.research/dsh/` 是 rc.1 快照；重新提取后应同步更新 `research/source-lock.json` 的 installed version、ASAR SHA256 与提取日期。该更新不属于 docs 工作区。

上游源码均保留其原仓库与许可证。本插件内 vendored 的 Apache-2.0 / MIT 源码附带上游版权头、`LICENSE` 与 `THIRD_PARTY_NOTICES.md`；主机适配代码另行维护，并在后续版本更新时重新比对来源锁。
