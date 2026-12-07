<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/hero-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/hero.svg" />
  <img alt="dsh-workflow" src=".github/assets/hero.svg" width="100%" />
</picture>
<p>
  <a href="LICENSE"><img alt="License Apache-2.0" src="https://img.shields.io/badge/license-Apache_2.0-3A7BE0?style=flat-square&labelColor=24292F" /></a>
  <a href="package.json"><img alt="Node >=24" src="https://img.shields.io/badge/node-%E2%89%A524-3A7BE0?style=flat-square&labelColor=24292F&logo=node.js&logoColor=white" /></a>
  <a href="package.json"><img alt="DSH 0.2.x" src="https://img.shields.io/badge/dsh-0.2.x-3A7BE0?style=flat-square&labelColor=24292F" /></a>
  <a href="src/driver/dsh.ts"><img alt="TypeScript 5.9" src="https://img.shields.io/badge/typescript-5.9-3A7BE0?style=flat-square&labelColor=24292F&logo=typescript&logoColor=white" /></a>
  <a href="src/host/service.ts"><img alt="SQLite WAL" src="https://img.shields.io/badge/sqlite-WAL-3A7BE0?style=flat-square&labelColor=24292F&logo=sqlite&logoColor=white" /></a>
</p>
<p>
  <img alt="DeepSeek Harness" src=".github/assets/logo-dsh.png" width="22" height="22" align="absmiddle" />
  &nbsp;<strong>DeepSeek Harness</strong>
</p>
<p>
  <strong>简体中文</strong> ·
  <a href=".github/i18n/README.en.md">English</a> ·
  <a href=".github/i18n/README.ja.md">日本語</a> ·
  <a href=".github/i18n/README.de.md">Deutsch</a> ·
  <a href=".github/i18n/README.es.md">Español</a> ·
  <a href=".github/i18n/README.fr.md">Français</a> ·
  <a href=".github/i18n/README.pt.md">Português</a> ·
  <a href=".github/i18n/README.ru.md">Русский</a>
</p>
<p>
  <a href="#核心架构">01 核心架构</a> &nbsp;&nbsp;
  <a href="#安装与使用">02 安装与使用</a> &nbsp;&nbsp;
  <a href="#能力与界面">03 能力与界面</a> &nbsp;&nbsp;
  <a href="#生态联动">04 生态联动</a> &nbsp;&nbsp;
  <a href="#仓库结构">05 仓库结构</a>
</p>
</div>

面向 **DeepSeek Harness (DSH)** 的**类型化、可持久化多智能体动态工作流插件**。在对话中通过 `/workflow` 与内置 `dynamic-workflows` 技能编写严格 TypeScript 编排脚本，支持并行子智能体扇出、`channel()` 流式流水线、启动前确认卡片、阶段时间线与产物交付，并原生融入设置页与对话交互。

<p align="center">
  <img alt="动态工作流界面预览" src="docs/preview.zh.svg" width="100%" />
</p>

> **设计边界与致谢**：工作流定位为**随对话按需创建的临时编排**（不额外占用独立左侧边栏固化页面），全部设置融入客户端原生「设置」页，不依赖也不启用官方 Agent Teams。底层编译器与运行时基于 ZCode 动态工作流适配，完整归属见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 [LICENSE](LICENSE)。

<img alt="01" src=".github/assets/route-01.svg" width="100%" />

## 核心架构

