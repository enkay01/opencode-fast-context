# Tasks

## 0. Prerequisites

- [x] 0.1 Archive `add-gemini-decisions-provider` so `decision-provider-selection` exists in `openspec/specs/`; verify with `openspec validate add-provider-auto-auth-and-registry` reporting no archive refusal for MODIFIED requirements

## 1. Registry module (behavior-preserving derivation)

- [x] 1.1 Create `src/providers/registry.ts` with the `ProviderDescriptor` type, the ordered `PROVIDERS` array (Jev then Gemini), and a derived provider-id union; verify `npx tsc --noEmit` passes and the id union matches the current `ProviderKind` minus `clef`
- [x] 1.2 Derive `ProviderKind` and config option parsing in `src/config.ts` from registry ids; verify existing config tests pass unchanged and an unsupported id still fails without sending source
- [x] 1.3 Derive integration registration, display names, and store resolution in `src/credentials.ts` from descriptors (each descriptor owns its `verifyKey`); verify existing credential tests pass unchanged
- [x] 1.4 Derive auth brokers, RPC status shape, and select/submit branches in `src/index.ts` from the registry map; verify existing auth-flow and plugin tests pass with no behavior change
- [x] 1.5 Derive accepted provider tokens in `src/auth-command.ts` from registry ids; verify command-parser tests pass and a registry id token routes to the right credential flow
- [x] 1.6 Remove `clef` from the public `DecisionProvider.id` union in `src/providers/types.ts` while keeping benchmark internals working; verify ranking and experiment tests still pass

## 2. TUI registry integration

- [x] 2.1 Render picker rows, onboarding flow, and disclosure copy in `src/tui.tsx` from registry metadata (id, label, disclosure); verify the picker shows Jev and Gemini with unchanged labels and disclosure text
- [x] 2.2 Add a TUI test or snapshot-style assertion covering a registry-derived picker row; verify `npm test` passes

## 3. Startup auto-selection

- [x] 3.1 Implement the selection routine (stored pick, then config option, then inline auto-selection by registry priority) and call it in the search path; verify a stored-selection search never probes and an unselected search resolves inline
- [x] 3.2 Implement the background startup probe: credentialed providers only, parallel verification, first `"valid"` in registry order wins, winner persisted through the existing selection storage path; verify a test with two stored keys picks Jev, a dead-first-credential test picks Gemini, and a no-credential test sends zero requests
- [x] 3.3 Wire the probe into plugin setup off the critical path and confirm a search racing the probe resolves inline without waiting; verify the race test passes and startup completes without awaiting verification
- [x] 3.4 Add the "later credential does not re-steer" behavior test; verify storing a second provider's key after auto-selection leaves the persisted winner unchanged

## 4. Priority fallback

- [x] 4.1 Extend the tool fallback loop: on 401/403 for a selected stored key, discard it, auto-select over remaining providers, retry, and report the provider used; verify the dead-Jev-falls-to-Gemini test passes
- [x] 4.2 Keep environment-key rejection exempt: no fall-through, no stored-key substitution; verify existing environment-key tests pass and the new env-rejection scenario holds
- [x] 4.3 Verify the all-credentials-dead path reaches the interactive prompt in an interactive session and `fallback_required` otherwise; verify both tests pass

## 5. Integration checks

- [ ] 5.1 Run `npm run verify:release` (includes the no-comments lint gate) and `npm test`; verify all pass with no new comments in TypeScript
- [ ] 5.2 Manual smoke: two stored keys with no selection, start OpenCode, confirm status shows the auto-selected provider connected and the first search uses it without a picker step
