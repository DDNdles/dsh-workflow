---
description: "Typed, durable ZCode dynamic workflows for DeepSeek Harness: compile-checked TypeScript orchestration, subagent fan-out, SQLite journaling, approvals, timelines, and artifacts."
kind: "package-bundle"
---

# dsh-workflow

English | [中文](README.zh.md)

## Summary

`dsh-workflow` brings ZCode `3.18.2` dynamic workflows to **DeepSeek Harness (`dsh`)** (`>=0.2.2-rc.1 <0.3.0`). Models author strict TypeScript orchestration scripts (with `agent()`, `phase()`, `channel()`, `future()`, `hole()`, `files`, `git`, `world.run`, `report()`, and `artifact.*`) through the `/workflow` slash command, the bundled `dynamic-workflows` skill, and ten model-facing tools, while users review phase graphs, adjust concurrency or subagent models, fill mid-run holes, answer escalations, and inspect timelines, transcripts, and artifacts in the Web or Desktop UI. Runs persist in a plugin-owned SQLite WAL journal (`~/.dsh/dsh-workflow/journal.sqlite`), survive restarts with replay/amendment caching, and coexist without depending on or enabling official Agent Teams.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### Install and verify the packed bundle

`dsh-workflow` requires **Node.js `>=24.0.0`** and **DeepSeek Harness `>=0.2.2-rc.1 <0.3.0`**. Build, pack, and validate the tarball in a minimal Cordis host context without touching any profile:

```sh
npm install
npm run verify:install
```

`npm run verify:install` runs `node scripts/install-profile.mjs --context` (build → `npm pack` → `tests/install-context.test.ts`), asserting that `dist/host/index.js` activates cleanly, `dshWorkflow` claims its gateway endpoints, all 10 model-facing tools register, and a single `dynamic-workflows` skill is mounted.

### Install into a CLI profile (`web`, `headless`, `acp`, or custom)

Pack a tarball and install it via `dsh plugin` (never link the workspace directly):

```sh
npm run build
npm pack --pack-destination ~/.dsh/plugin-cache
dsh plugin --profile web add ~/.dsh/plugin-cache/dsh-workflow-0.1.0.tgz
node scripts/verify-profile.mjs --profile web
```

Or run `node scripts/install-profile.mjs --profile <name>` to pack, add, check against workspace hardlinks, and verify the profile manifest.

### Install into the Desktop profile

The `desktop` profile is owned by the Electron application; the ordinary npm `dsh` CLI rejects `dsh plugin --profile desktop ...`. Install the packed tarball using either Desktop's **Plugins → Install from file** UI or the Desktop-bundled command runtime (`resources/runtime/cli/bin/dsh.cmd`), then fully restart DeepSeek Harness:

```powershell
& "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "$env:USERPROFILE\.dsh\plugin-cache\dsh-workflow-0.1.0.tgz"
node scripts/verify-profile.mjs --profile desktop
```

> [!NOTE]
> pnpm does not re-resolve an unchanged tarball path when the lockfile matches. Rename the rebuilt `.tgz` (for example `dsh-workflow-0.1.0-v2.tgz`) or remove the old entry before reinstalling. Never install `desktop` as a `file:` workspace dependency, as hardlinked files can be overwritten during rebuilds.

### What you get

#### Authoring & execution flow

