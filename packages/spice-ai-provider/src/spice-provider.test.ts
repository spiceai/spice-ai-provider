import { readFileSync } from "node:fs";
import { NoSuchModelError } from "@ai-sdk/provider";
import { createProviderRegistry, embed, generateText, streamText } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSpice, createSpiceCloud, spice, VERSION } from "./index.js";

// Every test sends its request through the `fetch` setting, so the whole
// request path runs (URL, headers, body) and nothing touches the network.
//
// Expected values come from the documented contract, not from this package:
// the README for the defaults and the API key rules, and the OpenAI wire
// format the runtime's `/v1/chat/completions` and `/v1/embeddings` speak.

const LOCAL_CHAT_URL = "http://localhost:8090/v1/chat/completions";
const LOCAL_EMBEDDINGS_URL = "http://localhost:8090/v1/embeddings";
const CLOUD_CHAT_URL = "https://data.spiceai.io/v1/chat/completions";

interface CapturedRequest {
  url: string;
  method: string | undefined;
  headers: Headers;
  body: Record<string, unknown>;
}

function mockFetch(respond: () => Response) {
  const requests: CapturedRequest[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    requests.push({
      url: input instanceof Request ? input.url : String(input),
      method: init?.method,
      headers: new Headers(init?.headers),
      body:
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {},
    });
    return respond();
  };
  return { fetch, requests };
}

// The products in the request's User-Agent, in order: `name/version` tokens.
function userAgentProducts(request: CapturedRequest): string[] {
  return (request.headers.get("user-agent") ?? "").split(" ").filter(Boolean);
}

function only(requests: CapturedRequest[]): CapturedRequest {
  expect(requests).toHaveLength(1);
  return requests[0]!;
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const chatResponse = () =>
  json({
    id: "chatcmpl-1",
    object: "chat.completion",
    created: 1_700_000_000,
    model: "test-model",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: "Hello from Spice" },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
  });

const streamedChatResponse = () => {
  const chunk = (fields: Record<string, unknown>) => ({
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1_700_000_000,
    model: "test-model",
    ...fields,
  });
  const delta = (
    delta: Record<string, unknown>,
    finish_reason: string | null,
  ) => chunk({ choices: [{ index: 0, delta, finish_reason }] });
  const events = [
    delta({ role: "assistant", content: "Hello" }, null),
    delta({ content: " from Spice" }, null),
    delta({}, "stop"),
    // With `stream_options.include_usage`, usage arrives in a final chunk
    // that has no choices.
    chunk({
      choices: [],
      usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
    }),
  ];
  const body =
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") +
    "data: [DONE]\n\n";
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
};

const embeddingResponse = () =>
  json({
    object: "list",
    data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2, 0.3] }],
    model: "test-embedding",
    usage: { prompt_tokens: 2, total_tokens: 2 },
  });

beforeEach(() => {
  // Start every test without an ambient key, whatever the machine has set.
  vi.stubEnv("SPICE_API_KEY", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("base URL", () => {
  it("defaults to the local runtime", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    const { text } = await generateText({
      model: createSpice({ fetch })("test-model"),
      prompt: "Hi",
    });

    expect(text).toBe("Hello from Spice");
    const request = only(requests);
    expect(request.url).toBe(LOCAL_CHAT_URL);
    expect(request.method).toBe("POST");
    expect(request.body.model).toBe("test-model");
  });

  it("uses a custom base URL and ignores its trailing slash", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpice({ fetch, baseURL: "https://spice.example.com/v1/" })(
        "test-model",
      ),
      prompt: "Hi",
    });

    expect(only(requests).url).toBe(
      "https://spice.example.com/v1/chat/completions",
    );
  });

  it("createSpiceCloud targets Spice Cloud", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpiceCloud({ fetch, apiKey: "cloud-key" })("test-model"),
      prompt: "Hi",
    });

    expect(only(requests).url).toBe(CLOUD_CHAT_URL);
  });

  it("createSpiceCloud still targets Spice Cloud when baseURL is undefined", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpiceCloud({
        fetch,
        apiKey: "cloud-key",
        baseURL: undefined,
      })("test-model"),
      prompt: "Hi",
    });

    expect(only(requests).url).toBe(CLOUD_CHAT_URL);
  });
});

