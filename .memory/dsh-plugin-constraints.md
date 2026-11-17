---
name: dsh-plugin-constraints
description: Non-obvious dsh 0.2.x plugin-development constraints learned
  while building dsh plugins (verified again on 0.2.2-rc.3 desktop).
metadata:
  node_type: memory
  type: reference
  originSessionId: sess_9b8a249e-5772-42c0-9ec8-d37beeaac593
---

- dsh 0.2.x plugins are cordis bundles: `package.json` `dsh.bundle.patch`, optional `dsh.client`, and a `cordis.patch.yml` insert row; host and browser halves are separate.
- Profile `pnpm` file dependencies are hoisted real copies. After changing a local plugin, delete `node_modules/<plugin>` (and its `.pnpm` entry) and reinstall, or dsh silently runs the old copy. A `file:` install can end up with hardlinked `dist` plus stale copied `package.json`/locale files. `pnpm add <same tarball path>` also keeps the old integrity — copy the rebuilt tarball to a **new filename** (or `pnpm remove` first).
- The `desktop` profile is Electron-owned for `--dump-config`/boot (`rejectElectronProfile`), but the Desktop-owned CLI `resources/runtime/cli/bin/dsh.cmd` runs `@deepseek-ai/dsh-desktop-host/lib/cli.js` with `manageDesktopProfile: true`, so `plugin --profile desktop add/remove` works. Use a scratch profile cloned from a shipped template for ordinary CLI checks.
- Cordis plugin scopes **throw** on reading a property that was not injected: `cannot get property "X" without inject`. `typeof ctx.optionalThing` is not a safe probe. Use `ctx.get('name')` or a try/catch; test fakes that provide the property hide the bug until a real Desktop run.
- **Subagent activation spec changed in dsh 0.2.2-rc.3**: `ctx.subagents.startActivation(spec)` reads `spec.parent`/`spec.cwd`/`spec.prompt`/`spec.agentOptions`/`spec.maxDepth` at the top level; rc.1 read them under `spec.request`. Send both shapes (top-level fields + nested `request`) so one driver works on both; each version ignores the other's keys. `spec.parent.id` on an undefined parent is the classic `Cannot read properties of undefined (reading 'id')`.
- `sessionPersistence.stat(id)` on rc.3 throws for an id that has no host session yet; a fresh actor's deterministic `dwfa-…` id is in that state until `startActivation` creates it, so catch that error and treat it as "no stored session".
- `exec.agent` handed to a tool `execute` can be a tool-scope facade without `session.header`; resolve the exact live agent with `ctx.agents.get(agent.id)` before handing it to a driver that calls `startActivation` (`childSessionMeta` reads `parent.session.header.id`).
- Journal `putNode` replaces the whole row, and the engine settles the ask node inside the driver's `askTurnEnded`/`askSubmitAttempted` sink calls. Any node field the driver backfills (e.g. `messageBoundary` for Amend cache import) must be written **after** those calls, or settlement wipes it.
- A profile install contains only the plugin: `@deepseek-ai/dsh-tool-fs-search` (and `@vscode/ripgrep`) are NOT in the profile `node_modules`, so `createRequire` from the plugin cannot resolve them. Resolve the shipped binary directly from `process.resourcesPath/app.asar.unpacked/dsh/node_modules/@vscode/ripgrep-<platform>-<arch>/bin/rg[.exe]` (Electron exposes `resourcesPath`; plain Node does not). `rg` also skips hidden directories, so grep probes must live in a visible path.
- `tsc` appends `//# sourceMappingURL=…` to every vendored `.d.ts` even when maps are deleted; strip the comment in the build step and assert it across `.d.ts` as well as js/css, otherwise the published tarball references files it does not ship.
- Client UI state that must survive a renderer reload belongs in `localStorage` (the renderer provides it; absent in SSR tests). This plugin keys `dsh-workflow:last-run:<sessionId>`, `dsh-workflow:last-session`, `dsh-workflow:center-tab`. dsh can restore a run tab whose owning session is closed and then sits on a dsh-owned "The owning DSH session must be open" + loading spinner.
- Real GUI acceptance is easier in `dsh web` than in the Electron window: scratch `dwf-web` profile + token URL. Playwright clicks may time out on dsh overlays; scoped `page.evaluate(() => button.click())` by exact visible text is the reliable fallback for approval/发送/tab buttons. Do not spawn `dsh.cmd` through cmd.exe from Node — spawn `DeepSeek Harness.exe` with `ELECTRON_RUN_AS_NODE=1` and the `dsh-desktop-host/lib/cli.js` path instead (install path contains spaces).
- Client extension points used: `main` keyed panel, `sidebar.panellist`, `sidebar.right.pane.tab[.title]`, `conversation.chat.turnTail`, `conversation.approval.detail` (a `single` child of `conversation.approval.card`; render it at `priority:-1` to shadow `dsh-client-ui-chat`'s command extractor — but reproduce the command fallback yourself for non-workflow approvals), `plugins.row.config` with key `<package-name>#<patch-row-id>`, and `commandUi.register` for a slash command. Host routes use `ctx.webServer.register({kind:'exact', path, handler})`.
- dsh native sessions created with `ctx.agents.create` require messages built with `createUserMessage` (id + role); otherwise stored history fails validation on open.
- For “dsh agent” dispatch, create a top-level `ctx.agents.create` session per task so it appears in the dsh sidebar; subagent activations are nested children, not top-level conversations.

Link [[dsh-workflow-project]], [[dsh-workflow-verification]].