1. **Slash command (`/workflow`)**: Invoke `/workflow <instructions>` in chat to expand a user-sourced prompt (`source: { kind: 'user' }`) that loads `dynamic-workflows`, designs the subagent topology, and invokes `CreateWorkflow`. Calling `/workflow` with empty arguments prints usage instructions without triggering a model turn. If another plugin already owns `/workflow`, `dsh-workflow` logs a warning and leaves the existing command intact.
2. **Bundled `dynamic-workflows` skill**: Registered via `ctx.skills.register` with `.zcode/` paths rewritten to `.dsh/`. Authoring tools (`CreateWorkflow` for inline/`path` scripts, `AmendWorkflow` for `script`/`path`, `FillWorkflowHole`, `SaveWorkflow`, and `EvalWorkflowSnippet`) require `dynamic-workflows` to be loaded in the active session (and re-loaded after compaction).
3. **Typed TypeScript scripts**: Compiled under strict TypeScript against the embedded facade declaration (`FACADE_DTS`) before execution:
   - `agent(name, systemOrOpts?)` / `agent.ask<T>(prompt)` — durable per-actor child sessions with schema synthesis from TypeScript interfaces and property JSDoc comments, FIFO request queuing for shared actors, and `submit_result` / `escalate` actor-scoped tools.
   - `phase("...")` — required compile-time stage markers used to build the approval and live timeline graph.
   - `channel<T>()` & `future()` — typed streaming pipelines across concurrent stages alongside `Promise.all` / `Promise.allSettled`.
   - `hole<T>(name, prompt?)` — typed mid-run continuation points where a branch pauses until filled via `FillWorkflowHole`.
   - `files.{glob, read, grep}`, `git.{changedFiles, diff, status, log}`, and `world.run` — workspace-contained read/command primitives recorded for deterministic replay on `ResumeWorkflowRun`.
   - `log()`, `report(item, artifactId?)` — live progress narration and incremental salvage delivered even when a run fails.
   - `artifact.{file, markdown, chart, table, metrics, board}` — six artifact kinds (up to 32 ids/run, 16 versions/id, 20 MiB per file, 256 KB per markdown, 17 supported file extensions).

#### Model-facing tools (10)

`src/host/tool-contracts.ts` is the single source of truth for schemas and output budgets (`24,000` bytes default; `400,000` bytes for `GetWorkflowRun`):

| Tool | Inputs | Outputs & behavior |
| --- | --- | --- |
| `CreateWorkflow` | Exactly one of `script`, `saved`, or `path`; optional `name`, `args` (with `path`), `max_concurrency`, `subagent_model` | Returns `{ ok, diagnostics, response, causalityGraph? }`, plus `status: "backgrounded"` and `backgroundTaskId` when launched |
| `AmendWorkflow` | `run_id`; at most one of `script` / `path` (omit both to keep predecessor); optional `name`, nullable `max_concurrency` / `subagent_model` | Supersedes predecessor and replays matching named-actor asks from cache; `max_concurrency`-only on an active run retunes in place with `retuned` |
| `FillWorkflowHole` | `run_id`, `hole_id` (site id e.g. `hole#21b40fca`), and exactly one of `script` / `path` | Splices body into the hole, rewrites run draft in place, and returns `CreateWorkflowOutput` shape plus `fill: { siteId, name, draftPath?, line? }` |
| `GetWorkflowRun` | `run_id` | Returns `summary`, `generatedAt`, `usage` (`spentTokens`), `phases`, `subagents`, `health`, `pendingQuestions?`, `holes?`, `artifacts?`, `result?`, `error?` |
| `ListWorkflowRuns` | Optional `limit` (clamped `1..50`, default `20`), `statuses?` | Lists project runs for the current `cwd` across sessions (`runs[]`, `truncated?`) |
| `ResumeWorkflowRun` | `run_id` | Replays a stopped non-`superseded` run (`{ ok: true, runId, response, status: "backgrounded", backgroundTaskId }`) |
| `ResolveWorkflowQuestion` | `question_id`, `answer` | Answers a live actor escalation across sessions (`{ ok: true, qid, response }`) |
| `ListSavedWorkflows` | None | Scans project and global `.dwf.ts` definitions (`workflows[]`, `invalid?`) |
| `SaveWorkflow` | `name`, `description`, `scope` (`project` \| `global`), one of `script` / `script_path`, optional `whenToUse`, `args`, `run_id` | Compiles, asks confirmation, and writes a `.dwf.ts` file with `/* zcode-workflow` YAML metadata |
| `EvalWorkflowSnippet` | One of `code` / `path`, optional `timeoutMs` (`1000..600000`, default `60000`) | Synchronously tests non-agent snippet logic (`{ ok, diagnostics, logs, response, durationMs }`; max 100 log lines × 2048 chars, 256 KiB return cap) |

`StopWorkflowRun` and `GetWorkflowRunRoster` are **not** model tools; stop is exposed as a UI RPC endpoint (`stop`) and roster data lives on `GetWorkflowRun`.

#### Drafts, saved workflows, and approval policy

