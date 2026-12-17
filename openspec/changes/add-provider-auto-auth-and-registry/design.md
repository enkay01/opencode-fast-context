# Design

## Context

See proposal.md - Why. Constraints that shape the approach:

- The `decision-provider-selection` capability is introduced by the in-flight `add-gemini-decisions-provider` change (17/19 tasks done) and does not exist in `openspec/specs/` yet. That change must archive before this one; the spec delta's MODIFIED requirements target it.
- Plugin lifecycle: `setup()` runs once per OpenCode server load, not per chat session. The plugin API offers `event.subscribe` (including `session.created`) and session hooks, but no per-session "session created" plugin hook in the hook surface.
- Credential precedence today: environment key wins; stored credential is consulted only when no env key exists (`src/config.ts`).
- Verification cost is asymmetric: Jev verifies with a cheap `GET /v1/models`; Gemini verification is a full decision request with a 12s timeout (`src/credentials.ts`).
- Provider knowledge is hardcoded in six files (`config.ts`, `credentials.ts`, `index.ts`, `auth-command.ts`, `tui.tsx`, `providers/types.ts`), and the id union has already drifted once (legacy `clef`).
- Strict no-comments lint gate: new comments in TypeScript are rejected relative to the merge base.
- The TUI already observes `session.viewed`/`session.created` through `context.data.on` for status display.

## Goals / Non-Goals

**Goals:**

- One ordered registry module (`src/providers/registry.ts`) whose descriptor set is the single source of truth for provider knowledge on the server and in the TUI.
- Startup auto-selection that is off the critical path and deterministic by registry order.
- Fallback fall-through across registered providers on credential rejection.

**Non-Goals:**

- Per-session re-probing or credential re-verification on a schedule.
- Re-steering the active provider when a new credential arrives later (accepted behavior: auto-selection persists as an ordinary pick; the picker is the only switch).
- New providers beyond Jev and Gemini in this change (registry exists to make them cheap, not to add one).
- Changing verification endpoints, timeouts, or wire formats.

## Decisions

### 1. Trigger: background probe at plugin setup, with inline resolution for early searches

`setup()` starts one background probe when no explicit selection exists. It never blocks startup or a search. A search arriving before the probe finishes runs the same selection routine inline rather than waiting.

Alternatives considered: per-session `session.created` probing (repeats Gemini's expensive verification for every chat in a long-lived server; needs dedup) and lazy-on-first-search only (puts probe latency on the first search, the worst moment).

Rationale from the user's observation: agents do not reach for a tool that is not verified, and probes time out quickly. A background probe at server load verifies before the first agent call without holding up startup.

### 2. Explicit selection always wins; auto-selection only fills an empty slot

Precedence: `stored pick ?? config decisionProvider ?? autoSelect() ?? null`.

Rationale: the picker records a data-disclosure choice (Jev sends excerpts to TypeSafe, Gemini to Google). Silently re-picking on every startup would override that choice. The priority order keeps two jobs: picking when nothing is selected, and fallback order when the selected credential dies.

### 3. Auto-selected winner persists to storage as an ordinary selection

After the probe, the winner is written through the same storage path as a picker selection. Consequence, accepted: a later-added credential for another provider does not re-steer; a revoked persisted winner is caught by the fallback path, not a fresh probe.

Alternative: re-probe every server load without persisting. Rejected because it re-runs Gemini's full verification on every restart and makes status flicker between loads.

### 4. Registry descriptor shape

```ts
type ProviderDescriptor = {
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
  verificationErrorMessage(result: Exclude<KeyVerification, "valid">): string;
  verifyKey(apiKey: string, options?: ProviderVerifyOptions): Promise<KeyVerification>;
  createProvider(apiKey: string, overrides: ProviderOverrides): DecisionProvider;
};
```

`PROVIDERS` is an array; array order is priority. The union type of provider ids is derived from the descriptor list (`(typeof PROVIDERS)[number]["id"]`), not written by hand.

The descriptor carries more than the minimum behavioral fields because decision 7 requires the TUI and command surface to stop writing provider-specific strings. The picker disclosure alone does not cover the onboarding dialogs, the masked key prompt, verification failure messages, or the missing-credential configuration error, all of which are currently hardcoded per provider. Grouping that copy with the descriptor keeps "one new descriptor plus a factory" true for user-facing text as well. `serviceName` ("TypeSafe", "Google") feeds dialog titles and busy text; `keyServiceName` ("TypeSafe", "Gemini") feeds the "Enter your X API key" prompts; `label` and `disclosure` feed the picker; the three `*Description` fields feed the request, expired, and store-key dialogs.

The shared types `KeyVerification`, `ProviderVerifyOptions`, and `ProviderOverrides` live in the registry module so it stays free of import cycles; `credentials.ts` and `config.ts` re-export them under their historical names.

### 5. Probes run in parallel; priority decides the winner

All credentialed providers are verified concurrently (no key means no request). The winner is the first `"valid"` result in registry order, not the first to arrive. This keeps Jev preferred over Gemini even when Gemini's request returns first.

### 6. Fallback fall-through, with environment keys exempt

On 401/403 for a stored key of the selected provider: discard that key, run auto-selection over the remaining registered providers, retry the search, and report the provider actually used. Only when every remaining provider fails does the flow reach the interactive prompt or `fallback_required`.

Environment keys are never discarded (the plugin does not own the environment) and never substituted with stored keys; an env-key rejection is reported as-is without fall-through. This preserves the existing env-wins precedence and keeps the no-silent-substitution rule from the Gemini spec.

### 7. TUI integrates fully with the registry

Picker rows, onboarding flows, and disclosure copy render from descriptors. The TUI keeps its own layout code; what it stops writing is provider-specific strings and branching. `/fast-context` command parsing derives its accepted provider tokens from registry ids.

### 8. Legacy `clef` id

`"clef"` remains only where benchmark experiments need it (ranking tests, experiment arms). It is removed from the public `ProviderKind` and `DecisionProvider.id` unions, which now derive from the registry. The System One provider module keeps its internal clef model handling untouched.

## Risks / Trade-offs

- [Persisted winner masks a better later credential] → Accepted in the spec ("Later credential does not re-steer"); the picker switches, and status shows which provider is active.
- [Startup probe storm on server restart loops] → Probe runs once per server load, only when selection is empty; a failed probe leaves selection empty and sends no further requests until the next load or a picker action.
- [Parallel probes spend two verifications when Jev is fine] → Accepted cost for deterministic priority; Jev's probe is a cheap GET, and only credentialed providers are probed.
- [Registry refactor touches six files at once] → Behavior-preserving derivation first (same two providers, same strings), then auto-selection and fallback as separate commits so the diff stays reviewable.
- [Gemini change archives later than expected] → This change stays blocked at archive; nothing here prevents implementation in parallel, only the archive order matters.
- [No-comments lint gate rejects explanatory comments in the new module] → Descriptor fields are self-describing; any genuinely needed explanation goes into this design doc, not code.

## Migration Plan

1. Land the registry derivation with behavior unchanged (existing tests must pass untouched except wiring imports).
2. Add auto-selection and fallback on top.
3. Update TUI to read from the registry.
4. Archive order: `add-gemini-decisions-provider` first, then this change. Rollback is reverting the commits; no stored-data migration is needed, and the persisted selection format is unchanged.

## Open Questions

- Whether `verifyKey` for a future provider should be allowed to return `"unverified"` as a selectable outcome or must be treated as failure. Default for now: only `"valid"` selects; `"unverified"` never selects and never invalidates.