describe("API key", () => {
  it("sends no key to a runtime that was given none", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpice({ fetch })("test-model"),
      prompt: "Hi",
    });

    const { headers } = only(requests);
    expect(headers.get("x-api-key")).toBeNull();
    expect(headers.get("authorization")).toBeNull();
  });

  it("sends an explicit key to a self-hosted runtime as X-API-KEY", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpice({
        fetch,
        baseURL: "https://spice.example.com/v1",
        apiKey: "runtime-key",
      })("test-model"),
      prompt: "Hi",
    });

    const { headers } = only(requests);
    expect(headers.get("x-api-key")).toBe("runtime-key");
    // Spice takes the key in X-API-KEY, not as an OpenAI-style bearer token.
    expect(headers.get("authorization")).toBeNull();
  });

  it("reads SPICE_API_KEY for Spice Cloud", async () => {
    vi.stubEnv("SPICE_API_KEY", "env-key");
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpiceCloud({ fetch })("test-model"),
      prompt: "Hi",
    });

    expect(only(requests).headers.get("x-api-key")).toBe("env-key");
  });

  it("prefers an explicit key over SPICE_API_KEY", async () => {
    vi.stubEnv("SPICE_API_KEY", "env-key");
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpiceCloud({ fetch, apiKey: "explicit-key" })("test-model"),
      prompt: "Hi",
    });

    expect(only(requests).headers.get("x-api-key")).toBe("explicit-key");
  });

  it.each([
    ["the Spice Cloud apex", "https://spiceai.io/v1"],
    ["a Spice Cloud subdomain", "https://eu.data.spiceai.io/v1"],
  ])("sends SPICE_API_KEY to %s", async (_name, baseURL) => {
    vi.stubEnv("SPICE_API_KEY", "env-key");
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpice({ fetch, baseURL })("test-model"),
      prompt: "Hi",
    });

    expect(only(requests).headers.get("x-api-key")).toBe("env-key");
  });

  it.each([
    ["the local runtime", undefined],
    ["a self-hosted runtime", "https://spice.example.com/v1"],
    [
      "a host that only starts with spiceai.io",
      "https://spiceai.io.attacker.example/v1",
    ],
    [
      "a host that only contains .spiceai.io",
      "https://data.spiceai.io.attacker.example/v1",
    ],
    [
      "a host that only ends with the letters spiceai.io",
      "https://notspiceai.io/v1",
    ],
    [
      "a URL that names spiceai.io in its path",
      "https://attacker.example/data.spiceai.io/v1",
    ],
    [
      "a URL that names spiceai.io in its query",
      "https://attacker.example/v1?host=.spiceai.io",
    ],
    [
      "a URL that names spiceai.io in its user info",
      "https://data.spiceai.io@attacker.example/v1",
    ],
  ])("never sends SPICE_API_KEY to %s", async (_name, baseURL) => {
    vi.stubEnv("SPICE_API_KEY", "env-key");
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpice({ fetch, baseURL })("test-model"),
      prompt: "Hi",
    });

    expect(only(requests).headers.get("x-api-key")).toBeNull();
  });

  it("fails before any request when Spice Cloud has no key", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    await expect(async () =>
      generateText({
        model: createSpiceCloud({ fetch })("test-model"),
        prompt: "Hi",
      }),
    ).rejects.toThrow(/SPICE_API_KEY/);
    expect(requests).toHaveLength(0);
  });
});

