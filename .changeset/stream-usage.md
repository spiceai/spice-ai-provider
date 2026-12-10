---
"@spiceai/spice-ai-provider": patch
---

Report token usage from `streamText`. Streamed chat requests now ask the runtime for usage (`stream_options.include_usage`), which it otherwise leaves out, so `streamText(...).usage` was always empty.
