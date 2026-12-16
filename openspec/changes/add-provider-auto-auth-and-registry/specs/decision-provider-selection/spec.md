# Spec Delta

## ADDED Requirements

### Requirement: Startup auto-selection from stored credentials

When no explicit selection exists, the plugin SHALL probe stored credentials for registered providers in priority order at startup and persist the first provider whose credential verifies as the active selection. The probe SHALL run in the background, SHALL NOT block plugin startup or searches, and SHALL skip providers without an environment or stored credential. A search arriving before the probe finishes SHALL resolve a provider inline using the same priority rules. If no credentialed provider verifies, selection SHALL remain empty and searches SHALL follow the selection-prompt path.

#### Scenario: Two saved keys

- **WHEN** the plugin starts with a stored Jev credential and a stored Gemini credential, no stored selection, and both keys verify
- **THEN** Jev is persisted as the active selection without user action and the next search uses Jev

#### Scenario: First credential is dead

- **WHEN** the plugin starts with a stored Jev credential that fails verification and a stored Gemini credential that verifies
- **THEN** Gemini is persisted as the active selection and the failed Jev credential is not selected

#### Scenario: No credentials stored

- **WHEN** the plugin starts with no environment key and no stored credential for any registered provider
- **THEN** no verification request is sent, selection remains empty, and an unselected search asks for selection without sending source

#### Scenario: Search races the probe

- **WHEN** a search starts while the background probe is still running
- **THEN** the search resolves a provider inline by priority and does not wait for the probe to finish

#### Scenario: Auto-selected provider survives restart

- **WHEN** the plugin persists an auto-selected provider and later restarts
- **THEN** status and searches observe that provider as the active selection

### Requirement: Registry-driven provider onboarding

The plugin SHALL define each supported provider as a descriptor in an ordered registry carrying its id, display label, credential integration id, environment variable name, key verification probe, provider factory, and source-disclosure copy. Configuration parsing, credential registration, status reporting, command parsing, and TUI provider selection SHALL derive from the registry. Adding a provider SHALL require only a new descriptor and factory.

#### Scenario: Add a third provider

- **WHEN** a developer adds one registry descriptor with a verification probe and provider factory
- **THEN** the provider appears in the TUI picker with its disclosure copy, can be selected and onboarded, and configuration accepts its id

#### Scenario: Registry-derived status

- **WHEN** status is reported
- **THEN** each registered provider appears with its credential presence and connection state without per-provider handler code

#### Scenario: Command targets registered provider

- **WHEN** a user targets a registered provider id in a `/fast-context` command
- **THEN** the command parses and routes to that provider's credential flow

### Requirement: Priority fallback across providers

When the selected provider's stored credential is rejected with HTTP 401 or 403, the plugin SHALL discard that credential and attempt auto-selection over the remaining registered providers in priority order before prompting. If another provider's credential verifies, the search SHALL retry with that provider and report it. Only when no remaining provider verifies SHALL the plugin offer an interactive replacement or return `fallback_required`.

#### Scenario: Dead Jev key falls through to Gemini

- **WHEN** a search using the selected Jev stored credential returns 401 and a verified Gemini credential exists
- **THEN** the Jev record is discarded, the search retries with Gemini, and the result reports Gemini

#### Scenario: All stored credentials dead

- **WHEN** the selected provider and every remaining credentialed provider fail verification
- **THEN** the search returns `fallback_required` with setup guidance and an interactive session can submit a replacement

#### Scenario: Environment key is not substituted

- **WHEN** the selected provider's environment key is rejected
- **THEN** the plugin reports that failure and does not fall through to another provider or substitute a stored key

## MODIFIED Requirements

### Requirement: Explicit provider selection

The plugin SHALL provide one TUI entrypoint to select a registered provider, persist that selection in OpenCode storage, and allow switching without a restart. An optional `decisionProvider` value provides the initial selection; an unsupported value SHALL fail without sending source to any registered service. An explicit stored or configured selection SHALL take precedence over startup auto-selection, which SHALL only choose when no selection exists. An auto-selected provider SHALL persist as an ordinary selection: storing a credential for a provider that is not selected SHALL NOT re-steer the active provider.
The stored selection SHALL be the authoritative choice for status and each new search, including after a reload or when another server instance handled the selection. A search SHALL snapshot that choice for its full run. Failure to read or persist it SHALL be reported as setup failure without claiming success or transmitting source to an unintended provider.

#### Scenario: Existing configuration

