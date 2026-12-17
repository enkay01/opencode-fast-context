# Proposal

## Why

Fast Context requires a manual provider selection before any search runs: until a user picks a provider, `fast_context_search` returns a setup error, and agents do not reach for a tool that fails. Users who already have a stored Jev or Gemini key still have to run `/fast-context provider` to make it active. Adding a provider also requires edits in six places that each hardcode the `jev`/`gemini` pair, which is why the provider id union already drifted once (legacy `clef`).

## What Changes

- Add startup auto-selection: at plugin startup, probe stored credentials for registered providers in priority order (Jev, then Gemini) in the background, and persist the first verified winner as the active selection. Providers without a credential are not probed. Searches never wait on the probe; a search that arrives early resolves inline with the same priority rules.
- Make explicit selection authoritative: a stored or configured selection wins over auto-selection. An auto-selected provider persists as an ordinary selection, so a later-added credential for another provider does not re-steer. Switching stays in the picker.
- Add priority fallback: when the selected provider's stored credential is rejected (401/403), discard it, fall through to the next credentialed provider in registry priority, and retry the search. Interactive replacement prompts or `fallback_required` only happen when every provider fails.
- Introduce a provider registry: ordered descriptors carrying id, label, credential integration id, environment variable name, key verification probe, provider factory, and source-disclosure copy. Config parsing, credential registration, status reporting, and command parsing derive from it.
- Integrate the TUI fully with the registry: picker rows, onboarding flow, and disclosure copy render from descriptors, so a new provider is onboardable without TUI edits.
- Quarantine or drop the legacy `clef` provider id from public unions; benchmark experiments keep whatever they need.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `decision-provider-selection`: adds startup auto-selection, registry-driven onboarding, and priority fallback requirements; modifies explicit-selection precedence and the credential-rejection lifecycle. The capability is introduced by the in-flight `add-gemini-decisions-provider` change (17/19 tasks done, not yet archived into `openspec/specs/`). This change assumes that change archives first.

## Impact

- Provider resolution and config parsing (`src/config.ts`), credential helpers (`src/credentials.ts`), plugin wiring, RPC status, and the tool fallback loop (`src/index.ts`, `src/tool.ts`), command parsing (`src/auth-command.ts`), a new registry module under `src/providers/`, and TUI picker/onboarding (`src/tui.tsx`).
- Tests: auto-selection ordering and persistence, fallback fall-through, registry-derived status and picker, plus updates to existing auth-flow, Gemini, and plugin tests for registry-driven wiring.
- No new external dependencies and no wire-format changes. Existing Jev and Gemini credentials remain valid.
