import { isProviderId, providerById, providerIdList, type ProviderId, type ProviderOverrides } from "./providers/registry.ts";
import type { DecisionProvider } from "./providers/types.ts";
import { normalizeAutoInvoke, type AutoInvoke } from "./guidance.ts";

/** Public V1 configuration. Anything else is ignored. */
export interface FastContextConfig {
  /**
   * "suggest" adds one session-context instruction telling the model when to call
   * `fast_context_search`; "off" adds nothing. Neither mode calls a provider.
   */
  autoInvoke?: AutoInvoke;
  decisionProvider?: ProviderId;
  /** Set by public option parsing so invalid selections fail before outbound work. */
  providerError?: string;
}

export type ProviderKind = ProviderId;

export interface ProviderResolution {
  provider: DecisionProvider | null;
  /** Set when Jev cannot be configured. Never contains credential material. */
  error: string | null;
  /** Which credential source supplied the key, when one did. */
  source?: "env" | "store";
}

export type { ProviderOverrides };

export function readPublicConfig(options: Record<string, unknown> | undefined): FastContextConfig {
  const config: FastContextConfig = { autoInvoke: normalizeAutoInvoke(options?.autoInvoke) };
  const requested = options?.decisionProvider;
  if (isProviderId(requested)) {
    config.decisionProvider = requested;
  } else if (requested !== undefined) {
    config.providerError = `Invalid decisionProvider: use ${providerIdList()}.`;
  }
  return config;
}

export function resolveProvider(
  env: NodeJS.ProcessEnv = process.env,
  overrides: ProviderOverrides = {},
  kind: ProviderKind = "jev",
): ProviderResolution {
  const descriptor = providerById(kind);
  const apiKey = env[descriptor.envVarName];
  if (!apiKey) {
    return { provider: null, error: descriptor.missingCredentialError };
  }

  return {
    provider: descriptor.createProvider(apiKey, overrides),
    error: null,
    source: "env",
  };
}

/**
 * Resolves the provider asynchronously with the full credential precedence:
 * `process.env.TYPESAFE_API_KEY` first, then the OpenCode integration
 * credential store, then nothing. The environment key always wins; a stored
 * key is only consulted when no environment key exists, so an explicit env
 * override can never be shadowed or deleted by store state.
 */
export async function resolveProviderAsync(
  env: NodeJS.ProcessEnv = process.env,
  overrides: ProviderOverrides = {},
  resolveStoredKey?: () => Promise<string | undefined>,
  kind: ProviderKind = "jev",
): Promise<ProviderResolution> {
  const fromEnv = resolveProvider(env, overrides, kind);
  if (fromEnv.provider) return fromEnv;

  const storedKey = resolveStoredKey ? await resolveStoredKey() : undefined;
  if (!storedKey) return fromEnv;

  return {
    provider: providerById(kind).createProvider(storedKey, overrides),
    error: null,
    source: "store",
  };
}