describe("headers", () => {
  it("sends extra headers with every request", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpice({ fetch, headers: { "X-Trace-Id": "trace-1" } })(
        "test-model",
      ),
      prompt: "Hi",
    });

    expect(only(requests).headers.get("x-trace-id")).toBe("trace-1");
  });

  it("lets a header replace the one the provider sets", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpice({
        fetch,
        apiKey: "from-api-key",
        headers: { "x-api-key": "from-headers" },
      })("test-model"),
      prompt: "Hi",
    });

    expect(only(requests).headers.get("x-api-key")).toBe("from-headers");
  });
});

describe("user agent", () => {
  const packageVersion = (
    JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version: string }
  ).version;

  it("reports the version in package.json", () => {
    expect(VERSION).toBe(packageVersion);
  });

  it("names the provider and its version first", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpice({ fetch })("test-model"),
      prompt: "Hi",
    });

    const products = userAgentProducts(only(requests));
    expect(products[0]).toBe(`spice-ai-provider/${packageVersion}`);
    // The AI SDK's own products stay on the request, after the provider's.
    expect(products.length).toBeGreaterThan(1);
  });

  it("puts a User-Agent from the settings in front of its own", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpice({ fetch, headers: { "User-Agent": "my-app/2.0" } })(
        "test-model",
      ),
      prompt: "Hi",
    });

    const products = userAgentProducts(only(requests));
    expect(products.slice(0, 2)).toEqual([
      "my-app/2.0",
      `spice-ai-provider/${packageVersion}`,
    ]);
    expect(products.filter((product) => product === "my-app/2.0")).toHaveLength(
      1,
    );
  });

  it("keeps a User-Agent given for one call", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpice({ fetch })("test-model"),
      prompt: "Hi",
      headers: { "User-Agent": "one-call/3.0" },
    });

    const products = userAgentProducts(only(requests));
    expect(products[0]).toBe(`spice-ai-provider/${packageVersion}`);
    expect(products).toContain("one-call/3.0");
  });

  it("names the provider on streamed and embedding requests too", async () => {
    const streamed = mockFetch(streamedChatResponse);
    const result = streamText({
      model: createSpice({ fetch: streamed.fetch })("test-model"),
      prompt: "Hi",
    });
    await result.text;

    const embedded = mockFetch(embeddingResponse);
    await embed({
      model: createSpice({ fetch: embedded.fetch }).embeddingModel(
        "test-embedding",
      ),
      value: "hello",
    });

    for (const { requests } of [streamed, embedded]) {
      expect(userAgentProducts(only(requests))[0]).toBe(
        `spice-ai-provider/${packageVersion}`,
      );
    }
  });

  it("leaves the request's other headers and options alone", async () => {
    const seen: RequestInit[] = [];
    const fetch: typeof globalThis.fetch = async (_input, init) => {
      seen.push(init ?? {});
      return chatResponse();
    };
    const abort = new AbortController();

    await generateText({
      model: createSpice({ fetch, apiKey: "runtime-key" })("test-model"),
      prompt: "Hi",
      abortSignal: abort.signal,
    });

    expect(seen).toHaveLength(1);
    const init = seen[0]!;
    const headers = new Headers(init.headers);
    expect(init.method).toBe("POST");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("x-api-key")).toBe("runtime-key");
  });
});

