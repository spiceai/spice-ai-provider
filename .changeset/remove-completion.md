---
"@spiceai/spice-ai-provider": major
---

Remove `completion()`. The Spice runtime serves no `/v1/completions` route, so every call through it failed with `404 Not Found`. Use `spice(modelId)`, `chat()`, or `languageModel()`, which call `/v1/chat/completions`.
