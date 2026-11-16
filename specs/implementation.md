# Implementation Contract

Approved: option A with the latest open-source ZCode baseline. The baseline is
3.18.2, commit fec975905a2abd4c07e35c40d51fa097a2258ec9, refreshed on 2026-11-13.
The desktop profile's `dsh.profile.bundles` list does not select any Agent Team
bundle; this plugin neither depends on nor claims to preserve or enable Agent
Teams, and only shares the `ctx.subagents` activation capacity if another
profile mounts one.

The upstream deterministic compiler, analyzer, engine, schema synthesis and script
runtime define workflow language semantics. The plugin owns its journal, run lifecycle,
DSH actor driver, permissions, saved definitions, artifacts and native client views.

Each actor has one durable DSH child session. Each ask has a host-bound instance and
submission tool. Committed submissions finish only the current turn. Idle actors may
be released and cold resumed without losing the transcript or reserving capacity.
The driver must wait for the owned turn boundary before dispatching the next ask.

Run state and artifacts must commit before publication. The journal implements the
upstream synchronous repository contract using SQLite transactions. Restart marks
orphaned runs interrupted. Resume replays an identical script; amendment creates a
successor seeded by matching predecessor results. Side effects interrupted between
execution and journal commit are reported honestly and do not promise exactly-once.

All UI and model mutations call the same host operations. Workflow authorization is
user-only and cannot be synthesized by a model tool. Reads and mutations require the
owning session/workspace. Scripts, world reads and processes follow the calling DSH
session policy. A new plugin does not rewrite user profiles or existing tools.

Required acceptance covers typed/untyped repeated asks, schema repair, actor capacity,
parallelism and provider pressure, stop/resume/amend, streamed reports and artifacts,
holes and escalation, saved workflow scopes and parameters, approval, historical
transcripts, native timelines, and coexistence with any other profile that mounts
Agent Teams. Exact upstream tests and genuine DSH host integration tests are both
required before declaring parity.