describe("chat models", () => {
  it.each([
    [
      "spice(modelId)",
      (provider: ReturnType<typeof createSpice>) => provider("test-model"),
    ],
    [
      "chat(modelId)",
      (provider: ReturnType<typeof createSpice>) => provider.chat("test-model"),
    ],
    [
      "languageModel(modelId)",
      (provider: ReturnType<typeof createSpice>) =>
        provider.languageModel("test-model"),
    ],
  ])("%s calls /v1/chat/completions", async (_name, createModel) => {
    const { fetch, requests } = mockFetch(chatResponse);
    const model = createModel(createSpice({ fetch }));

    expect(model.provider).toBe("spiceai.chat");
    expect(model.modelId).toBe("test-model");

    const { text, usage } = await generateText({ model, prompt: "Hi" });

    expect(text).toBe("Hello from Spice");
    expect(usage.inputTokens).toBe(4);
    expect(usage.outputTokens).toBe(3);
    const request = only(requests);
    expect(request.url).toBe(LOCAL_CHAT_URL);
    expect(request.body.messages).toEqual([{ role: "user", content: "Hi" }]);
    expect(request.body.stream).toBeUndefined();
  });

  it("takes provider options under the spiceai key", async () => {
    const { fetch, requests } = mockFetch(chatResponse);

    await generateText({
      model: createSpice({ fetch })("test-model"),
      prompt: "Hi",
      providerOptions: { spiceai: { user: "user-1" } },
    });

    // `user` is the OpenAI chat completions field for an end-user identifier.
    expect(only(requests).body.user).toBe("user-1");
  });

  it("asks the runtime for token usage when it streams", async () => {
    const { fetch, requests } = mockFetch(streamedChatResponse);

    const result = streamText({
      model: createSpice({ fetch })("test-model"),
      prompt: "Hi",
    });

    let text = "";
    for await (const delta of result.textStream) {
      text += delta;
    }
    const usage = await result.usage;

    expect(text).toBe("Hello from Spice");
    expect(usage.inputTokens).toBe(4);
    expect(usage.outputTokens).toBe(3);
    const request = only(requests);
    expect(request.url).toBe(LOCAL_CHAT_URL);
    expect(request.body.stream).toBe(true);
    expect(request.body.stream_options).toEqual({ include_usage: true });
  });

  it("cannot be created with new", () => {
    const provider = createSpice();
    const Constructable = provider as unknown as new (
      modelId: string,
    ) => unknown;

    expect(() => new Constructable("test-model")).toThrow(/new keyword/);
  });

  it("has no completion() model", () => {
    // The runtime serves no /v1/completions route; completion() was removed
    // in 1.0.0.
    expect("completion" in createSpice()).toBe(false);
    // @ts-expect-error completion() is not part of SpiceProvider.
    void createSpice().completion;
  });
});

describe("embedding models", () => {
  it.each([
    [
      "embeddingModel(modelId)",
      (provider: ReturnType<typeof createSpice>) =>
        provider.embeddingModel("test-embedding"),
    ],
    [
      "textEmbeddingModel(modelId)",
      (provider: ReturnType<typeof createSpice>) =>
        provider.textEmbeddingModel("test-embedding"),
    ],
  ])("%s calls /v1/embeddings", async (_name, createModel) => {
    const { fetch, requests } = mockFetch(embeddingResponse);
    const model = createModel(createSpice({ fetch }));

    expect(model.provider).toBe("spiceai.embedding");
    expect(model.modelId).toBe("test-embedding");

    const { embedding } = await embed({ model, value: "hello" });

    expect(embedding).toEqual([0.1, 0.2, 0.3]);
    const request = only(requests);
    expect(request.url).toBe(LOCAL_EMBEDDINGS_URL);
    expect(request.body.model).toBe("test-embedding");
    expect(request.body.input).toEqual(["hello"]);
  });
});

describe("provider specification", () => {
  it("implements version 4", () => {
    expect(spice.specificationVersion).toBe("v4");
  });

  it("has no image models", () => {
    expect(() => spice.imageModel("test-image")).toThrow(NoSuchModelError);
  });

  it("works in a provider registry", async () => {
    const { fetch, requests } = mockFetch(chatResponse);
    // Fails to typecheck unless SpiceProvider implements the whole provider
    // specification.
    const registry = createProviderRegistry({ spice: createSpice({ fetch }) });

    const { text } = await generateText({
      model: registry.languageModel("spice:test-model"),
      prompt: "Hi",
    });

    expect(text).toBe("Hello from Spice");
    expect(only(requests).url).toBe(LOCAL_CHAT_URL);
  });
});
