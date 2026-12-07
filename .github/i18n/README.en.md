<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/hero-en-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="../assets/hero-en.svg" />
  <img alt="dsh-workflow" src="../assets/hero-en.svg" width="100%" />
</picture>
<p>
  <a href="../../LICENSE"><img alt="License Apache-2.0" src="https://img.shields.io/badge/license-Apache_2.0-3A7BE0?style=flat-square&labelColor=24292F" /></a>
  <a href="../../package.json"><img alt="Node >=24" src="https://img.shields.io/badge/node-%E2%89%A524-3A7BE0?style=flat-square&labelColor=24292F&logo=node.js&logoColor=white" /></a>
  <a href="../../package.json"><img alt="DSH 0.2.x" src="https://img.shields.io/badge/dsh-0.2.x-3A7BE0?style=flat-square&labelColor=24292F" /></a>
  <a href="../../src/driver/dsh.ts"><img alt="TypeScript 5.9" src="https://img.shields.io/badge/typescript-5.9-3A7BE0?style=flat-square&labelColor=24292F&logo=typescript&logoColor=white" /></a>
  <a href="../../src/host/service.ts"><img alt="SQLite WAL" src="https://img.shields.io/badge/sqlite-WAL-3A7BE0?style=flat-square&labelColor=24292F&logo=sqlite&logoColor=white" /></a>
</p>
<p>
  <img alt="DeepSeek Harness" src="../assets/logo-dsh.png" width="22" height="22" align="absmiddle" />
  &nbsp;<strong>DeepSeek Harness</strong>
</p>
<p>
  <a href="../../README.md">简体中文</a> ·
  <strong>English</strong> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt.md">Português</a> ·
  <a href="README.ru.md">Русский</a>
</p>
<p>
  <a href="#architecture">01 Architecture</a> &nbsp;&nbsp;
  <a href="#install--usage">02 Install &amp; Usage</a> &nbsp;&nbsp;
  <a href="#capabilities--ui">03 Capabilities &amp; UI</a> &nbsp;&nbsp;
  <a href="#ecosystem-integration">04 Integration</a> &nbsp;&nbsp;
  <a href="#repository-layout">05 Repository</a> &nbsp;&nbsp;
</p>
</div>

**Typed, durable multi-agent dynamic workflows for DeepSeek Harness (DSH).** Author compile-checked TypeScript orchestration scripts directly from any conversation via `/workflow` and the bundled `dynamic-workflows` skill—complete with parallel subagent fan-out, streaming `channel()` pipelines, pre-run confirmation cards, live phase timelines, structured artifacts, and native Settings integration.

<p align="center">
  <img alt="Dynamic workflows UI preview" src="../../docs/preview.svg" width="100%" />
</p>

> **Design scope & attribution**: Workflows are **ephemeral and conversation-scoped** (no extra permanent left-sidebar page), all preferences live inside DSH's native Settings, and the plugin runs independently without requiring or enabling official Agent Teams. The underlying compiler and runtime are adapted from ZCode dynamic workflows; see [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) and [LICENSE](../../LICENSE) for full attribution.

<img alt="01" src="../assets/route-01.svg" width="100%" />

## Architecture

| Layer | Core Components | Responsibility |
| --- | --- | --- |
| **Authoring** | `/workflow` command + `dynamic-workflows` skill | Guides the model to design subagent topologies and author strict TypeScript scripts inline or under `.dsh/workflow-drafts/` |
| **Compiler & Runtime** | `vendor/zcode` + `src/driver/dsh.ts` | Type-checks `agent()`, `phase()`, `channel()`, `future()`, `hole()`, `files`/`git`/`world.run`, and `artifact.*` under TypeScript 5.9; executes continuable subagents under a concurrency governor |
| **Durable Journal** | SQLite WAL (`~/.dsh/dsh-workflow/journal.sqlite`) | Persists phases, nodes, artifacts, escalations, and holes across restarts with amendment cache reuse (`AmendWorkflow`) and resume (`ResumeWorkflowRun`) |
| **Native UI** | Inline cards + composer timeline dock + right-sidebar run detail + native Settings | Review graphs, scrub horizontal timelines, and tune models, concurrency, or sandbox permissions right inside the conversation |

<img alt="02" src="../assets/route-02.svg" width="100%" />

## Install & Usage

### Requirements

| Dependency | Requirement | Notes |
| --- | --- | --- |
| <img alt="DSH" src="../assets/logo-dsh.png" width="16" height="16" align="absmiddle" /> DeepSeek Harness | `>= 0.2.2-rc.1 < 0.3.0` | Works on CLI, Web, and Desktop clients |
| Node.js | `>= 24.0.0` | Uses built-in `node:sqlite` and native ESM |
| [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) (recommended) | `>= 0.1.0` | Opens any clicked workflow subagent in a native read-only right-sidebar chat tab |

### Install the plugin