| Purpose | Path | Notes |
| --- | --- | --- |
| Draft directory | `<cwd>/.dsh/workflow-drafts/` | Auto-initializes `.gitignore` (`*`); local mapping of `.zcode/workflow-drafts/` |
| Inline / saved drafts | `<cwd>/.dsh/workflow-drafts/<slug>-<hash8>.ts` | Written before compilation (`saved-<name>-<hash8>.ts` for saved runs) |
| Hole fill file | `<cwd>/.dsh/workflow-drafts/fill-<runId>-<holeId>.ts` | Editable working copy; successful fill rewrites the run draft in place |
| Project saved | `<cwd>/.dsh/workflows/<name>.dwf.ts` | Committed with repo; shadows same-named global definitions |
| Global saved | `~/.dsh/workflows/<name>.dwf.ts` | Available across projects on the machine |

| Operation | Confirmation behavior | Session-level allow (`${owner}:${operation}`) |
| --- | --- | --- |
| `CreateWorkflow` | Always asks (even in yolo/plan) | `allowAlways: "session"` (scoped to `CreateWorkflow` only) |
| `AmendWorkflow` / `FillWorkflowHole` | Skips when owned by current session, predecessor `stopReason !== "user"`, and no new provider is introduced; otherwise asks | `allowAlways: "session"` (tracked separately per operation) |
| `SaveWorkflow` | Always asks | **Forbidden** (`allowAlways: false`; "Always allow" hidden) |
| `EvalWorkflowSnippet` | Asks once only when compilation succeeds and script uses `world.run` | Standard tool permission |
| `ResumeWorkflowRun` / `ResolveWorkflowQuestion` | Never asks (`superseded` rejected) | — |

#### Web & Desktop UI surfaces

- **Workflow Center (`main` + `sidebar.panellist`)**: Session-scoped **Runs**, **Saved**, and global **Settings** (`WorkflowSettingsView`, also mounted in DSH global Settings via `settings.section` + `settings.section.icon`) views with schema-driven argument forms (`args-form.ts`), invalid-file diagnostics, shadowing notices, trigger mode (`alwaysOn` / `onDemand` / `disabled`), approval mode (`ask` / `alwaysAllow`), default subagent sandbox permission, and default subagent model controls.
- **Conversation integration (`conversation.chat.turnTail` & `conversation.approval.detail`)**: Renders ZCode-style `ApprovalCard` confirmation prompts (including pre-launch `subagent_model`, `subagent_permission`, and `max_concurrency` adjustments) and active run progress cards directly inside chat turns, plus rich previews inside native DSH approval cards (`ctx.on('approval/request', ..., { prepend: true })`).
- **Run Detail side tab (`sidebar.right.pane.tab`)**: Horizontal Timeline graph and Phase Spine list view toggle, Run & Per-Actor live sandbox permission (`inherit` / `read-only` / `workspace-write` / `danger-full-access`), model, and concurrency controls (`configureRun` / `configureActor`), Actors (live and cold transcripts), Steps, Events, Artifacts (version selector, inline Markdown, charts/tables/metrics/boards, file download), Source, interactive Questions, and Hole filler, with cold-session recovery and `localStorage` selection persistence.

#### Relationship with Official Agent Teams

`dsh-workflow` does **not** depend on, preserve, or enable official Agent Teams (`@deepseek-ai/dsh-experimental-agent-team*`). The local `desktop` profile's `dsh.profile.bundles` does not include any `agent-team` entry. Workflow actors use `ctx.subagents` directly without joining a team roster; if another profile independently mounts Agent Teams, both share only the process-wide `maxActiveSubagents` (default `8`) activation pool.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Architecture

```mermaid
flowchart TD
    Lead[Main Agent / Conversation] --> Cmd[/workflow & dynamic-workflows skill]
    Cmd --> Host[WorkflowService & Tool Contracts]
    Host --> Core[Strict TS Compiler & Graph Analyzer]
    Host <--> Journal[(SqliteJournal: ~/.dsh/dsh-workflow/journal.sqlite)]
    Host --> Runtime[Managed VM Runtime & World]
    Host --> Driver[DshDriver: ctx.subagents continuable actors]
    Host --> RPC[WorkflowRpcService: dshWorkflow/*]
    RPC --> Client[React Client Slots: Workflow Center / Turn Card / Run Tab]
```