| 层级 | 核心组件 | 职责说明 |
| --- | --- | --- |
| **编排入口** | `/workflow` 命令 + `dynamic-workflows` 技能 | 引导模型设计子智能体拓扑并编写严格 TypeScript 脚本，支持内联脚本或 `.dsh/workflow-drafts/` 草稿路径 |
| **编译与运行** | `vendor/zcode` + `src/driver/dsh.ts` | 基于 TypeScript 5.9 静态校验 `agent()`、`phase()`、`channel()`、`future()`、`hole()`、`files`/`git`/`world.run` 与 `artifact.*`；通过持久子智能体会话执行并受并发治理器控制 |
| **持久化日志** | SQLite WAL（`~/.dsh/dsh-workflow/journal.sqlite`） | 完整记录运行阶段、节点、产物、提问与留白状态，支持重启恢复、修订缓存复用（`AmendWorkflow`）与中断续跑（`ResumeWorkflowRun`） |
| **原生界面** | 聊天卡片 + 输入框停靠时间线 + 右侧详情页 + 原生设置 | 无需跳转独立页面，在对话内直接审阅拓扑、滑动查看横向时间线、实时调节模型/并发/沙箱权限；设置页与模型选择器基于 `@deepseek-ai/dsh-client-ui-primitives` 并配备统一 1px 细线语义图标 |

<img alt="02" src=".github/assets/route-02.svg" width="100%" />

## 安装与使用

### 运行要求

| 依赖 | 要求 | 说明 |
| --- | --- | --- |
| <img alt="DSH" src=".github/assets/logo-dsh.png" width="16" height="16" align="absmiddle" /> DeepSeek Harness | `>= 0.2.2-rc.1 < 0.3.0` | 同时兼容 CLI、Web 与 Desktop 客户端 |
| Node.js | `>= 24.0.0` | 使用内置 `node:sqlite` 与 ESM 运行时 |
| [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat)（推荐可选） | `>= 0.1.1` | 安装后点击任意子智能体即可在右侧栏以原生对话页并排查看完整执行记录 |

### 安装插件

