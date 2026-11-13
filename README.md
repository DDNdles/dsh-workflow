# dsh-workflow

在 DeepSeek Harness 中实现 ZCode Dynamic Workflow。上游功能基线为 ZCode `3.18.2`，提交 `fec975905a2abd4c07e35c40d51fa097a2258ec9`。

当前阶段：**方案 A 已实现可安装版本 0.1.0，并已加入本机 dsh `desktop` profile；须经重启后的真实 Host/UI 验收，暂不宣称完整等价。**

## 调研结论

ZCode `/workflow` 是内置命令、`dynamic-workflows` skill、TypeScript 编译分析器、持久化执行引擎、宿主驱动与前端的组合，不是插件市场中一个可以直接复制的普通 skill。

移植其独立的编译器与执行核心，编写 dsh 宿主适配层和原生界面，保留官方 Agent Teams。两套编排共用 dsh 子智能体基础设施，但分别管理工作流实例与团队任务。

当前实现已接入上游 compiler/analyzer/runtime、SQLite journal、continuable actor driver、受策略管理的 `world.run`、用户审批边界，以及工作流中心的原生 Client slots。96 项本地测试、2,148 项上游测试、构建和类型检查通过。本机已通过 `dsh plugin --profile desktop add file:<workspace>` 安装，profile 依赖栈保留官方 Agent Teams；Host/Client 文件已在安装目录中。桌面应用当前未运行，新 bundle 会在下次启动时加载；真实 Host/模型联调及完整 UI/恢复验收尚未完成。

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
