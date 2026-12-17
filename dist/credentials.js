import { PROVIDERS, providerById } from "./providers/registry.js";
export { verifyGeminiKey as verifyGeminiApiKey, verifyJevKey as verifyApiKey, verificationErrorMessage } from "./providers/registry.js";
/** Integration ID under which Fast Context stores the TypeSafe / Jev key. */
export const FAST_CONTEXT_INTEGRATION_ID = "fast-context";
export const GEMINI_INTEGRATION_ID = "fast-context-gemini";
export const FAST_CONTEXT_INTEGRATION_NAME = "Fast Context (TypeSafe Jev)";
/**
 * Registers the Fast Context integration and its key method so OpenCode's
 * credential store accepts and resolves TypeSafe keys for this plugin.
 */
export async function registerFastContextIntegration(integration, provider = "jev") {
    const descriptor = providerById(provider);
    return integration.transform((editor) => {
        editor.update(descriptor.integrationID, (item) => {
            item.name = descriptor.integrationName;
        });
        editor.method.update({
            integrationID: descriptor.integrationID,
            method: { type: "key", label: descriptor.keyLabel },
        });
    });
}
/** Returns the active stored key, or undefined when none resolves to a key credential. */
export async function resolveStoredApiKey(integration, integrationID = FAST_CONTEXT_INTEGRATION_ID) {
    const connection = await integration.connection.active(integrationID);
    if (!connection)
        return undefined;
    const credential = await integration.connection.resolve(connection);
    if (credential?.type !== "key" || typeof credential.key !== "string" || credential.key.length === 0) {
        return undefined;
    }
    return credential.key;
}
/** Whether any credential connection is active for the Fast Context integration. */
export async function hasStoredCredential(integration, integrationID = FAST_CONTEXT_INTEGRATION_ID) {
    return (await integration.connection.active(integrationID)) !== undefined;
}
/** Persists a validated key through OpenCode's integration credential store. */
export async function storeApiKey(integration, apiKey, integrationID = FAST_CONTEXT_INTEGRATION_ID) {
    await integration.connect.key({
        integrationID,
        key: apiKey,
        label: PROVIDERS.find((provider) => provider.integrationID === integrationID)?.integrationName ?? FAST_CONTEXT_INTEGRATION_NAME,
    });
}
/** Fast Context records within a `credential.list()` result; other integrations are ignored. */
export function fastContextCredentialEntries(entries, integrationID = FAST_CONTEXT_INTEGRATION_ID) {
    return entries.filter((entry) => entry.integrationID === integrationID);
}
/**
 * Records a replacement should remove: every Fast Context credential except
 * the one that stays active (the active entry, or the first when none is
 * marked active). connect.key appends records, so duplicates must be pruned
 * explicitly through `credential.remove`.
 */
export function replacementRemoval(entries, integrationID = FAST_CONTEXT_INTEGRATION_ID) {
    const ours = fastContextCredentialEntries(entries, integrationID);
    const keep = ours.find((entry) => entry.active) ?? ours[0];
    return ours.filter((entry) => entry !== keep);
}
async function removeEntries(api, entries) {
    const removed = [];
    for (const entry of entries) {
        await api.remove({ credentialID: entry.id });
        removed.push(entry.id);
    }
    return removed;
}
/**
 * Removes stale Fast Context records after a verified save while keeping the
 * newly active credential. Returns the removed credential IDs.
 */
export async function removeStaleFastContextCredentials(api, integrationID = FAST_CONTEXT_INTEGRATION_ID) {
    return removeEntries(api, replacementRemoval(await api.list(), integrationID));
}
/**
 * Removes every Fast Context record. Used on expiry and revoke so a rejected
 * key cannot be resolved again. Returns the removed credential IDs.
 */
export async function removeAllFastContextCredentials(api, integrationID = FAST_CONTEXT_INTEGRATION_ID) {
    return removeEntries(api, fastContextCredentialEntries(await api.list(), integrationID));
}
/**
 * Removes the named Fast Context records, ignoring IDs that belong to another
 * integration or no longer exist. Returns the removed credential IDs.
 */
export async function removeFastContextCredentials(api, credentialIDs) {
    const wanted = new Set(credentialIDs);
    const entries = (await api.list()).filter((entry) => PROVIDERS.some((provider) => provider.integrationID === entry.integrationID) && wanted.has(entry.id));
    return removeEntries(api, entries);
}