### Design concept

- **Independent service seam**: `dsh-workflow` provides its own Cordis service (`dshWorkflow` via `TypertRemoteService`) rather than implementing `ctx.workflowEngine`, leaving built-in `@deepseek-ai/dsh-workflow` / `dsh-workflow-ptc` unaffected.
- **Deterministic compilation & replay**: Scripts are compiled and statically analyzed via vendored ZCode `3.18.2` (`@zcode/dynamic-workflow`, `@zcode/dynamic-workflow-runtime`) before execution. World reads (`files.*`, `git.*`, `world.run`) and actor ask boundaries are recorded in SQLite (`WAL`, `synchronous=FULL`) so `ResumeWorkflowRun` and `AmendWorkflow` replay completed steps without re-spending tokens.
- **Actor lifecycle & capacity**: `DshDriver` wraps `ctx.subagents.startActivation` (sending both rc.3 top-level fields and rc.1 `request` fields) and `sendMessage`, installs per-actor `submit_result` / `escalate` tools reading mutable `actor.current` ask state, backfills `messageBoundary` after engine settlement, retries 429/transient errors with `Retry-After`, uses exponential backoff (`250ms–8s`) on `ACTIVATION_LIMIT_REACHED`, and disposes activations on run settlement.
- **Approval waterfall & confirmation settings**: `WorkflowSettingsStore` (`~/.dsh/dsh-workflow/settings.json`) persists `triggerMode` (`alwaysOn` | `onDemand` | `disabled`), `approvalMode` (`ask` | `alwaysAllow`), `defaultSubagentPermission`, and `defaultSubagentModel`. When `approvalMode` is `'ask'`, model tool calls enter with `origin: 'tool'` and render either through `ctx.approval.request` (`allowed-once | rejected | cancelled | unavailable`) or directly in subscribed UI panels (`WorkflowTurnCard` / `WorkflowCenter`, including when `danger-full-access` sets `approval: 'never'` in interactive GUI mode, while keeping headless CLI fail closed).
- **Main session sandbox, `cwd`, & model consistency**: `World`, `DshProgramExecutor`, and `DshDriver` child actor sessions share the parent session's project `cwd`, `sandbox/mode` / `permission/preset`, and live `agent.model.current()` selection, propagating main-session events (`sandbox/mode`, `permission/preset`, `model/selection`) and live UI overrides (`configureRun`, `configureActor`) to resident subagent sessions.
- **Named RPC endpoints**: `WorkflowRpcService` exposes 26 named `@Remote` endpoints (`list`, `get`, `wait`, `approve`, `create`, `runSaved`, `stop`, `resume`, `amend`, `fill`, `answer`, `saved`, `savedGet`, `save`, `delete`, `models`, `artifact`, `transcript`, `reports`, `approvalPreview`, `subscribe`, `unsubscribe`, `settings`, `updateSettings`, `configureRun`, `configureActor`, plus the legacy `call` wrapper) checked per-endpoint against `remoteAccess.decide({ action: 'dshWorkflow/<endpoint>' })` and `peer.interactions === 'answer'` for mutations.

### Source map

