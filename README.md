# dsh-workflow

在 DeepSeek Harness 中实现 ZCode Dynamic Workflow 的调研与设计。

当前阶段：**调研完成，等待用户确认方案；尚未实现或安装新插件。**

## 调研结论

ZCode `/workflow` 是内置命令、`dynamic-workflows` skill、TypeScript 编译分析器、持久化执行引擎、宿主驱动与前端的组合，不是插件市场中一个可以直接复制的普通 skill。

建议移植其独立的编译器与执行核心，编写 dsh 宿主适配层和原生界面，保留官方 Agent Teams。两套编排共用 dsh 子智能体基础设施，但分别管理工作流实例与团队任务。

## 文档

- [本机 dsh：子智能体、团队、现有 workflow](docs/01-dsh-analysis.md)
- [ZCode：命令、skill、执行引擎和前端](docs/02-zcode-analysis.md)
- [候选方案、功能对照、实施与验收](docs/03-proposal.md)
- [版本、代码来源与复查方法](docs/00-sources.md)
- [机器可读版本锁](research/source-lock.json)

## 代码快照

| 本地目录 | 内容 |
| --- | --- |
| `.research/ZCode/` | 官方开源主分支，锁定提交见版本锁 |
| `.research/ZCode-v3.17.2/` | 与本机 ZCode 版本对应的官方 tag 工作树 |
| `.research/zcode-plugins/` | 官方插件市场源码 |
| `.research/dsh/` | 本机 dsh ASAR 中的包文档、编译后代码及前端 |
| `.research/zcode-local/` | 本机 ZCode ASAR 中的宿主与前端构建代码 |

这些目录已采集，仅保留在本机并被 Git 忽略。远程仓库保存调研、版本锁和只读提取工具，避免重复上传完整上游仓库、安装包或机器配置。

## 待确认

建议选择方案 A：以本机 ZCode 3.17.2 为功能基线，纳入经审查的上游运行时修复，保留官方团队；完成全部功能对照后再宣称等价。跨产品调度和旧 `dsh-multiagent` 的 JSON 项目治理单独确认范围。
