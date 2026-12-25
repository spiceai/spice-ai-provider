---
"@spiceai/spice-ai-provider": minor
---

Identify the provider to the runtime. Every request now names `spice-ai-provider/<version>` first in its `User-Agent` header, ahead of the AI SDK's own products, and a `User-Agent` passed in the `headers` setting goes in front of it. The new `VERSION` export holds the version string.