| Path | Role |
| --- | --- |
| [`src/host/index.ts`](src/host/index.ts) | Cordis entry (`apply`), skill/command/tool registration, compaction re-gating, `approval/request` bridge |
| [`src/host/tool-contracts.ts`](src/host/tool-contracts.ts) | Single source of truth for the 10 model-facing tool schemas, budgets, and formatting |
| [`src/host/service.ts`](src/host/service.ts), [`src/host/notifications.ts`](src/host/notifications.ts) | Run orchestration, ZCode XML task/hole/escalation/stall notifications (`120,000`-char cap), `hostPending` approval bridge, draft/hole/amend/save/snippet execution |
| [`src/host/service-api.ts`](src/host/service-api.ts) | Host contracts (`ApprovalView`, `UiSnapshot`, `UiHole`, `WorkflowServiceApi`, `WorkflowApprovalBridge`) |
| [`src/host/approval-policy.ts`](src/host/approval-policy.ts) | Confirmation rules, `isOwnedPredecessor`, provider introduction checks, approval payload builder |
| [`src/host/drafts.ts`](src/host/drafts.ts), [`src/host/saved.ts`](src/host/saved.ts) | Draft/fill file management, `.dwf.ts` metadata parsing, workspace `realpath` containment |
| [`src/host/rpc.ts`](src/host/rpc.ts), [`src/host/dispatch.ts`](src/host/dispatch.ts) | `TypertRemoteService` endpoints, per-endpoint `remoteAccess` gating, error mapping |
| [`src/host/snapshot.ts`](src/host/snapshot.ts) | Tool & UI state projections, `UiHole` enrichment, artifact & report item projections |
| [`src/host/command.ts`](src/host/command.ts), [`src/host/skill.ts`](src/host/skill.ts), [`src/host/skill-body.ts`](src/host/skill-body.ts) | `/workflow` expansion and `.dsh/` skill body transformation |
| [`src/core/compile.ts`](src/core/compile.ts), [`src/core/concurrency.ts`](src/core/concurrency.ts) | TypeScript diagnostics, default concurrency formula `max(4, min(16, cores - 2))`, tri-state normalization |
| [`src/driver/dsh.ts`](src/driver/dsh.ts), [`src/driver/world.ts`](src/driver/world.ts) | Subagent actor driver, `files.*` / `git.*` / `world.run`, runtime `@vscode/ripgrep` resolution, artifact publishing |
| [`src/journal/sqlite.ts`](src/journal/sqlite.ts), [`src/journal/backup.ts`](src/journal/backup.ts) | Synchronous SQLite WAL journal (`node:sqlite`) and `VACUUM INTO` backup/restore helpers |
| [`src/runtime/managed.ts`](src/runtime/managed.ts) | Managed VM execution wrapper over `@zcode/dynamic-workflow-runtime` |
| [`src/client/`](src/client/index.tsx) | React client slots, Workflow Center, timeline & spine views, artifacts, holes, questions, saved forms, a11y |
| [`skills/dynamic-workflows/`](skills/dynamic-workflows/SKILL.md) | Bundled workflow authoring skill, patterns, and examples |
| [`vendor/zcode/`](vendor/zcode/SOURCE.json) | Vendored ZCode `3.18.2` core, runtime, and presentation timeline model |
| [`locale/`](locale/en.json) | 8 UI language dictionaries (`de`, `en`, `es`, `fr`, `ja`, `pt`, `ru`, `zh`; 1:1 key parity) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Sources, Versions & Evidence](docs/00-sources.md) — runtime/snapshot versions, ASAR extraction scripts, and evidence index.
- [DSH Host Analysis](docs/01-dsh-analysis.md) — `ctx.subagents`, `ctx.approval`, capacity limits, and tool restriction behavior.
- [ZCode Dynamic Workflow Analysis](docs/02-zcode-analysis.md) — `/workflow`, `dynamic-workflows` skill, 10 tool contracts, engine, and frontend.
- [Architecture Proposal & Implementation Status](docs/03-proposal.md) — Option A design, Team coexistence boundaries, and adaptation checklist.
- [Operations Manual](docs/04-operations.md) — installation, upgrades, uninstall, diagnostic logs, journal backup/restore, and troubleshooting.
- [Official Capability Parity Report](docs/parity-report.md) — full tool-by-tool matrix, real host verification logs, and open deltas.
- [Implementation Contract](specs/implementation.md) & [Parity Snapshot](specs/parity.json) — frozen contract invariants.

-----

<a id="model-experience"></a>
## Model Experience

### `/workflow` command & `dynamic-workflows` skill

#### What the model sees

Sending `/workflow <task>` injects a user-sourced prompt instructing the agent to load `dynamic-workflows` via the `skill` tool before writing a script. `CreateWorkflow` (for inline/`path` scripts), `AmendWorkflow` (for `script`/`path`), `FillWorkflowHole`, `SaveWorkflow`, and `EvalWorkflowSnippet` throw an actionable gate error if `dynamic-workflows` has not been loaded in the current session or after a `compaction/*` event.

#### Token effect

