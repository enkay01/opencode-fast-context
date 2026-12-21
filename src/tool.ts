import {
  resolveProviderAsync,
  type FastContextConfig,
  type ProviderKind,
  type ProviderOverrides,
  type ProviderResolution,
} from "./config.ts";
import { searchRepository } from "./engine/search.ts";
import { normalizeAutoInvoke } from "./guidance.ts";
import { describeProviderFailure, ProviderError, type DecisionProvider, type ProviderFailure, type ScoreResult } from "./providers/types.ts";
import type { SearchResult } from "./types.ts";

export type AuthRequestReason = "missing" | "expired";
export type AuthRequestOutcome = "saved" | "cancelled" | "unavailable";

/**
 * Credential access for one search run. Implemented by the plugin entry point
 * on top of OpenCode's integration credential store and the TUI auth prompt.
 */
export interface CredentialBroker {
  /** Resolves the persisted (non-environment) API key, if any. */
  resolveStored(): Promise<string | undefined>;
  /**
   * Asks an interactive client for a key. Resolves "saved" after a verified
   * key was persisted, "cancelled" when the user dismissed the prompt, and
   * "unavailable" when no interactive client can prompt for this session.
   */
  requestAuth?(reason: AuthRequestReason, signal?: AbortSignal, sessionID?: string): Promise<AuthRequestOutcome>;
  /**
   * Records the active stored credential as rejected after a 401/403 so an
   * attached client removes it. The server cannot delete credentials itself.
   */
  discardStored?(): Promise<void>;
}

export interface FallbackProvider {
  id: ProviderKind;
  credentials: CredentialBroker;
}

export interface RunOptions {
  root: string;
  query: string;
  maxFiles?: number;
  config?: FastContextConfig;
  /** Internal test seam. Never populated from plugin options. */
  overrides?: ProviderOverrides;
  signal?: AbortSignal;
  /** Session that invoked the tool; decides whether a prompt is interactive. */
  sessionID?: string;
  /** Credential store and interactive prompt bridge; absent means env-only. */
  credentials?: CredentialBroker;
  fallbackProviders?: FallbackProvider[];
  onProviderOutcome?: (provider: DecisionProvider["id"], source: "env" | "store", failure?: ProviderFailure) => void;
}

const AUTH_FAILURE_STATUSES = new Set([401, 403]);

function isAuthFailure(error: unknown): boolean {
  return error instanceof ProviderError && error.status !== null && AUTH_FAILURE_STATUSES.has(error.status);
}

function observeRequests(
  provider: DecisionProvider,
  onAuthFailure: (status: number) => void,
  onOutcome: (failure?: ProviderFailure) => void,
): DecisionProvider {
  const wrap = <A extends unknown[], R>(fn: (...args: A) => Promise<R>, report?: (result: R) => void) =>
    async (...args: A): Promise<R> => {
      try {
        const result = await fn(...args);
        if (report) report(result);
        else onOutcome();
        return result;
      } catch (error) {
        if (isAuthFailure(error)) onAuthFailure((error as ProviderError).status ?? 0);
        onOutcome(describeProviderFailure(error));
        throw error;
      }
    };
  return {
    ...provider,
    score: wrap(provider.score.bind(provider), (result: ScoreResult) => onOutcome(result.failure)),
    ...(provider.choose ? { choose: wrap(provider.choose.bind(provider)) } : {}),
  };
}

function fallbackResult(query: string, reason: string): SearchResult {
  return {
    version: 1,
    query,
    status: "fallback_required",
    results: [],
    truncated: false,
    candidateCount: 0,
    searched: { candidates: 0, files: 0, truncated: false },
    provider: { id: "none", model: null, usage: null },
    timings: { discovery: 0, ranking: 0, total: 0 },
    reason,
  };
}

