# dsh-workflow

在 DeepSeek Harness 中实现 ZCode Dynamic Workflow。上游功能基线为 ZCode `3.18.2`，提交 `fec975905a2abd4c07e35c40d51fa097a2258ec9`。

当前阶段：**方案 A 已实现可安装版本 0.1.0，并已加入本机 dsh `desktop` profile；2026-11-15 已通过真实桌面冷启动、Host 激活和工作流列表读取验收，完整模型执行与恢复验收仍待完成。**

2026-11-16 修复打包依赖缺陷：vendored `@zcode/dynamic-workflow` 运行时依赖 `typescript`，但此前只作为 workspace/开发依赖，未随 dsh profile 安装，桌面端 Host 入口启动时报 `ERR_MODULE_NOT_FOUND: Cannot find package 'typescript'`，导致整个插件 entry 不激活；现已将 `typescript` 提升为直接依赖。

2026-11-16 修复 `/workflow` 命令崩溃：命令处理器注入的用户消息缺少 `source`，Agent Loop 读取 `message.source.kind` 时抛出 `Cannot read properties of undefined (reading 'kind')`，导致命令提交后本轮立即失败；现已补上 `source: { kind: 'user' }` 并增加回归测试。

## 调研结论

ZCode `/workflow` 是内置命令、`dynamic-workflows` skill、TypeScript 编译分析器、持久化执行引擎、宿主驱动与前端的组合，不是插件市场中一个可以直接复制的普通 skill。

移植其独立的编译器与执行核心，编写 dsh 宿主适配层和原生界面，保留官方 Agent Teams。两套编排共用 dsh 子智能体基础设施，但分别管理工作流实例与团队任务。

当前实现已接入上游 compiler/analyzer/runtime、SQLite journal、continuable actor driver、受策略管理的 `world.run`、用户审批边界，以及工作流中心的原生 Client slots。106 项本地测试、构建和类型检查通过；此前 2,148 项上游测试通过。本机已通过 `dsh plugin --profile desktop add file:<workspace>` 安装，profile 依赖栈保留官方 Agent Teams。2026-11-15 修复了 Client 服务注入缺失、Host skill 的 Windows CRLF 解析、入口返回值违反 Cordis 生命周期契约，以及桌面 RPC 通道和翻译注册问题；新增真实 Cordis Host/Client 激活与 Gateway 调用回归测试。已在 dsh `0.2.2-rc.1` 桌面冷启动中确认 Host 为 ACTIVE、Remote 接口已注册，中文工作流面板可读取运行列表。完整模型执行与恢复流程尚未验收。

## 文档

- [本机 dsh：子智能体、团队、现有 workflow](docs/01-dsh-analysis.md)
- [ZCode：命令、skill、执行引擎和前端](docs/02-zcode-analysis.md)
- [候选方案、功能对照、实施与验收](docs/03-proposal.md)
- [版本、代码来源与复查方法](docs/00-sources.md)
- [机器可读版本锁](research/source-lock.json)

## 代码快照

| 本地目录 | 内容 |
| --- | --- |
| `.research/ZCode/` | 实现基线 ZCode 3.18.2，锁定提交见版本锁 |
| `.research/ZCode-v3.17.2/` | 与本机 ZCode 版本对应的官方 tag 工作树 |
| `.research/zcode-plugins/` | 官方插件市场源码 |
| `.research/dsh/` | 本机 dsh ASAR 中的包文档、编译后代码及前端 |
| `.research/zcode-local/` | 本机 ZCode ASAR 中的宿主与前端构建代码 |

这些目录已采集，仅保留在本机并被 Git 忽略。远程仓库保存调研、版本锁和只读提取工具，避免重复上传完整上游仓库、安装包或机器配置。

3.17.2 只用于验证本机安装版本差异；实现以最新开源版 3.18.2 为准。跨产品调度和旧 `dsh-multiagent` 的 JSON 项目治理不属于已确认范围。