The skill body (including a single copy of `FACADE_DTS`) enters the session only when the model loads `dynamic-workflows` or runs `/workflow`.

#### KV Cache effect

The plugin adds no permanent system-prompt prefix of its own; skill text is appended only upon explicit load and re-gated after compaction.

### Model-facing tools (10 tools) & subagent sessions

#### What the model sees

The main model sees the 10 workflow tool schemas (`CreateWorkflow` .. `EvalWorkflowSnippet`), JSON outputs capped at `24,000` bytes (`400,000` bytes for `GetWorkflowRun`), and structured ZCode-format notifications (`<task-notification>`, `<workflow-hole>`, `<workflow-escalation>`, `<workflow-stall>`) bounded at `120,000` characters (`TASK_NOTIFICATION_MAX_CHARS`, suppressing spurious notices for `superseded` runs). Each workflow actor runs in an isolated child session with its own `submit_result` and `escalate` (optional `context`) tools; intermediate child transcripts stay out of the parent conversation unless inspected.

#### Token effect

Script submissions and `GetWorkflowRun` snapshots count in the parent context until compaction. Child actor sessions consume independent model contexts; `report()` and `artifact.*` keep large deliverables off the parent return path.

#### KV Cache effect

Tool definitions are prefix-stable while the plugin is mounted. Inside `AmendWorkflow`, unchanged named actors with byte-identical ask instructions settle from recorded journal cache at zero child tokens until a live workspace write or `world.run` invalidates downstream world-dependent asks.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

### Verification baseline & unverified scope

Verified by `node scripts/verify.mjs` on **2026-11-18** (**21 test files / 536 passed / 0 skipped**, parity snapshot `5094c03a509d`) and `node scripts/install-profile.mjs --context` (`10 passed`), with real-host acceptance recorded on **2026-11-17** and **2026-11-18** in [parity-report.md](docs/parity-report.md) covering real `ApprovalService` waterfall/allow/reject/cancel, Desktop GUI flows, Web GUI (`dwf-web`, through `web18`) settings/per-run & per-actor permission controls, end-to-end `/workflow` confirmation and completion under `danger-full-access`, `disabled` trigger gating, light/dark themes, cross-session artifacts/transcripts, skill loading, TurnCard/right-sidebar tabs, mobile layout, ACP stdio `allow_once` end-to-end, `@vscode/ripgrep` runtime resolution, all 8 UI locales (`de`/`en`/`es`/`fr`/`ja`/`pt`/`ru`/`zh`), and SQLite `VACUUM INTO` backup/restore. In DSH `0.2.2-rc.3` Web chat, active/pending workflows are approved in Workflow Center (DSH does not render `turnTail` inline before turn completion, nor toast `/api/commands/execute` `success` text without a follow-up turn); live `workspace-write` PTC execution inside console-less Windows subprocesses hits DSH's `windows-acl` console limitation (`STATUS_DLL_INIT_FAILED` / `worker-exit`), while in headless CLI `danger-full-access` sets `approval: 'never'` so `ctx.approval.request()` fails closed as designed. The current state **must not** be described as a complete clone ("完整复刻").

The following areas remain **unverified** (or host-constrained):

