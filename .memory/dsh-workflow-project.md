---
name: dsh-workflow-project
description: dsh-workflow plugin project: official-parity completion state, private repo DDNdles/dsh-workflow, active parity run.
metadata:
  type: project
---

- Project root: `C:\Users\30959\.claude\projects\bin\dsh-workflow`; package name `dsh-workflow` v0.1.0; **private** repo https://github.com/DDNdles/dsh-workflow (default `main`; parity work on `feat/official-parity-completion`). Commits: `b5de4e9` parity, `298f4b9` hardening, `01a6ad2` stall-window fix, `8c627e7` chat rich approval detail + real-provider GUI round.
- Architecture: vendored ZCode dynamic-workflow core under `vendor/zcode`; dsh host in `src/host` (tools, RPC, saved definitions), actor driver `src/driver/dsh.ts`, program executor/world `src/driver/world.ts`, managed runtime `src/runtime/managed.ts`, SQLite journal `src/journal/sqlite.ts`, React client `src/client/index.tsx`, authoring skill `skills/dynamic-workflows`.
- Baseline: ZCode 3.18.2, commit `fec975905a2abd4c07e35c40d51fa097a2258ec9`, checked out at `.research/ZCode`; official tool contracts under `packages/contracts/src/tools/`. dsh runtime on this machine is 0.2.2-rc.3; the `.research/dsh` checkout is rc.1.
- State on 2026-11-17 (evening): gate `node scripts/verify.mjs` = **499 passed / 0 skipped** + parity 24 + snapshot `9a05cb0f5128` (5689 bytes). Commits: `b5de4e9` parity, `298f4b9` hardening, `01a6ad2` stall-window fix, `8c627e7` chat rich approval detail + real-provider GUI, plus the Web/ACP round commit (journal backup, `.d.ts` strip, UI restore, a11y, runtime ripgrep, `scripts/journal.mjs`, `scripts/verify-acp.mjs`).
- Web/ACP round (2026-11-17 19:2x–20:1x) proven in real hosts: same-id artifact v2→v1 switching in the web GUI; cross-session/reload selection restored from `localStorage`; tablist ArrowLeft/Right + aria-live status; 420×900 narrow screen with no horizontal overflow; ACP stdio skill→CreateWorkflow→`session/request_permission`→allow_once→run `dwfrun-cc99f047-…`; real `@vscode/ripgrep` via `app.asar.unpacked` (positive 2 matches, lookahead got `regex parse error`); journal `VACUUM INTO` backup + staging restore of the real 12-run journal; `.d.ts` sourceMappingURL stripped at build and asserted in the tarball.
- Desktop profile is a **tarball install** via the Desktop-owned CLI; current tarball `dsh-workflow-0.1.0-gui13.tgz`; `verify-profile --profile desktop` passes. Reinstall requires a new tarball filename (pnpm ignores same-path content changes). Tarballs live in `~/.dsh/plugin-cache/`. Scratch profiles `dwf-web` / `dwf-acp` hold the verification patch + tarball.
- Still not covered: Desktop uninstall, real Narrator reading in Electron, ACP reject/cancel + HTTP MCP variants, journal replacement while the app is running, cross-process journal leases, 6 non-en/zh locales, official tool-artifact store semantics, upstream 2,148 green (1 convergence timing assertion).
- The `/workflow` command message must carry `source: {kind:'user'}` (fixed earlier).
- Git transport on this machine (2026-11-17): HTTPS to github.com fails with `schannel: failed to receive handshake` / openssl `unexpected eof` even though TCP 443 and the local proxy 127.0.0.1:7897 are up; **SSH works**. Push/fetch with `git push git@github.com:DDNdles/dsh-workflow.git <branch>` (or fetch with an explicit refspec to update `origin/*`).

Related: [[no-prior-work-reuse]], [[dsh-plugin-constraints]], [[dsh-workflow-verification]].