可直接从 [Releases](https://github.com/DDNdles/dsh-workflow/releases) 下载最新 `dsh-workflow-0.1.4.tgz`，或从源码自行构建打包：

```bash
git clone https://github.com/DDNdles/dsh-workflow.git
cd dsh-workflow
npm install
node scripts/verify.mjs
npm pack --pack-destination ~/.dsh/plugin-cache
```

**方式一：CLI / Web profile 安装**

```bash
dsh plugin --profile web add ~/.dsh/plugin-cache/dsh-workflow-0.1.4.tgz
node scripts/verify-profile.mjs --profile web
```

**方式二：Desktop 客户端安装**

在客户端 **设置 → 插件 → 从文件安装** 中选择 `.tgz` 包，或在客户端退出后使用内置 CLI 安装并重启：

```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "$env:USERPROFILE\.dsh\plugin-cache\dsh-workflow-0.1.4.tgz"
node scripts/verify-profile.mjs --profile desktop
```

安装重启后：
1. 在 **设置 → 动态工作流** 中可调整触发方式（自动/仅 `/workflow`/禁用）、启动前确认策略、默认子代理沙箱权限与默认模型（均支持「跟随主会话」）。
2. 在任意对话输入 `/workflow <任务描述>`，审阅阶段拓扑与可选并发/模型设置后点击允许即可启动。

<img alt="03" src=".github/assets/route-03.svg" width="100%" />

## 能力与界面

| 界面 / 能力 | 位置 | 特性说明 |
| --- | --- | --- |
| **启动前确认卡片** | 对话消息流 | 展示阶段与子智能体拓扑，支持启动前调整 `subagent_model`（实时读取可选模型列表）、沙箱权限与最大并发数，或提出修改意见退回修订 |
| **阶段清单卡片（Spine）** | 对话消息流 | 矢量状态灯 + 连续垂直轨线 + 右对齐鲸鱼子智能体徽章；展开即可直接点击任意子智能体查看其执行过程 |
| **紧凑时间线停靠栏** | 对话输入框上方 | 与原生待办框风格一致的轻量悬浮栏，内置可左右滑动的真实横向阶段时间线，随时展开或跳转至右侧运行详情 |
| **右侧运行详情标签页** | 右侧边栏 Tab | 支持横向时间线 / 阶段清单切换、运行中热调模型/权限/并发，查看步骤、事件、产物、源码、回答子代理提问与补全运行留白（`hole()`） |
| **6 类结构化产物** | 详情页「产物」标签 | 支持 `file`、`markdown`、`chart`、`table`、`metrics`、`board`（单次运行上限 32 个产物 ID、16 个版本，支持行内预览与下载） |
| **按需模型查询与偏好** | `ListModels` / `WorkflowModels` + 原生设置 | 不预先向系统提示词注入可用模型列表；模型通过只读工具 `ListModels` 按需实时查询宿主模型、推理强度、`[current]` 标注与自定义备注，并通过 `WorkflowModels` 或设置页维护选型偏好 |

<img alt="04" src=".github/assets/route-04.svg" width="100%" />

## 生态联动

`dsh-workflow` 与 [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) 采用**零硬依赖松耦合联动**：

- **已安装 `dsh-sidebar-chat` 时**：在聊天阶段卡片、停靠栏或右侧运行详情中点击任意子智能体，会通过 `globalThis.__DSH_SIDEBAR_CHAT__.openSession({ sessionId, parentSessionId, title, mode: 'unknown' })` 在右侧栏打开**原生侧边栏对话页**（与主对话一致渲染思考过程、工具调用与 Markdown，不含输入框）。
- **未安装 `dsh-sidebar-chat` 时**：子智能体条目保持只展示不可点击状态，不影响 `dsh-workflow` 任何核心编排与产物功能。

<img alt="05" src=".github/assets/route-05.svg" width="100%" />

## 仓库结构

```text
dsh-workflow/
├── src/
│   ├── client/                   # 前端组件：聊天卡片、输入框停靠栏、Spine/Timeline、运行详情、模型选择器、原生设置页
│   ├── core/                     # 并发计算与核心领域辅助
│   ├── driver/                   # DSH 子智能体驱动、并发治理器与事件桥接
│   └── host/                     # Cordis 插件入口、10 个模型面工具（含 ListModels / WorkflowModels）、审批策略、SQLite 持久化与配额恢复
├── vendor/zcode/                 # 适配自 ZCode 的动态工作流编译器、运行时与展示模型
├── skills/dynamic-workflows/     # 内置动态工作流编写规范 SKILL.md
├── locale/                       # 8 门 DSH 界面语言包（zh / en / ja / de / es / fr / pt / ru）
├── docs/                         # DSH 插件详情页文档与矢量预览图（DETAIL.zh.md / DETAIL.md）
├── specs/parity.json             # 工具契约、预算与状态枚举冻结快照
├── scripts/                      # build / verify / check-parity / install-profile / verify-profile
└── tests/                        # 20 个测试套件（509 项单测与集成测试）
```

<details>
<summary>展开查看 10 个模型面工具一览</summary>

| 工具名 | 作用 |
| --- | --- |
| `CreateWorkflow` | 接收内联 `script` 或草稿 `path`，经 TypeScript 静态编译与审批后启动后台动态工作流 |
| `AmendWorkflow` | 基于已有 `run_id` 修订脚本并复用未改动演员的缓存结果；仅修改 `max_concurrency` 时支持原地热调 |
| `FillWorkflowHole` | 向挂起中的运行留白（`hole()`）注入 TypeScript 实现体并继续执行 |
| `GetWorkflowRun` | 返回运行摘要、用量统计、阶段进度、子智能体状态、待答提问、留白、产物与结果 |
| `ListWorkflowRuns` | 按当前工作区列出跨会话的工作流运行记录 |
| `ResumeWorkflowRun` | 重放已停止（非 `superseded`）的工作流运行 |
| `ResolveWorkflowQuestion` | 跨会话回复子智能体通过 `escalate` 发起的待答提问 |
| `EvalWorkflowSnippet` | 同步执行无演员验证片段，用于快速检验局部逻辑与脚本输出 |
| `ListModels` | 对齐 ZCode 的无参只读目录查询：按需实时列出宿主已配置模型、`reasoningLevels`、`contextWindow`、`[current]` 标注及用户备注，不提前注入上下文 |
| `WorkflowModels` | 保存或更新用户自定义模型路由偏好（`routing_guide`）与单模型备注（`model_notes`），亦支持按 provider 筛选查询 |

</details>
