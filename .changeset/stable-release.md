---
"@spiceai/spice-ai-provider": major
---

First stable release. From 1.0.0 the public API follows semantic versioning: `createSpice`, `createSpiceCloud`, `spice`, `VERSION`, and the `SpiceProvider` and `SpiceProviderSettings` types change incompatibly only in a new major version.

The major version follows the AI SDK's provider specification. 1.x implements `ProviderV4`, the specification that `ai` v7 uses. When a new `ai` major changes the provider specification, support for it ships as a new major version of this package.

The package now declares the Node.js version its AI SDK dependencies already require: 22 or later.
