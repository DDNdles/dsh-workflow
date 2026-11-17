---
name: dsh-workflow-verification
description: Verification commands, real dsh runtime checks, and Windows-only baseline
  failures for the dsh-workflow plugin.
metadata:
  node_type: memory
  type: reference
  originSessionId: sess_bfce1196-fbee-4ec4-a528-d7c8e789cb4d
---

- Local gate: `node scripts/verify.mjs` (build → tsc → tsc -p tsconfig.test.json → vitest → check-parity). On 2026-11-17: 21 files, **473 passed, 0 skipped**; parity 24 passed; snapshot `4d53880a6e8a` / 5666 bytes. Do not use `npm run verify` from ZCode's `world.run` on Windows: `npm` resolves to an extensionless sh shim and spawns with `ENOENT`; `scripts/verify.mjs` spawns every child with `process.execPath`.
- Upstream: `node scripts/test-upstream.mjs` = 2,148 tests; it redirects `TEMP/TMP` into `.tmp-upstream` so the 6 `child-source-bundled` tests pass. `convergence.test.ts` has one 10,000ms wall-clock assertion that fails on this machine (10,897 / 12,314 / 13,385 / 14,600ms across runs); never relax the vendored test.
- Real dsh 0.2.2-rc.3 CLI: `C:\Users\30959\AppData\Local\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd` (or the no-space shim `C:\Users\30959\.local\bin\dsh.cmd`, which sets `DSH_HOME=C:\Users\30959\.dsh`). `dsh plugin --profile <name> add <tarball>` installs via pnpm; `dsh --profile <name> --dump-config` composes the tree; `dsh --profile <name> --approval-policy never "<task>"` runs headless.
- Real approval package: `@deepseek-ai/dsh-user-approval` v0.2.2-rc.1 exists only in the checkout at `.research/dsh/dsh/node_modules/@deepseek-ai/dsh-user-approval`; `tests/helpers/context.ts` `loadRealApproval()` falls back to that file URL. The two real-ApprovalService acceptance cases pass; they skip only when the checkout is absent.
- Desktop profile (`~/.dsh/profiles/desktop`) is Electron-managed: the CLI refuses it with `profile "desktop" is managed exclusively by the Electron application`. It is currently a development `file:` install: `dist/host/index.js` and `dist/client.js` are **hardlinks** to the workspace, while `package.json` and `locale/*.json` are stale Nov-13 copies (missing `engines.dsh`, locales 2.8KB vs 8.4KB). `node scripts/verify-profile.mjs --profile desktop` fails on that, correctly. Its `~/.dsh/dsh-workflow/journal.sqlite` has 0 runs, so no real Desktop workflow has executed.

Link [[dsh-workflow-project]], [[dsh-plugin-constraints]].
