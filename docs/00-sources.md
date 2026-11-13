# 版本与证据

调研日期：2026-11-13，Asia/Shanghai。结论来自本轮读取的源码和本机安装包；静态分析不能替代运行时验收。

## 1. 已完成的采集

| 对象 | 版本或提交 | 证据 |
| --- | --- | --- |
| dsh 当前命令 | 用户目录 `.local/bin/dsh.cmd` | 转发到 DeepSeek Harness desktop 自带 CLI；wrapper 的旧注释仍写 0.2.0，应以包元数据为准 |
| DeepSeek Harness | `0.2.2-rc.1`，nightly | ASAR 根 `package.json`，build commit `c59d10aff167ad7eefead4b3a9082fb57c8fbfe8` |
| dsh Node | `24.21.0` | `resources/runtime/versions.json` 与用户 runtime 元数据 |
| 本机 ZCode | `3.17.2` | ASAR 根 `package.json`；EXE 产品版本 `3.17.2.9661` |
| ZCode 对应源码 | `v3.17.2`，`a9fe401eede6e6e5e01be9048679c206fe6f02d9` | 官方 tag，独立只读用途工作树 |
| ZCode 实现基线 | `3.18.2`，`fec975905a2abd4c07e35c40d51fa097a2258ec9` | 用户确认的最新开源版基线，源码位于 `.research/ZCode/` |
| 官方插件市场 | `326805e8e6f7249fdec9c98f3478be468c14a064` | `zai-org/zcode-plugins` |
| 本机旧自定义插件 | `dsh-multiagent 0.1.0` | web profile manifest 与插件文件 |

完整 SHA256、路径及验证状态见 [source-lock.json](../research/source-lock.json)。没有修改原安装包或 profile，没有读取凭据文件或执行模型任务。

## 2. 本机代码的真实形态

dsh 安装包大部分业务包提供 `README.md`、`README.zh.md`、带注释的编译后 `lib/index.js`、客户端 `lib/client.js`。少量 Cordis 基础包保留 TypeScript 源文件。**不能把全部提取结果称为原始 TypeScript 源码**：例如本机 `dsh-subagent` 没有 `.ts` 文件，manifest 声明的 `.d.ts` 也没有实际打包。

因此以实际存在的代码为准，并同时核对 README、实现和 bundle patch。已发现 `dsh-workflow` README 的“仅前台”说明落后于 `dsh-tool-workflow` 实现，后者明确支持后台 job。

ZCode 本机 ASAR 是打包后的宿主 JS 和前端 chunks；官方源码已完整提供 workflow，因此主要分析对应版本开源代码，本机包用于确认版本与构建中确有相应工具和界面。

## 3. dsh 证据索引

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
| D08 | `dsh-experimental-agent-team-profile/cordis.patch.yml` | 关闭旧 delegation tools，保留基础服务 |
| D09 | `dsh-workflow/README.md` | workflow 公共契约与无 journal/resume 的限制 |
| D10 | `dsh-workflow-ptc/lib/index.js` | `startChild` 使用 `startActivation`、caller delivery |
| D11 | `dsh-tool-workflow/README.md`、`lib/index.js` | 前台/后台 job、持久化展示事件 |
| D12 | `dsh-client-ui-workflow-run/lib/client.js` | Conversation definition 与 `conversation.chat.node` slot |
| D13 | `dsh-client-ui-subagent/README.md` | 子会话树、右侧栏、冷历史与消息控制 |
| D14 | `dsh-experimental-client-ui-agent-team/README.md` | roster、只读任务板、前端 projection |
| D15 | `dsh-agent-preset/skills/cordis-plugin-development/` | 本机插件设计、UI、存储、生命周期规则 |
| D16 | `dsh-commands/README.md` | slash command 的注册、执行与作用域 |
| D17 | `dsh-storage/README.md` | 独立于 Session log 的持久化能力 |
| D18 | `dsh-base/cordis.patch.yml` | spawn/fork、PTC、workflow 的默认组合 |

其他本机证据：`~/.dsh/profiles/desktop/package.json`、`~/.dsh/profiles/web/package.json`；仅提取 package/bundle 信息到报告，没有上传原始机器配置。

## 4. ZCode 证据索引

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

实现使用 3.18.2 的 actor 搜索预算、模型绑定、UI 时间线模型和 VM 跨 realm 隔离语义。本机 ZCode 仍为 3.17.2；本插件不会修改该安装版本。VM 隔离相关测试位于上游 `dynamic-workflow-runtime/tests/security.test.ts`。

市场结构证据来自 [zcode-plugins](https://github.com/zai-org/zcode-plugins/tree/326805e8e6f7249fdec9c98f3478be468c14a064)：`AGENTS.md`、`marketplace.json`、`docs/PLUGIN_DEVELOPMENT.md`、`UI_PLUGIN.en.md`。

## 5. 复查与重新提取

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

上游源码均保留其原仓库与许可证。本插件内 vendored 的 Apache-2.0 / MIT 源码附带上游版权头、`LICENSE` 与 `THIRD_PARTY_NOTICES.md`；主机适配代码另行维护，并在后续版本更新时重新比对来源锁。
