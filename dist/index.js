import { Plugin } from "@opencode/plugin";
import { randomUUID } from "node:crypto";
import { createAuthBroker } from "./auth-broker.js";
import { FastContextAuthRpc } from "./auth-rpc.js";
import { readPublicConfig } from "./config.js";
import { hasStoredCredential, registerFastContextIntegration, resolveStoredApiKey, storeApiKey, } from "./credentials.js";
import { PROVIDERS, isProviderId, providerById } from "./providers/registry.js";
import { applyAutoInvokeGuidance } from "./guidance.js";
import { TOOL_DESCRIPTION, TOOL_INPUT_SCHEMA, formatForModel, runFastContext, } from "./tool.js";
const SELECTION_STORAGE_ERROR = "Provider selection storage is unavailable. Check /fast-context auth status and retry.";
const SELECTION_KEY = "selectedProvider";
/** OpenCode 2 plugin entry point. */
export default Plugin.define({
    id: "fast-context",
    async setup(ctx) {
        const config = readPublicConfig(ctx.options);
        const instanceID = randomUUID();
        const observations = {};
        const record = (provider, source, failure) => {
            const checkedAt = Date.now();
            const previous = observations[provider];
            const verifiedAt = failure ? (previous?.source === source ? previous.verifiedAt : undefined) : checkedAt;
            observations[provider] = { source, checkedAt, ...(verifiedAt === undefined ? {} : { verifiedAt }), ...(failure ? { failure } : {}) };
        };
        const storedSelection = async () => {
            if (config.providerError)
                throw new Error(config.providerError);
            try {
                const stored = await ctx.storage.get(SELECTION_KEY);
                if (stored === undefined || isProviderId(stored))
                    return stored;
            }
            catch {
                throw new Error(SELECTION_STORAGE_ERROR);
            }
            throw new Error("Stored provider selection is invalid. Check OpenCode plugin storage.");
        };
        const providerCredential = async (provider) => {
            const descriptor = providerById(provider);
            const envKey = process.env[descriptor.envVarName];
            if (envKey)
                return { key: envKey, source: "env" };
            const storedKey = await resolveStoredApiKey(integration, descriptor.integrationID);
            return storedKey ? { key: storedKey, source: "store" } : undefined;
        };
        let autoSelectRun;
        const autoSelect = () => {
            autoSelectRun ??= (async () => {
                const resolved = await Promise.all(PROVIDERS.map(async (descriptor) => {
                    const credential = await providerCredential(descriptor.id);
                    return credential ? { descriptor, ...credential } : undefined;
                }));
                const verified = await Promise.all(resolved.flatMap((entry) => entry ? [entry] : []).map(async (candidate) => ({
                    ...candidate,
                    result: await candidate.descriptor.verifyKey(candidate.key),
                })));
                for (const candidate of verified) {
                    if (candidate.result !== "valid")
                        continue;
                    try {
                        const persisted = await persistSelection(candidate.descriptor.id, true);
                        if (persisted)
                            return persisted;
                    }
                    catch {
                        return null;
                    }
                    record(candidate.descriptor.id, candidate.source);
                    return candidate.descriptor.id;
                }
                return null;
            })();
            return autoSelectRun;
        };
        const selection = async () => {
            const stored = await storedSelection();
            if (stored)
                return stored;
            if (config.decisionProvider)
                return config.decisionProvider;
            return autoSelect();
        };
        let selectionWrites = Promise.resolve();
        const persistSelection = (provider, onlyIfUnselected = false) => {
            const write = selectionWrites.then(async () => {
                const previous = await storedSelection();
                if (onlyIfUnselected && previous)
                    return previous;
                let wrote = false;
                try {
                    await ctx.storage.set(SELECTION_KEY, provider);
                    wrote = true;
                    if (await storedSelection() === provider)
                        return;
                }
                catch {
                    const current = await storedSelection().catch(() => wrote ? provider : undefined);
                    if (current === provider && previous !== provider) {
                        try {
                            if (previous === undefined)
                                await ctx.storage.remove(SELECTION_KEY);
                            else
                                await ctx.storage.set(SELECTION_KEY, previous);
                        }
                        catch {
                            throw new Error("Could not restore the previous provider. Check /fast-context auth status before searching.");
                        }
                    }
                }
                throw new Error("Provider selection did not persist. Check OpenCode plugin storage and retry.");
            });
            selectionWrites = write.catch(() => { });
            return write;
        };
        const root = ctx.location.project?.directory || ctx.location.directory;
        const integration = ctx.integration;
        const integrationID = (provider) => providerById(provider).integrationID;
        const makeBroker = (provider) => createAuthBroker({
            resolveStored: async () => {
                try {
                    return await resolveStoredApiKey(integration, integrationID(provider));
                }
                catch {
                    return undefined;
                }
            },
            activeCredentialID: async () => {
                try {
                    const connection = await integration.connection.active(integrationID(provider));
                    if (connection?.type !== "credential" || typeof connection.id !== "string")
                        return undefined;
                    return connection.id;
                }
                catch {
                    return undefined;
                }
            },
        });
        const auth = Object.fromEntries(PROVIDERS.map((provider) => [provider.id, makeBroker(provider.id)]));
        const registrations = await Promise.all(PROVIDERS.map((provider) => registerFastContextIntegration(integration, provider.id)));
        const rpcRegistration = await ctx.rpc.register(FastContextAuthRpc, {
            attach: async (input) => {
                const { sessions } = input;
                return { remove: PROVIDERS.flatMap((provider) => [...auth[provider.id].attach(sessions).remove]) };
            },
            detach: async () => {
                for (const provider of PROVIDERS)
                    auth[provider.id].detach();
                return {};
            },
            acknowledge: async (input) => {
                const { credentialIDs } = input;
                for (const provider of PROVIDERS)
                    auth[provider.id].acknowledge(credentialIDs);
                return { ok: true };
            },
            status: async () => {
                const provider = await selection();
                const presence = Object.fromEntries(await Promise.all(PROVIDERS.map(async (descriptor) => [
                    descriptor.id,
                    { env: Boolean(process.env[descriptor.envVarName]), stored: await hasStoredCredential(integration, descriptor.integrationID) },
                ])));
                const { env, stored } = provider ? presence[provider] : { env: false, stored: false };
                const source = env ? "env" : stored ? "store" : null;
                const recent = provider ? observations[provider] : undefined;
                const rejected = !source && (recent?.failure === "401" || recent?.failure === "403");
                const current = recent?.source === source || rejected ? recent : undefined;
                const connection = current?.failure ? "error" : !provider ? "unselected" : !source ? "missing" : current ? "connected" : "unverified";
                return {
                    provider, env, stored, source, ...presence, instanceID, connection,
                    ...(current ? { checkedAt: current.checkedAt } : {}),
                    ...(current?.verifiedAt === undefined ? {} : { verifiedAt: current.verifiedAt }),
                    ...(current?.failure ? { failure: current.failure } : {}),
                };
            },
            selectProvider: async (input) => {
                const { provider } = input;
                const key = process.env[providerById(provider).envVarName];
                let candidate;
                try {
                    await storedSelection();
                    candidate = key || await resolveStoredApiKey(integration, integrationID(provider));
                }
                catch {
                    return { provider, ok: false, error: "Could not read OpenCode provider or credential storage." };
                }
                if (!candidate)
                    return { provider, ok: false, error: `No ${provider} key is configured.` };
                const verified = await providerById(provider).verifyKey(candidate);
                if (verified !== "valid")
                    return { provider, ok: false, error: verified === "invalid" ? `${provider} rejected the key.` : `Could not verify ${provider} access.` };
                try {
                    await persistSelection(provider);
                }
                catch (error) {
                    return { provider, ok: false, error: error.message };
                }
                record(provider, key ? "env" : "store");
                await rpcRegistration.events.emit("state", {}).catch(() => { });
                return { provider, ok: true, instanceID };
            },
            submitKey: async (input) => {
                const { requestId, key, provider: requested } = input;
                const provider = requested ?? await selection();
                if (!provider)
                    return { ok: false, error: "Select a provider before storing a key." };
                const descriptor = providerById(provider);
                const verification = await descriptor.verifyKey(key);
                if (verification !== "valid") {
                    return { ok: false, error: descriptor.verificationErrorMessage(verification) };
                }
                try {
                    await storeApiKey(integration, key, integrationID(provider));
                }
                catch {
                    return { ok: false, error: "OpenCode could not store the credential. Try again." };
                }
                auth[provider].clearRejected();
                const envKey = process.env[descriptor.envVarName];
                if (!envKey)
                    record(provider, "store");
                await rpcRegistration.events.emit("state", {}).catch(() => { });
                if (requestId)
                    auth[provider].settle(requestId, "saved");
                return { ok: true };
            },
            credentialRevoked: async (input) => {
                const { provider } = input;
                if (observations[provider]?.source === "store")
                    delete observations[provider];
                await rpcRegistration.events.emit("state", {}).catch(() => { });
                return { ok: true };
            },
            cancel: async (input) => {
                const { requestId } = input;
                for (const provider of PROVIDERS)
                    auth[provider.id].settle(requestId, "cancelled");
                return { ok: true };
            },
        });
        for (const provider of PROVIDERS) {
            auth[provider.id].setEmit(async (event) => {
                await rpcRegistration.events.emit("request", { ...event, provider: provider.id });
            });
        }
        if (!config.providerError)
            void selection().catch(() => { });
        const toolRegistration = await ctx.tool.transform((editor) => {
            editor.add({
                name: "fast_context_search",
                description: TOOL_DESCRIPTION,
                input: TOOL_INPUT_SCHEMA,
                options: { codemode: false },
                execute: async (rawInput, toolContext) => {
                    const input = rawInput;
                    let choice;
                    let selectionError;
                    try {
                        choice = await selection();
                    }
                    catch (error) {
                        choice = null;
                        selectionError = error.message;
                    }
                    let providerChecked = false;
                    const result = choice ? await runFastContext({
                        root,
                        query: input.query,
                        config: { ...config, decisionProvider: choice },
                        credentials: auth[choice].broker,
                        fallbackProviders: PROVIDERS
                            .filter((provider) => provider.id !== choice)
                            .map((provider) => ({ id: provider.id, credentials: auth[provider.id].broker })),
                        onProviderOutcome: (provider, source, failure) => {
                            providerChecked = true;
                            record(provider, source, failure);
                        },
                        sessionID: toolContext.sessionID,
                        ...(input.maxFiles ? { maxFiles: input.maxFiles } : {}),
                        ...(toolContext.signal ? { signal: toolContext.signal } : {}),
                    }) : await runFastContext({ root, query: input.query,
                        config: { ...config, providerError: selectionError
                                ?? `Select ${PROVIDERS.map((provider) => provider.label).join(" or ")} with /fast-context provider before searching.` } });
                    if (choice && isProviderId(result.provider.id) && result.provider.id !== choice) {
                        await persistSelection(result.provider.id).catch(() => undefined);
                    }
                    if (providerChecked)
                        await rpcRegistration.events.emit("state", {}).catch(() => { });
                    return {
                        content: formatForModel(result),
                        metadata: { fast_context: result, fast_context_instance: instanceID },
                    };
                },
            });
        });
        const guidanceRegistration = config.autoInvoke === "off"
            ? null
            : await ctx.session.hook("context", (input) => {
                applyAutoInvokeGuidance(input.system, "suggest");
            });
        return async () => {
            for (const provider of PROVIDERS)
                auth[provider.id].dispose();
            await guidanceRegistration?.dispose();
            await toolRegistration.dispose();
            await rpcRegistration.dispose();
            for (const registration of registrations)
                await registration.dispose();
        };
    },
});
