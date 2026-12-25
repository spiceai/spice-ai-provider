import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  loadApiKey,
  withoutTrailingSlash,
  type FetchFunction,
} from "@ai-sdk/provider-utils";
import {
  NoSuchModelError,
  type EmbeddingModelV4,
  type ImageModelV4,
  type LanguageModelV4,
  type ProviderV4,
} from "@ai-sdk/provider";
import { VERSION } from "./version.js";

const SPICE_LOCAL_BASE_URL = "http://localhost:8090/v1";
const SPICE_CLOUD_BASE_URL = "https://data.spiceai.io/v1";
const SPICE_USER_AGENT = `spice-ai-provider/${VERSION}`;

// Returns true only when the base URL's host is `spiceai.io` or a subdomain of
// it. Parsing the URL and matching on the hostname (rather than a substring
// `includes(".spiceai.io")`) prevents hosts like `evil.spiceai.io.attacker.com`
// or `attacker.com/?x=.spiceai.io` from being treated as Spice Cloud and being
// sent the API key.
function isSpiceCloudUrl(url: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return false;
  }
  return hostname === "spiceai.io" || hostname.endsWith(".spiceai.io");
}

// Takes `User-Agent`, under any capitalization, out of the caller's headers.
function splitUserAgent(headers: Record<string, string> | undefined): {
  userAgent: string | undefined;
  headers: Record<string, string>;
} {
  let userAgent: string | undefined;
  const rest: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() === "user-agent") {
      userAgent = value;
    } else {
      rest[name] = value;
    }
  }
  return { userAgent, headers: rest };
}

export interface SpiceProvider extends ProviderV4 {
  /** Alias for {@link SpiceProvider.chat}. */
  (modelId: string): LanguageModelV4;

  /** Alias for {@link SpiceProvider.chat}. */
  languageModel(modelId: string): LanguageModelV4;

  /**
   * A chat model served by the runtime's `/v1/chat/completions`. `modelId` is
   * the model's `name` in the spicepod.
   */
  chat(modelId: string): LanguageModelV4;

  /**
   * An embedding model served by the runtime's `/v1/embeddings`. `modelId` is
   * the embedding's `name` in the spicepod.
   */
  embeddingModel(modelId: string): EmbeddingModelV4;

  /** Alias for {@link SpiceProvider.embeddingModel}. */
  textEmbeddingModel(modelId: string): EmbeddingModelV4;

  /**
   * The Spice runtime serves no image models, so this always throws
   * `NoSuchModelError`. It exists because the AI SDK's provider specification
   * requires it, which lets a `SpiceProvider` go wherever the AI SDK takes a
   * provider, such as `createProviderRegistry`.
   */
  imageModel(modelId: string): ImageModelV4;
}

export interface SpiceProviderSettings {
  /** Runtime base URL. Defaults to `http://localhost:8090/v1`. */
  baseURL?: string;
  /**
   * API key, sent as the `X-API-KEY` header to the runtime at `baseURL`.
   * For Spice Cloud it defaults to the `SPICE_API_KEY` environment variable.
   */
  apiKey?: string;
  /**
   * Extra headers sent with every request. A header given here replaces the
   * one the provider would set under the same name, except `User-Agent`, which
   * goes in front of the provider's own `spice-ai-provider/<version>`.
   */
  headers?: Record<string, string>;
  /** A custom `fetch`, for example to add middleware or to test without a network. */
  fetch?: FetchFunction;
}

export function createSpice(
  options: SpiceProviderSettings = {},
): SpiceProvider {
  const baseURL =
    withoutTrailingSlash(options.baseURL ?? SPICE_LOCAL_BASE_URL) ??
    SPICE_LOCAL_BASE_URL;

  const isSpiceCloud = isSpiceCloudUrl(baseURL);

  // Spice expects the API key in the `X-API-KEY` header rather than the
  // OpenAI-style `Authorization: Bearer` header, so it is supplied via
  // `headers`, not the `apiKey` option of `createOpenAICompatible`.
  //
  // An explicit `apiKey` is sent to whatever runtime `baseURL` names: a
  // self-hosted runtime with API-key auth enabled rejects requests without it.
  // The `SPICE_API_KEY` environment variable is read only for Spice Cloud,
  // where a key is required, so an ambient key is never sent to another host.
  const apiKey =
    options.apiKey ??
    (isSpiceCloud
      ? loadApiKey({
          apiKey: undefined,
          environmentVariableName: "SPICE_API_KEY",
          description: "Spice AI",
        })
      : undefined);

  const { userAgent: callerUserAgent, headers: callerHeaders } = splitUserAgent(
    options.headers,
  );

  const headers: Record<string, string> = {
    ...(apiKey !== undefined ? { "X-API-KEY": apiKey } : {}),
    ...callerHeaders,
  };

  // Identify the provider to the runtime, which reads the first product in
  // `User-Agent` as the client's name and version. The header is set here, on
  // the outgoing request, because the AI SDK replaces a provider's
  // `User-Agent` header with its own whenever a model is called through
  // `generateText`, `streamText`, or `embed`. The result is the caller's
  // `User-Agent` from `headers` (if any), then this provider, then whatever
  // the AI SDK put on the request.
  const fetchWithUserAgent: FetchFunction = (input, init) => {
    const requestHeaders = new Headers(
      typeof Request !== "undefined" && input instanceof Request
        ? input.headers
        : undefined,
    );
    new Headers(init?.headers).forEach((value, name) => {
      requestHeaders.set(name, value);
    });
    requestHeaders.set(
      "user-agent",
      [callerUserAgent, SPICE_USER_AGENT, requestHeaders.get("user-agent")]
        .filter(Boolean)
        .join(" "),
    );

    // Read `globalThis.fetch` per request, as the AI SDK does, so a `fetch`
    // that is patched after the provider is created is still the one used.
    const fetch = options.fetch ?? globalThis.fetch;
    return fetch(input, {
      ...init,
      headers: Object.fromEntries(requestHeaders.entries()),
    });
  };

  // The runtime streams token usage only when the request asks for it with
  // `stream_options.include_usage`, so ask on every streamed chat request;
  // otherwise `streamText(...).usage` is always empty.
  const openaiCompatible = createOpenAICompatible({
    name: "spiceai",
    baseURL,
    headers,
    fetch: fetchWithUserAgent,
    includeUsage: true,
  });

  const createChatModel = (modelId: string): LanguageModelV4 =>
    openaiCompatible.chatModel(modelId);

  const createEmbeddingModel = (modelId: string): EmbeddingModelV4 =>
    openaiCompatible.embeddingModel(modelId);

  const createImageModel = (modelId: string): ImageModelV4 => {
    throw new NoSuchModelError({ modelId, modelType: "imageModel" });
  };

  function provider(modelId: string): LanguageModelV4 {
    if (new.target) {
      throw new Error(
        "The Spice model function cannot be called with the new keyword.",
      );
    }

    return createChatModel(modelId);
  }

  return Object.assign(provider, {
    specificationVersion: "v4" as const,
    languageModel: createChatModel,
    chat: createChatModel,
    embeddingModel: createEmbeddingModel,
    textEmbeddingModel: createEmbeddingModel,
    imageModel: createImageModel,
  }) satisfies SpiceProvider;
}

export function createSpiceCloud(
  options: SpiceProviderSettings = {},
): SpiceProvider {
  // Spread first so an explicit `baseURL: undefined` still means Spice Cloud
  // rather than overriding the default and falling back to localhost.
  return createSpice({
    ...options,
    baseURL: options.baseURL ?? SPICE_CLOUD_BASE_URL,
  });
}

export const spice = createSpice();
