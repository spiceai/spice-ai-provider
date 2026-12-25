# Spice AI Provider

The [Vercel AI SDK](https://ai-sdk.dev/) provider for [Spice](https://spiceai.org/). It lets `generateText`, `streamText`, `embed`, and the rest of the AI SDK use the models and embeddings that a Spice runtime serves, on your machine or on Spice Cloud.

Requires `ai` v7 and Node.js 22 or later.

## Install

```shell
npm install @spiceai/spice-ai-provider ai
```

## Quickstart

1. [Install Spice](https://spiceai.org/docs/installation) and add a model to a `spicepod.yaml`. This one runs a small open model on your machine, so it needs no API key:

   ```yaml
   version: v1
   kind: Spicepod
   name: quickstart

   models:
     - from: huggingface:huggingface.co/Qwen/Qwen3-0.6B-GGUF
       name: qwen
       files:
         - path: Qwen3-0.6B-Q8_0.gguf
   ```

2. Start the runtime in that directory:

   ```shell
   spice run
   ```

3. Call the model by its `name`:

   ```ts
   import { generateText } from "ai";
   import { spice } from "@spiceai/spice-ai-provider";

   const { text, usage } = await generateText({
     model: spice("qwen"),
     prompt: "In one sentence, what is Apache Arrow?",
   });

   console.log(text.trim());
   console.log(usage.totalTokens, "tokens");
   ```

   It prints the model's answer and the tokens used, such as:

   ```console
   Apache Arrow is an open-source framework designed for data processing and storage, optimized for high performance and efficient handling of binary data formats.
   270 tokens
   ```

Any [model](https://spiceai.org/docs/components/models) or [embedding](https://spiceai.org/docs/components/embeddings) that Spice supports works the same way: OpenAI, Anthropic, a local file, and others.

## Connect to a runtime

| Export                       | Connects to                                              |
| ---------------------------- | -------------------------------------------------------- |
| `spice`                      | The local runtime at `http://localhost:8090/v1`.         |
| `createSpice(settings)`      | The runtime at `settings.baseURL`, or the local runtime. |
| `createSpiceCloud(settings)` | Spice Cloud at `https://data.spiceai.io/v1`.             |

Settings, all optional:

| Setting   | Description                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `baseURL` | The runtime's URL, including `/v1`.                                                                                                                    |
| `apiKey`  | Sent as the `X-API-KEY` header to the runtime at `baseURL`.                                                                                            |
| `headers` | Extra headers sent with every request. A header given here replaces the one the provider sets under the same name, except [`User-Agent`](#user-agent). |
| `fetch`   | A custom `fetch`, for example to add middleware or to test without a network.                                                                          |

### A runtime with API key auth

When the runtime has [API key authentication](https://spiceai.org/docs/api/auth) enabled, pass the key:

```ts
import { createSpice } from "@spiceai/spice-ai-provider";

const spice = createSpice({
  baseURL: "https://spice.example.com/v1",
  apiKey: process.env.MY_SPICE_RUNTIME_KEY,
});
```

### Spice Cloud

`createSpiceCloud` reads the API key from the `SPICE_API_KEY` environment variable unless you pass `apiKey`:

```ts
import { createSpiceCloud } from "@spiceai/spice-ai-provider";

const spice = createSpiceCloud();
```

`SPICE_API_KEY` is read only when `baseURL` is on `spiceai.io`, so a key in the environment is never sent to another host. For any other runtime, pass `apiKey`.

## Models

### Chat

`spice(modelId)`, `spice.chat(modelId)`, and `spice.languageModel(modelId)` all return the same chat model, served by the runtime's `/v1/chat/completions`. `modelId` is the model's `name` in the spicepod.

```ts
import { streamText } from "ai";
import { spice } from "@spiceai/spice-ai-provider";

const result = streamText({
  model: spice("qwen"),
  prompt: "Count from 1 to 3.",
});

for await (const delta of result.textStream) {
  process.stdout.write(delta);
}
console.log((await result.usage).totalTokens, "tokens");
```

Streamed responses report token usage, as `generateText` does.

Provider options go under the `spiceai` key, for example `providerOptions: { spiceai: { user: "user-1" } }`.

### Embeddings

`spice.embeddingModel(modelId)` returns an embedding model served by the runtime's `/v1/embeddings`. `modelId` is the embedding's `name` in the spicepod. `spice.textEmbeddingModel(modelId)` is an alias.

```yaml
embeddings:
  - from: model2vec:minishlab/potion-base-2M
    name: potion
```

```ts
import { embed } from "ai";
import { spice } from "@spiceai/spice-ai-provider";

const { embedding } = await embed({
  model: spice.embeddingModel("potion"),
  value: "hello",
});
```

### Not served by Spice

- **Image models.** `spice.imageModel(modelId)` throws `NoSuchModelError`. It exists so that a Spice provider works wherever the AI SDK takes a provider, such as [`createProviderRegistry`](https://ai-sdk.dev/docs/reference/ai-sdk-core/provider-registry).
- **Legacy completions.** The runtime has no `/v1/completions` route, so there is no `completion()` model. Use a chat model.

## User agent

Every request names the provider first in its `User-Agent` header, as `spice-ai-provider/<version>`, followed by the AI SDK's own products. A `User-Agent` in the `headers` setting goes in front of it:

```ts
createSpice({ headers: { "User-Agent": "my-app/2.0" } });
// User-Agent: my-app/2.0 spice-ai-provider/1.0.0 ai/7.1.4 ...
```

The `VERSION` export holds the provider's version.

## Versioning

From 1.0.0 this package follows [semantic versioning](https://semver.org/). Its major version follows the AI SDK's provider specification:

| `@spiceai/spice-ai-provider` | `ai` | Provider specification |
| ---------------------------- | ---- | ---------------------- |
| 1.x                          | v7   | `ProviderV4`           |
| 0.2.x                        | v7   | `ProviderV4`           |
| 0.1.x                        | v5   | `ProviderV2`           |

When a new `ai` major changes the provider specification, support for it ships as a new major version of this package.

### Upgrading from 0.2

- `completion()` is removed. It failed on every call, because the runtime has no `/v1/completions` route. Use `spice(modelId)`, `chat()`, or `languageModel()`.
- An `apiKey` passed to `createSpice` is now sent to the runtime at any `baseURL`, not only to Spice Cloud.

## Example app

[`examples/sample-app`](https://github.com/spiceai/spice-ai-provider/tree/trunk/examples/sample-app) is a Next.js chat over the AI SDK's own docs, loaded into Spice from GitHub.

1. [Install Spice](https://spiceai.org/docs/installation).
2. In `examples/sample-app`, copy `.env.example` to `.env`, and set an OpenAI API key and a GitHub token for the data connector.
3. Start the runtime there:

   ```shell
   spice run
   ```

4. In another terminal, from the repository root, start the app:

   ```shell
   npm install
   npm run dev
   ```

5. Open http://localhost:3000 and ask about the AI SDK.

![The sample app answering a question about the AI SDK](https://github.com/user-attachments/assets/bbde759e-15c4-4667-b82c-1451c0b044a3)