Download the latest `dsh-workflow-0.1.4.tgz` from [Releases](https://github.com/DDNdles/dsh-workflow/releases), or build and pack from source:

```bash
git clone https://github.com/DDNdles/dsh-workflow.git
cd dsh-workflow
npm install
node scripts/verify.mjs
npm pack --pack-destination ~/.dsh/plugin-cache
```

**Option 1: CLI / Web profile**

```bash
dsh plugin --profile web add ~/.dsh/plugin-cache/dsh-workflow-0.1.4.tgz
node scripts/verify-profile.mjs --profile web
```

**Option 2: Desktop client**

Install the `.tgz` from **Settings → Plugins → Install from file**, or run the Desktop-bundled CLI and restart DeepSeek Harness:

```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "$env:USERPROFILE\.dsh\plugin-cache\dsh-workflow-0.1.4.tgz"
node scripts/verify-profile.mjs --profile desktop
```

After restarting:
1. Open **Settings → Dynamic workflows** to configure trigger mode, confirmation behavior, default subagent sandbox permission, and default model (all inherit the main session by default).
2. Type `/workflow <instructions>` in any conversation, review the phase topology and optional model/concurrency overrides, and approve to launch.

<img alt="03" src="../assets/route-03.svg" width="100%" />

## Capabilities & UI

| Surface / Feature | Location | Details |
| --- | --- | --- |
| **Pre-run Confirmation Card** | Chat stream | Displays the compiled phase and subagent graph with pre-launch `subagent_model` dropdown, sandbox permission, concurrency controls, and inline refinement feedback |
| **Phase Spine Card** | Chat stream | Crisp vector status lamps, continuous vertical rail, and right-aligned subagent whale badges; expand any phase to click directly into a subagent's session |
| **Compact Timeline Dock** | Above composer | Matches DSH's native Todo dock styling with an expandable, horizontally scrollable phase timeline and one-click jump to full details |
| **Run Detail Side Tab** | Right sidebar tab | Switch between horizontal graph and phase spine, adjust model/sandbox/concurrency live, inspect steps/events/artifacts/source, answer escalations, and fill `hole()` sites |
| **6 Structured Artifact Kinds** | Detail → Artifacts | Supports `file`, `markdown`, `chart`, `table`, `metrics`, and `board` (up to 32 artifact IDs and 16 versions per run, with inline preview and download) |
| **On-Demand Model Discovery** | `ListModels` / `WorkflowModels` + Settings | Avoids pre-injecting available models into system prompts; models query live configured DSH models, reasoning levels, `[current]`, and saved notes on demand via read-only `ListModels`, and update routing notes via `WorkflowModels` or Settings |

<img alt="04" src="../assets/route-04.svg" width="100%" />

## Ecosystem Integration

`dsh-workflow` integrates loosely with [`dsh-sidebar-chat`](https://github.com/DDNdles/dsh-sidebar-chat) with **zero hard boot dependency**:

- **When `dsh-sidebar-chat` is installed**: Clicking any subagent calls `globalThis.__DSH_SIDEBAR_CHAT__.openSession({ sessionId, parentSessionId, title, mode: 'unknown' })`, opening its full native conversation history in a read-only right-sidebar tab without a composer.
- **When `dsh-sidebar-chat` is not installed**: Subagent items stay display-only (non-clickable) while all core workflow features continue working normally.

<img alt="05" src="../assets/route-05.svg" width="100%" />

## Repository Layout

```text
dsh-workflow/
├── src/
│   ├── client/                   # UI: inline cards, composer dock, Spine/Timeline, run detail, model picker, Settings
│   ├── core/                     # Concurrency calculation and domain helpers
│   ├── driver/                   # DSH subagent driver, concurrency governor, and event bridge
│   └── host/                     # Cordis host entry, 10 model-facing tools (incl. ListModels / WorkflowModels), approval policy, SQLite journal
├── vendor/zcode/                 # Vendored dynamic workflow compiler, runtime, and presentation model
├── skills/dynamic-workflows/     # Bundled workflow authoring specification SKILL.md
├── locale/                       # 8 DSH UI locales (zh / en / ja / de / es / fr / pt / ru)
├── docs/                         # DSH plugin detail docs and vector previews (DETAIL.zh.md / DETAIL.md)
├── specs/parity.json             # Frozen contract snapshot for tools, budgets, and status enums
├── scripts/                      # build / verify / check-parity / install-profile / verify-profile
└── tests/                        # 20 test suites (509 unit and integration tests)
```

<details>
<summary>Show all 10 model-facing tools</summary>

| Tool | Purpose |
| --- | --- |
| `CreateWorkflow` | Compiles an inline `script` or draft `path` under strict TypeScript, runs confirmation, and launches a background workflow run |
| `AmendWorkflow` | Revises an existing `run_id` while replaying cached unchanged actor results; supports live in-place `max_concurrency` retuning |
| `FillWorkflowHole` | Splices a TypeScript body into a waiting `hole()` site and resumes execution |
| `GetWorkflowRun` | Returns run summary, token usage, phase states, subagent states, pending questions, holes, artifacts, and final result |
| `ListWorkflowRuns` | Lists workflow runs for the current workspace across conversations |
| `ResumeWorkflowRun` | Replays a stopped (non-`superseded`) workflow run |
| `ResolveWorkflowQuestion` | Answers a live subagent `escalate` question across sessions |
| `EvalWorkflowSnippet` | Synchronously evaluates a non-agent TypeScript snippet to test logic quickly |
| `ListModels` | ZCode-aligned zero-arg read-only catalog query: lists live host models, `reasoningLevels`, `contextWindow`, `[current]`, and saved notes on demand without pre-injecting models into context |
| `WorkflowModels` | Saves or updates user workflow routing preferences (`routing_guide`) and per-model notes (`model_notes`), or lists models with an optional provider filter |

</details>
