---
name: dsh-workflow-project
description: dsh-workflow plugin project: official-parity completion state, private repo DDNdles/dsh-workflow, active parity run.
metadata:
  type: project
---

- Project root: `C:\Users\30959\.claude\projects\bin\dsh-workflow`; package name `dsh-workflow` v0.1.0; **private** repo https://github.com/DDNdles/dsh-workflow (default `main`; parity work on `feat/official-parity-completion`, commit `b5de4e9` pushed).
- Architecture: vendored ZCode dynamic-workflow core under `vendor/zcode`; dsh host in `src/host` (tools, RPC, saved definitions), actor driver `src/driver/dsh.ts`, program executor/world `src/driver/world.ts`, managed runtime `src/runtime/managed.ts`, SQLite journal `src/journal/sqlite.ts`, React client `src/client/index.tsx`, authoring skill `skills/dynamic-workflows`.
- Baseline: ZCode 3.18.2, commit `fec975905a2abd4c07e35c40d51fa097a2258ec9`, checked out at `.research/ZCode`; official tool contracts live under `packages/contracts/src/tools/`. dsh runtime on this machine is 0.2.2-rc.3; the `.research/dsh` checkout is rc.1.
- State on 2026-11-17: the parity workflow `dwfrun-7822e897-3ddd-4612-bff8-170f2ae0ce1a` completed (13 phases, ~684M tokens) and produced `docs/parity-report.md`; gate is `node scripts/verify.mjs` = 473 passed / 0 skipped + parity 24 + snapshot `4d53880a6e8a`.
- Real verification round (2026-11-17): tarball installed into a scratch dsh profile via real `dsh plugin add`; `--dump-config` composed `dsh-workflow`; real headless run executed `GetWorkflowRun`; real `@deepseek-ai/dsh-user-approval` `ApprovalService` waterfall and the plugin's Save approval verified. Also fixed three report P0 bugs found by verification: drafts/fill write containment, UI approve adjustment hang, no-callId hostPending FIFO overwrite (each with a regression test that fails on the old code).
- Desktop GUI round (2026-11-17 13:06–13:22): drove the real Electron window. Plugins page lists “工作流” enabled; Workflow Center rendered run list/detail/result/tabs; Create approval card worked; run `dwfrun-21a2a039-c3c7-4ff8-b324-2545d2e6a80a` completed and published a markdown artifact; source tab showed the script. This exposed a blocking real-host bug: `DshDriver` read `ctx.workflowStallAfterMs`, which throws `without inject` in the Desktop scope, so CreateWorkflow failed after approval. Fixed with `readStallAfterMs()` + driver regression; rebuilt (dist is hardlinked into the Desktop profile) and restarted; rerun succeeded. Gate is now 474 passed / 0 skipped.
- Still not covered: Desktop/Electron GUI + read-screen, acp-transport approval session, real provider Create→fill→amend→resume, `--uninstall`, real `@vscode/ripgrep`, journal backup/restore, 6 non-en/zh locales, `.d.ts` sourceMappingURL cleanup (last P0), Desktop profile reinstall from tarball (current profile is a stale `file:` install with hardlinked dist and old locales, 0 journal runs).
- The `/workflow` command message must carry `source: {kind:'user'}` (fixed earlier).

Related: [[no-prior-work-reuse]], [[dsh-plugin-constraints]], [[dsh-workflow-verification]].
