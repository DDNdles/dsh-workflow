---
name: dsh-plugin-constraints
description: Non-obvious dsh 0.2.x plugin-development constraints learned
  while building dsh plugins (verified again on 0.2.2-rc.3).
metadata:
  node_type: memory
  type: reference
  originSessionId: sess_9b8a249e-5772-42c0-9ec8-d37beeaac593
---

- dsh 0.2.x plugins are cordis bundles: `package.json` `dsh.bundle.patch`, optional `dsh.client`, and a `cordis.patch.yml` insert row; host and browser halves are separate.
- Profile `pnpm` file dependencies are hoisted real copies. After changing a local plugin, delete `node_modules/<plugin>` (and its `.pnpm` entry) and reinstall, or dsh silently runs the old copy. A `file:` install can end up with hardlinked `dist` plus stale copied `package.json`/locale files — reinstall from the packed tarball instead of trusting the directory.
- The `desktop` profile is Electron-owned: the CLI refuses `dsh --profile desktop --dump-config` and plugin management. Use a scratch profile cloned from a shipped template for real CLI checks.
- Cordis plugin scopes **throw** on reading a property that was not injected: `cannot get property "X" without inject`. `typeof ctx.optionalThing === 'number'` is not a safe probe. Use `ctx.get('name')` or a try/catch; test fakes that provide the property will hide the bug until a real Desktop run.
- Client extension points used: `main` keyed panel, `sidebar.panellist`, `plugins.row.config` with key `<package-name>#<patch-row-id>`, and `commandUi.register` for a slash command. Host routes use `ctx.webServer.register({kind:'exact', path, handler})`.
- dsh native sessions created with `ctx.agents.create` require messages built with `createUserMessage` (id + role); otherwise stored history fails validation on open.
- For “dsh agent” dispatch, create a top-level `ctx.agents.create` session per task so it appears in the dsh sidebar; subagent activations are nested children, not top-level conversations.

Link [[dsh-workflow-project]].
