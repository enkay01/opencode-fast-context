import { createGeminiProvider } from "./gemini.ts";
import { createJevProvider } from "./systemone.ts";
import type { DecisionProvider } from "./types.ts";

export type KeyVerification = "valid" | "invalid" | "unverified";

export interface ProviderVerifyOptions {
  fetchImpl?: typeof fetch;
  endpoint?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ProviderOverrides {
  fetchImpl?: typeof fetch;
  endpoint?: string;
  geminiMinDecision?: number;
}

export interface ProviderDescriptor {
  id: string;
  label: string;
  serviceName: string;
  keyServiceName: string;
  integrationID: string;
  integrationName: string;
  keyLabel: string;
  envVarName: string;
  disclosure: string;
  requestMissingDescription: string;
  requestExpiredDescription: string;
  storeDescription: string;
  missingCredentialError: string;
  verificationErrorMessage: (result: Exclude<KeyVerification, "valid">) => string;
  verifyKey: (apiKey: string, options?: ProviderVerifyOptions) => Promise<KeyVerification>;
  createProvider: (apiKey: string, overrides: ProviderOverrides) => DecisionProvider;
}

const DEFAULT_VERIFY_TIMEOUT_MS = 12_000;

export async function verifyJevKey(
  apiKey: string,
  options: ProviderVerifyOptions = {},
): Promise<KeyVerification> {
  const baseUrl = (options.endpoint ?? "https://api.typesafe.ai").replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const signals = [AbortSignal.timeout(options.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS)];
  if (options.signal) signals.push(options.signal);

  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/v1/models`, {
      method: "GET",
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.any(signals),
    });
  } catch {
    return "unverified";
  }

  if (response.ok) return "valid";
  if (response.status === 401 || response.status === 403) return "invalid";
  return "unverified";
}

export async function verifyGeminiKey(
  apiKey: string,
  options: ProviderVerifyOptions = {},
): Promise<KeyVerification> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = options.endpoint ?? "https://generativelanguage.googleapis.com/v1beta/decisions";
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        model: "gemini-decision-1",
        input: "The package arrived damaged.",
        questions: { damaged: { type: "noul", instructions: "Is the package damaged?" } },
      }),
      signal: AbortSignal.any([
        AbortSignal.timeout(options.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS),
        ...(options.signal ? [options.signal] : []),
      ]),
    });
  } catch {
    return "unverified";
  }
  if (response.ok) {
    try {
      const payload = await response.json() as { answers?: { damaged?: { type?: string; noul?: number } } };
      const answer = payload.answers?.damaged;
      return answer?.type === "noul" && typeof answer.noul === "number" && Number.isFinite(answer.noul)
        ? "valid" : "unverified";
    } catch {
      return "unverified";
    }
  }
  if (response.status === 401 || response.status === 403) return "invalid";
  return "unverified";
}

export function verificationErrorMessage(result: Exclude<KeyVerification, "valid">): string {
  if (result === "invalid") {
    return "TypeSafe rejected this key (HTTP 401/403). Check the key and try again.";
  }
  return "Could not reach TypeSafe to verify the key. Check your connection and try again.";
}

const GEMINI_REQUEST_DESCRIPTION =
  "Google receives bounded query and source excerpts. Free-tier data may be reviewed and used to improve products; see aistudio.google.com/docs/terms. The key is verified and stored in OpenCode.";

export const PROVIDERS = [
  {
    id: "jev",
    label: "Jev",
    serviceName: "TypeSafe",
    keyServiceName: "TypeSafe",
    integrationID: "fast-context",
    integrationName: "Fast Context (TypeSafe Jev)",
    keyLabel: "TypeSafe API key",
    envVarName: "TYPESAFE_API_KEY",
    disclosure: "TypeSafe API key",
    requestMissingDescription:
      "Fast Context needs a TypeSafe API key for Jev ranking. Enter it once; it is verified live and saved in OpenCode's credential store, not in this project.",
    requestExpiredDescription:
      "The stored key was rejected by TypeSafe. Enter a replacement key; it is verified live and saved in OpenCode's credential store.",
    storeDescription:
      "Enter your TypeSafe API key. It is verified live, then saved in OpenCode's credential store. The key is never written to this project or your shell profile.",
    missingCredentialError:
      "TYPESAFE_API_KEY is not set and no Fast Context credential is stored in OpenCode. Set TYPESAFE_API_KEY in the environment, or run /fast-context auth in an interactive OpenCode session to store a key. Fast Context does not fall back to local ranking.",
    verificationErrorMessage,
    verifyKey: verifyJevKey,
    createProvider: (apiKey, overrides) =>
      createJevProvider({
        apiKey,
        ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
        ...(overrides.endpoint ? { baseUrl: overrides.endpoint } : {}),
      }),
  },
  {
    id: "gemini",
    label: "Gemini Decisions",
    serviceName: "Google",
    keyServiceName: "Gemini",
    integrationID: "fast-context-gemini",
    integrationName: "Fast Context (Gemini Decisions)",
    keyLabel: "Gemini API key",
    envVarName: "GEMINI_API_KEY",
    disclosure: "Google Gemini API key; Google receives bounded source excerpts",
    requestMissingDescription: GEMINI_REQUEST_DESCRIPTION,
    requestExpiredDescription: GEMINI_REQUEST_DESCRIPTION,
    storeDescription:
      "Enter your Gemini API key. Google receives bounded source excerpts. Free-tier data may be reviewed and used to improve products; see aistudio.google.com/docs/terms. The key is stored in OpenCode.",
    missingCredentialError:
      "GEMINI_API_KEY is not set and no Gemini credential is stored in OpenCode. Set GEMINI_API_KEY or run /fast-context auth in an interactive OpenCode session.",
    verificationErrorMessage: (result) =>
      result === "invalid"
        ? "Google rejected this Gemini API key (HTTP 401/403)."
        : "Could not verify this Gemini API key with Google. Try again.",
    verifyKey: verifyGeminiKey,
    createProvider: (apiKey, overrides) =>
      createGeminiProvider({
        apiKey,
        ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
        ...(overrides.endpoint ? { endpoint: overrides.endpoint } : {}),
        ...(overrides.geminiMinDecision === undefined ? {} : { minDecision: overrides.geminiMinDecision }),
      }),
  },
] as const satisfies readonly ProviderDescriptor[];

export type ProviderId = (typeof PROVIDERS)[number]["id"];

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === "string" && PROVIDERS.some((provider) => provider.id === value);
}

export function providerById(id: ProviderId): ProviderDescriptor {
  const provider = PROVIDERS.find((candidate) => candidate.id === id);
  if (!provider) throw new Error(`Unknown provider: ${id}`);
  return provider;
}

export function providerIdList(): string {
  return PROVIDERS.map((provider) => `"${provider.id}"`).join(" or ");
}
