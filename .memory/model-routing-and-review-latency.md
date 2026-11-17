---
name: model-routing-and-review-latency
description: Gemini/qwen availability changed during the build; long multi-file
  review prompts stall for many minutes, while tiny bounded asks complete.
metadata:
  node_type: memory
  type: feedback
  originSessionId: sess_9b8a249e-5772-42c0-9ec8-d37beeaac593
---

- The user first allowed only `gemini/gemini-3.8-flash-high`; that provider failed with “User location is not supported”.
- The user then said to replace all gemini with `USTC/qwen3.8-flash-next`. Qwen completed the intent/reference-research workflow, but review prompts covering many files stalled for 8–14 minutes at xhigh, medium, and low reasoning.
- The user later said “你其实可以使用gemini了”. Gemini tiny probes completed, but a two-agent multi-file review and a 57KB frontend edit also stalled for 7+ minutes.
- On 2026-11-16 the session model is `magpie/group/deepseek-v4.1-flash` (provider `magpie`, levels low/high/max, default max); `ListModels` confirms it is a valid full id. The user explicitly required the parity workflow's subagents to use this same model, so `subagent_model` was set to it — do not move subagents to another provider unless the user names it.

**Why:** the bottleneck is oversized prompts/edits, not just the provider. The user now prefers the session model for workflow subagents unless they say otherwise.

**How to apply:** use tiny, scoped asks (one file, at most 2 findings, bounded output), write workflow prompts in Chinese, and default subagents to the session model. If a workflow subagent makes no progress for ~5–8 minutes, stop/amend rather than waiting indefinitely; fall back to self-review for broad code audits. Link [[dsh-workflow-project]].
