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
export declare function verifyJevKey(apiKey: string, options?: ProviderVerifyOptions): Promise<KeyVerification>;
export declare function verifyGeminiKey(apiKey: string, options?: ProviderVerifyOptions): Promise<KeyVerification>;
export declare function verificationErrorMessage(result: Exclude<KeyVerification, "valid">): string;
export declare const PROVIDERS: readonly [{
    readonly id: "jev";
    readonly label: "Jev";
    readonly serviceName: "TypeSafe";
    readonly keyServiceName: "TypeSafe";
    readonly integrationID: "fast-context";
    readonly integrationName: "Fast Context (TypeSafe Jev)";
    readonly keyLabel: "TypeSafe API key";
    readonly envVarName: "TYPESAFE_API_KEY";
    readonly disclosure: "TypeSafe API key";
    readonly requestMissingDescription: "Fast Context needs a TypeSafe API key for Jev ranking. Enter it once; it is verified live and saved in OpenCode's credential store, not in this project.";
    readonly requestExpiredDescription: "The stored key was rejected by TypeSafe. Enter a replacement key; it is verified live and saved in OpenCode's credential store.";
    readonly storeDescription: "Enter your TypeSafe API key. It is verified live, then saved in OpenCode's credential store. The key is never written to this project or your shell profile.";
    readonly missingCredentialError: "TYPESAFE_API_KEY is not set and no Fast Context credential is stored in OpenCode. Set TYPESAFE_API_KEY in the environment, or run /fast-context auth in an interactive OpenCode session to store a key. Fast Context does not fall back to local ranking.";
    readonly verificationErrorMessage: typeof verificationErrorMessage;
    readonly verifyKey: typeof verifyJevKey;
    readonly createProvider: (apiKey: string, overrides: ProviderOverrides) => DecisionProvider;
}, {
    readonly id: "gemini";
    readonly label: "Gemini Decisions";
    readonly serviceName: "Google";
    readonly keyServiceName: "Gemini";
    readonly integrationID: "fast-context-gemini";
    readonly integrationName: "Fast Context (Gemini Decisions)";
    readonly keyLabel: "Gemini API key";
    readonly envVarName: "GEMINI_API_KEY";
    readonly disclosure: "Google Gemini API key; Google receives bounded source excerpts";
    readonly requestMissingDescription: "Google receives bounded query and source excerpts. Free-tier data may be reviewed and used to improve products; see aistudio.google.com/docs/terms. The key is verified and stored in OpenCode.";
    readonly requestExpiredDescription: "Google receives bounded query and source excerpts. Free-tier data may be reviewed and used to improve products; see aistudio.google.com/docs/terms. The key is verified and stored in OpenCode.";
    readonly storeDescription: "Enter your Gemini API key. Google receives bounded source excerpts. Free-tier data may be reviewed and used to improve products; see aistudio.google.com/docs/terms. The key is stored in OpenCode.";
    readonly missingCredentialError: "GEMINI_API_KEY is not set and no Gemini credential is stored in OpenCode. Set GEMINI_API_KEY or run /fast-context auth in an interactive OpenCode session.";
    readonly verificationErrorMessage: (result: "invalid" | "unverified") => "Google rejected this Gemini API key (HTTP 401/403)." | "Could not verify this Gemini API key with Google. Try again.";
    readonly verifyKey: typeof verifyGeminiKey;
    readonly createProvider: (apiKey: string, overrides: ProviderOverrides) => DecisionProvider;
}];
export type ProviderId = (typeof PROVIDERS)[number]["id"];
export declare function isProviderId(value: unknown): value is ProviderId;
export declare function providerById(id: ProviderId): ProviderDescriptor;
export declare function providerIdList(): string;