- **Desktop automated install / uninstall** (`--uninstall` on a real Desktop profile; Desktop installation requires Desktop's CLI or Plugin Manager).
- **Real Narrator audio capture** on Desktop Electron (UIA3 confirms `LiveSetting=1` and run-detail tablist keyboard navigation works, while Narrator ETW capture requires administrator privileges).
- **Live ACP reject / cancel transport & Streamable HTTP MCP variants** (plugin-side real `ApprovalService` reject/cancel fail-closed paths are verified in `tests/acceptance.test.ts`, while live ACP transport only ran stdio `allow_once` end-to-end).
- **Official tool-artifact store semantics & host display/TUI channels** (binary multipart attachments, paginated incremental snapshots, and DSH host UI framing are governed by the DSH host rather than plugin code).
- **Multi-process journal leases & hot replacement** (assumes one active Host process per `journal.sqlite`).
- **Full green upstream suite (`node scripts/test-upstream.mjs`)** (`child-source-bundled` passes with `%TEMP%` redirected, while `convergence.test.ts` exceeds its 10s wall-clock assertion on this machine).

### Known local differences from ZCode `3.18.2`

- **Draft and fill filenames**: Inline drafts use `<slug>-<hash8>.ts` (instead of `<slug>.dwf.ts` with `-2` suffixing) and hole fills use `fill-<runId>-<holeId>.ts` (instead of `<run-slug>.<hole-slug>.dwf.ts`), rewriting the run draft in place upon fill.
- **Workspace realpath containment**: All `path` sources (`CreateWorkflow`, `AmendWorkflow`, `FillWorkflowHole`, `SaveWorkflow`, `EvalWorkflowSnippet`) enforce workspace `realpath` containment and reject paths outside the workspace (intentional hardening; `FillWorkflowHole` `path` otherwise reads UTF-8 verbatim without stripping `/* zcode-workflow` blocks and rejects empty files with `workflow_fill_file_unreadable`).
- **Narrowed `SaveWorkflow` & `CreateWorkflow.saved` schemas**: `overwrite` and `shadowing` are server-derived by `SavedWorkflows.plan()` rather than passed by the model; `saved.path` is omitted.
- **Conditional offline `AmendWorkflow` approval**: Same-session owned offline runs (not user-stopped, no new provider) skip confirmation; live `max_concurrency`-only retuning matches ZCode `3.18.2` by skipping the prompt in-flight while refusing non-owned/`user`-stopped settled fallbacks with `workflow_run_settled`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

#### Version baseline

| Target | Version / Commit | Source |
| --- | --- | --- |
| Target dsh runtime | `0.2.2-rc.3` | Local `resources/app.asar` (`@deepseek-ai/dsh-desktop 0.2.2-rc.3`), `dsh --version` |
| ZCode baseline | `3.18.2`, commit `fec975905a2abd4c07e35c40d51fa097a2258ec9` | `.research/ZCode/package.json`, `research/source-lock.json` |
| Plugin `engines.dsh` | `>=0.2.2-rc.1 <0.3.0` | `package.json` |
| Extracted `.research/dsh/` snapshot | `0.2.2-rc.1` (captured 2026-11-13) | [docs/00-sources.md](docs/00-sources.md) |

#### Verification commands (`package.json` `scripts` & `scripts/`)

| Command | Purpose |
| --- | --- |
| `node scripts/verify.mjs` / `npm run verify` | Full verification gate: `build` → `tsc --noEmit` → `tsc -p tsconfig.test.json --noEmit` → `vitest run` → `check-parity` (using `process.execPath` directly in `verify.mjs` to avoid Windows `npm` shim issues) |
| `npm run build` | Bundle host ESM (`dist/host/index.js`) and client CJS (`dist/client.js`), strip all `.map` and `sourceMappingURL` comments |
| `npm run typecheck` / `npm run typecheck:tests` | Type-check `src` and `src` + `tests` |
| `npm test` | Run repository Vitest suite (`vitest.config.ts`) |
| `npm run check:parity` / `node scripts/check-parity.mjs` | Run `tests/parity.test.ts` and verify `specs/parity.json` is unchanged (`--update` refreshes the snapshot via `PARITY_UPDATE=1`) |
| `npm run verify:install` | Build, `npm pack`, and verify packed tarball in a minimal Cordis context (`tests/install-context.test.ts`) |
| `npm run test:upstream` | Run vendored ZCode upstream test suite with `%TEMP%`/`%TMP%` redirected on Windows |
| `node scripts/journal.mjs` / `node scripts/verify-acp.mjs` | SQLite journal integrity/backup/restore drills and ACP stdio end-to-end check |

#### Local `.research/` snapshots (git-ignored)

| Directory | Contents |
| --- | --- |
| `.research/ZCode/` | Implementation baseline ZCode `3.18.2` |
| `.research/ZCode-v3.17.2/` | Official tag checkout matching local ZCode installation |
| `.research/zcode-plugins/` | Official ZCode plugin marketplace source |
| `.research/dsh/` | Extracted local dsh `0.2.2-rc.1` ASAR package docs, compiled host, and frontend |
| `.research/zcode-local/` | Extracted local ZCode ASAR host and frontend builds |

</details>