function authFailureReason(source: "env" | "store" | undefined, status: number, selected: "jev" | "gemini"): string {
  if (selected === "gemini") {
    return source === "env"
      ? `GEMINI_API_KEY was rejected by Google (HTTP ${status}). Update the environment key; the stored credential was left untouched.`
      : `The stored Gemini credential was rejected by Google (HTTP ${status}). Run /fast-context auth to replace it.`;
  }
  if (source === "env") {
    return (
      `TYPESAFE_API_KEY was rejected by TypeSafe (HTTP ${status}). ` +
      "Update the environment key; the stored OpenCode credential was left untouched."
    );
  }
  return (
    `The stored Fast Context credential was rejected by TypeSafe (HTTP ${status}). ` +
    "Run /fast-context auth in OpenCode to replace it."
  );
}

export async function runFastContext(options: RunOptions): Promise<SearchResult> {
  const config = options.config ?? { autoInvoke: "suggest" };
  if (config.providerError) return fallbackResult(options.query, config.providerError);
  const selected = config.decisionProvider ?? "jev";
  const overrides = options.overrides ?? {};
  const fallbacks = options.fallbackProviders ?? [];
  const credentialsFor = (provider: ProviderKind): CredentialBroker | undefined =>
    provider === selected ? options.credentials : fallbacks.find((candidate) => candidate.id === provider)?.credentials;
  const providerOrder: ProviderKind[] = [
    selected,
    ...fallbacks.map((candidate) => candidate.id).filter((id) => id !== selected),
  ];

  const resolveProvider = (provider: ProviderKind) => {
    const credentials = credentialsFor(provider);
    return resolveProviderAsync(
      process.env,
      overrides,
      credentials ? async () => credentials.resolveStored() : undefined,
      provider,
    );
  };

  const resolveFirst = async (): Promise<{ provider: ProviderKind; resolution: ProviderResolution } | undefined> => {
    for (const provider of providerOrder) {
      const resolution = await resolveProvider(provider);
      if (resolution.provider) return { provider, resolution };
    }
    return undefined;
  };

  let configured = await resolveFirst();

  if (!configured && options.credentials?.requestAuth) {
    const outcome = await options.credentials.requestAuth("missing", options.signal, options.sessionID);
    if (outcome === "saved") configured = await resolveFirst();
  }

  if (!configured) {
    const missing = await resolveProvider(selected);
    return fallbackResult(options.query, missing.error ?? `${selected} is not configured`);
  }

  const runSearch = async (provider: DecisionProvider, source: "env" | "store" | undefined, onAuthFailure: (status: number) => void) => {
    let checked = false;
    let failure: ProviderFailure | undefined;
    const result = await searchRepository({
      root: options.root,
      query: options.query,
      ...(options.maxFiles ? { maxFiles: options.maxFiles } : {}),
      provider: observeRequests(provider, onAuthFailure, (error) => {
        checked = true;
        failure ??= error;
      }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (checked && source && result.status !== "cancelled") options.onProviderOutcome?.(provider.id, source, failure);
    return result;
  };

  let authStatus: number | null = null;
  const capture = (status: number) => {
    if (authStatus === null) authStatus = status;
  };

  const configuredProvider = configured.resolution.provider;
  if (!configuredProvider) {
    return fallbackResult(options.query, configured.resolution.error ?? `${selected} is not configured`);
  }
  let result = await runSearch(configuredProvider, configured.resolution.source, capture);

  if (result.status === "fallback_required" && authStatus !== null) {
    const rejectedProvider = configured.provider;
    const rejectedSource = configured.resolution.source;
    if (rejectedSource === "store") {
      try {
        await credentialsFor(rejectedProvider)?.discardStored?.();
      } catch {
        // Cleanup is best effort; the fallback reason still tells the user.
      }
      for (const candidate of providerOrder) {
        if (candidate === rejectedProvider) continue;
        const candidateResolution = await resolveProvider(candidate);
        if (!candidateResolution.provider) continue;
        authStatus = null;
        const retry = await runSearch(candidateResolution.provider, candidateResolution.source, capture);
        if (authStatus === null) return retry;
        if (candidateResolution.source === "store") {
          try {
            await credentialsFor(candidate)?.discardStored?.();
          } catch {}
        }
      }
      const rejectedCredentials = credentialsFor(rejectedProvider);
      if (rejectedCredentials?.requestAuth) {
        const outcome = await rejectedCredentials.requestAuth("expired", options.signal, options.sessionID);
        if (outcome === "saved") {
          const retry = await resolveProvider(rejectedProvider);
          if (retry.provider) {
            authStatus = null;
            result = await runSearch(retry.provider, retry.source, capture);
            if (result.status !== "fallback_required" || authStatus === null) return result;
          }
        }
      }
    }
    if (authStatus !== null) {
      return { ...result, reason: authFailureReason(rejectedSource, authStatus, rejectedProvider) };
    }
  }

  return result;
}

export function readAutoInvoke(config: FastContextConfig | undefined): "suggest" | "off" {
  return normalizeAutoInvoke(config?.autoInvoke);
}

export const TOOL_DESCRIPTION =
  "Retrieve relevant repository files and line ranges into context for the current task. " +
  "Use a focused query with domain names, symbols, or behavior; results contain ranked paths and bounded excerpts. " +
  "Read the selected ranges when more context is needed. For current project status or a missing artifact, " +
  "also inspect the relevant directories and version-control state. On no_match or fallback_required, " +
  "continue with ordinary search.";

export const TOOL_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["query"],
  properties: {
    query: {
      type: "string",
      minLength: 2,
      description:
        "The task, concepts, or identifiers whose relevant repository files should be retrieved. " +
        "Natural-language behavior queries are supported; naming the target file is not required.",
    },
    maxFiles: {
      type: "integer",
      minimum: 1,
      maximum: 20,
      description:
        "Maximum number of files to return. This is a ceiling; fewer files may be returned. " +
        "Defaults to the configured limit.",
    },
  },
} as const;

export function formatForModel(result: SearchResult): string {
  const provider =
    result.provider.id === "none"
      ? result.status === "fallback_required"
        ? "not configured"
        : "none"
      : `${result.provider.id}:${result.provider.model}`;
  const header = [
    `status: ${result.status}`,
    `provider: ${provider}`,
    `files: ${result.results.length}/${result.candidateCount} candidates`,
    `searched: ${result.searched.candidates} candidate windows across ${result.searched.files} files` +
      (result.searched.truncated ? " (discovery truncated by deadline)" : ""),
    `time: ${result.timings.total}ms (discovery ${result.timings.discovery}ms, ranking ${result.timings.ranking}ms)`,
  ];

  if (result.reason) header.push(`reason: ${result.reason}`);
  if (result.truncated) header.push("truncated: true");

  if (result.results.length === 0) {
    return `${header.join("\n")}\n\nNo relevant evidence in the searched scope. This is not proof that no matching file exists; continue with ordinary search and check directories or version-control state when status matters.`;
  }

  const body = result.results.map((evidence, index) => {
    const ranges = evidence.ranges.map((range) => `${range.start}-${range.end}`).join(", ");
    const scores = evidence.scores.decision === null
      ? `lexical ${evidence.scores.lexical}`
      : `decision ${evidence.scores.decision}, lexical ${evidence.scores.lexical}`;
    return `${index + 1}. ${evidence.path}:${ranges}  (${scores})\n${indent(excerptLines(evidence.excerpt, 6))}`;
  });

  const footer =
    result.status === "fallback_required"
      ? "\nFast Context could not produce ranked evidence. Continue with the ordinary search tools."
      : "";

  return `${header.join("\n")}\n\n${body.join("\n\n")}${footer}`;
}

function excerptLines(excerpt: string, maxLines: number): string {
  const lines = excerpt.split("\n");
  if (lines.length <= maxLines) return lines.join("\n");
  return `${lines.slice(0, maxLines).join("\n")}\n…`;
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `   ${line}`)
    .join("\n");
}
