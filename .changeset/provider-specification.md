---
"@spiceai/spice-ai-provider": patch
---

Accept a Spice provider wherever the AI SDK takes a provider, such as `createProviderRegistry({ spice })`, which failed to typecheck because `SpiceProvider` left out `imageModel`. `SpiceProvider` now implements the whole `ProviderV4` specification. The runtime serves no image models, so `imageModel()` throws `NoSuchModelError`.
