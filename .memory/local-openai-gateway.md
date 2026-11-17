---
name: local-openai-gateway
description: Local OpenAI-compatible endpoints used for real SDK adapter tests
  during the dsh-workflow build.
metadata:
  node_type: memory
  type: reference
  originSessionId: sess_9b8a249e-5772-42c0-9ec8-d37beeaac593
---

- User-provided gateway: `http://127.0.0.1:8326/v1`, model `workbuddy/deepseek-v4.1-flash`. Used successfully by the plugin's SDK adapter. The API key is stored in `~/.dsh/multiagent/config.json`; do not copy it into memory or the repo.
- A separate local gateway on `http://127.0.0.1:8045/v1` exposed `gemini-3.8-flash-high` and other Gemini/Claude/GPT models during this session.

Link [[dsh-workflow-project]].