- **WHEN** a user has no `decisionProvider` option and no credential any provider can verify
- **THEN** `/fast-context provider` opens a provider picker and unselected searches ask for selection without outbound work

#### Scenario: Switch in the TUI

- **WHEN** the user selects Gemini, then Jev, then Gemini again
- **THEN** each subsequent search uses the chosen provider, both credentials remain separate, and the last choice survives a plugin reload

#### Scenario: Targeted Gemini onboarding

- **WHEN** an unselected user runs `/fast-context auth gemini`, enters a valid key, and completes setup
- **THEN** the key is stored under Gemini, Gemini becomes the persisted active provider, status reports Gemini, and the next search uses Gemini

#### Scenario: Cancelled or incomplete switch

- **WHEN** a user with an active provider starts switching to another provider but cancels key entry, validation fails, or selection persistence fails
- **THEN** the previous provider remains active, the UI does not claim the switch succeeded, and any already stored target key remains isolated for a retry

#### Scenario: Multiple instances and restart

- **WHEN** one TUI/server instance selects Gemini and another instance or a restarted plugin runs status and search
- **THEN** both observe the persisted Gemini choice rather than a stale setup-time selection; a routing or storage mismatch is surfaced as an error

#### Scenario: Select Gemini

- **WHEN** `decisionProvider` is `gemini`
- **THEN** searches use Gemini Decision 1 and report `gemini` and the model identifier in the search result

#### Scenario: Unsupported selection

- **WHEN** `decisionProvider` is not a registered provider id
- **THEN** the search returns an actionable configuration failure without transmitting a query or excerpt

#### Scenario: Later credential does not re-steer

- **WHEN** Gemini is the active selection and a valid Jev key is stored later
- **THEN** searches keep using Gemini until the user switches in the picker

### Requirement: Provider-specific credential lifecycle

The plugin SHALL validate submitted Gemini credentials against Google's API before storing them, identify the selected provider in status and authentication UI, and limit credential replacement, revocation, and rejection cleanup to that provider's stored entries.
Credential presence SHALL NOT be reported as a verified connection unless a source-free probe or provider request has succeeded. Provider availability errors SHALL be distinct from credential rejection. Rejection of a stored credential SHALL be followed by priority fallback across the remaining registered providers before an interactive replacement is offered.

#### Scenario: Invalid submitted Gemini key

- **WHEN** Google rejects a submitted key during validation
- **THEN** the key is not stored and the masked prompt allows correction

#### Scenario: Stored Gemini key rejected

- **WHEN** the selected Gemini provider returns HTTP 401 or 403 for its stored key
- **THEN** the stale Gemini record is discarded, cleanup stays within Gemini records, and the plugin falls through to the next credentialed provider before offering an interactive replacement

#### Scenario: Environment Gemini key rejected

- **WHEN** Google rejects `GEMINI_API_KEY` with HTTP 401 or 403
- **THEN** the plugin reports that environment-key failure and does not erase or silently substitute any stored key

#### Scenario: Revoke Gemini key

- **WHEN** the user revokes the selected Gemini credential
- **THEN** stored Gemini records are removed and stored TypeSafe records are retained

### Requirement: Visible Fast Context connection state

The TUI SHALL show the active Fast Context provider and its current setup or connection state in the session sidebar, backed by server status. It SHALL distinguish no selection, selected without key, key present but unverified, a time-stamped verified connection, provider error, and RPC/status unavailable. The detailed status dialog SHALL agree with the sidebar and the provider used by the next search. Neither view SHALL expose key material, source excerpts, or raw provider error bodies.

#### Scenario: Key stored without active selection

- **WHEN** a stored key exists but startup auto-selection could not verify any provider's credential
- **THEN** the sidebar says to choose a provider rather than showing a verified connection, and searches follow the selection-prompt path

#### Scenario: Auto-selected provider shown connected

- **WHEN** startup auto-selection persists a provider whose credential verified
- **THEN** the sidebar shows that provider with a verified connection and the next search uses it

#### Scenario: Connected provider and subsequent failure

- **WHEN** a source-free Gemini verification or Gemini search succeeds and a later request returns 401, 429, or times out
- **THEN** the sidebar first shows the verified Gemini observation, then shows the corresponding failure; a quota or timeout error does not label the key invalid or switch to another provider

#### Scenario: Status bridge unavailable

- **WHEN** the TUI cannot reach the server status RPC
- **THEN** the sidebar shows status unavailable rather than a cached connected claim
