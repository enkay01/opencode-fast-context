import { isProviderId, providerById, providerIdList } from "./providers/registry.js";
import { normalizeAutoInvoke } from "./guidance.js";
export function readPublicConfig(options) {
    const config = { autoInvoke: normalizeAutoInvoke(options?.autoInvoke) };
    const requested = options?.decisionProvider;
    if (isProviderId(requested)) {
        config.decisionProvider = requested;
    }
    else if (requested !== undefined) {
        config.providerError = `Invalid decisionProvider: use ${providerIdList()}.`;
    }
    return config;
}
export function resolveProvider(env = process.env, overrides = {}, kind = "jev") {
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
export async function resolveProviderAsync(env = process.env, overrides = {}, resolveStoredKey, kind = "jev") {
    const fromEnv = resolveProvider(env, overrides, kind);
    if (fromEnv.provider)
        return fromEnv;
    const storedKey = resolveStoredKey ? await resolveStoredKey() : undefined;
    if (!storedKey)
        return fromEnv;
    return {
        provider: providerById(kind).createProvider(storedKey, overrides),
        error: null,
        source: "store",
    };
}
