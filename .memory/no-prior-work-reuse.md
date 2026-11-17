---
name: no-prior-work-reuse
description: User explicitly rejected the previous dsh plugin implementation and
  required deleting it before starting fresh.
metadata:
  node_type: memory
  type: feedback
  originSessionId: sess_9b8a249e-5772-42c0-9ec8-d37beeaac593
---

During the dsh-workflow build the user said: “不参考前作，删除前作”.

**Why:** the earlier `dsh-multiagent` plugin was considered unsuitable as a basis; the user wanted a clean implementation from the specs and official dsh APIs.

**How to apply:** for [[dsh-workflow-project]], do not copy from the deleted prior plugin. The prior copy was removed from `~/.dsh/profiles/desktop/local-plugins/dsh-multiagent`; start from the three spec markdown files and official dsh packages.
