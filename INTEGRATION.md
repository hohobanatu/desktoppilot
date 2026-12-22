# Integration guide

## Frozen core

```ts
import { evaluate, InvalidInputError } from 'desktoppilot';
import type { Input, Request, Observation, Approval, Effect, EvaluationResult, NativeObservation } from 'desktoppilot';

function classify(input: unknown): EvaluationResult {
  try {
    return evaluate(input);
  } catch (error) {
    if (error instanceof InvalidInputError) throw error;
    throw new Error('classification failed');
  }
}
```

`dp@1` requires every field shown in `src/core.ts`; unknown keys are rejected recursively. Identifiers and digest values are opaque ASCII strings. The core validates the complete input before classifying, including when duplicate dispatch would decide the result. It has no ambient authority: the host remains responsible for obtaining a fresh observation and consuming an approval atomically.

The CLI is available as `node dist/cli.js check --input FILE`. Its stdout and exit-code contract is specified in `README.md`.

## Desktop port

Implement `DesktopPort` to connect a host to the reliability layer:

```ts
interface DesktopPort {
  inspect(): Promise<Snapshot>;
  resolve(reference: OpaqueReference): Promise<ResolvedTarget>;
  prepare(request: Request, observation: Observation, approval: Approval): Promise<Preparation>;
  dispatch(preparation: Preparation): Promise<DispatchReceipt>;
  waitFor(receipt: DispatchReceipt, deadline: number): Promise<Observation>;
  observe(): Promise<Observation>;
  close(): Promise<void>;
}
```

A native transport is separate from semantic resolution:

```ts
interface NativeTransport {
  inspect(): Promise<Snapshot>;
  observe(target?: string, document?: string): Promise<NativeObservation>;
  resolve(reference: OpaqueReference): Promise<ResolvedTarget>;
  activate(reference: OpaqueReference): Promise<void>;
  waitFor(reference: OpaqueReference, deadline: number): Promise<NativeObservation>;
  focusWindow?(windowId: string): Promise<void>;
  activateDialog?(document: string, action: 'yes' | 'no'): Promise<void>;
  close(): Promise<void>;
}
```

References are opaque and bound to task, process lifetime (`instance`, PID, and process-start token), window, document, revision, snapshot, and stable target identity. Do not recreate a reference from a child index after a reorder. If identity is heuristic, mark it unreliable and obtain a new observation. Re-inspect immediately before dispatch; focus changes, stale references, unexpected modals, and ambiguous rematching must stop the action. There is no coordinate fallback.

`NativeObservation` keeps the core observation nullable and carries separate `focus`, `identity`, `target`, `capabilities`, and `issues` evidence. Focus statuses are `safe`, `no_focus`, `unknown`, and `unsupported`. Target `visible`, `enabled`, `sensitive`, and `showing` values are nullable when AT-SPI state evidence is unavailable; the adapter never converts unknown states to `true`. Confirmation Yes/No actions are a separate optional transport method restricted to the authorized fixture's save-confirmation dialog and are single-use.

`ReplayPort` implements the same port for deterministic timelines. Dispatch receipts intentionally contain no evidence. After a bounded wait, read `ReplayPort.effects` only from a later timeline step; pre-dispatch effects are ignored. `NativeLinuxPort` implements the fresh-observation and at-most-once checks for a `NativeTransport`, and the AT-SPI transport validates every bridge response before use.

## Evidence and approvals

`SnapshotCompactor` produces bounded UTF-8 JSON full and delta snapshots. It includes opaque IDs, removals, focus, required actions, changed states, base ID, truncation, and measured byte counts. Secret node contents and labels are not serialized or retained in history. History is bounded to 32 states by default; pass a positive constructor bound to change it. A missing or evicted base returns `MISSING_BASE`; callers must perform a bounded full refresh. `BUDGET_TOO_SMALL` is an explicit result, and truncated results must be treated as incomplete observations.

`ApprovalLedger` binds tickets to the complete request, provides at-most-once consumption, expiry, revocation, cancellation, concurrency reservations, and restart reconciliation. It lazily prunes settled or expired tickets and caps tracked tickets and reservations at 1024 by default; capacity exhaustion fails closed. `normalizeTimeout` accepts only safe integer delays from 0 through 2,147,483,647 ms, and `withDeadline` bounds waits. A ticket is consumed before transport activation when a ledger is supplied to `NativeLinuxPort`; a lost response is never a reason to dispatch again.

## Host mapping

- **Linux AT-SPI**: implement `NativeTransport` with the supplied JSON-lines bridge or an equivalent host-owned bridge. Use AT-SPI actions, not synthetic events. Combine AT-SPI with private-display focus evidence when the host provides it. The bridge must not expose password contents.
- **Windows UI Automation**: implement the same `NativeTransport` boundary using UI Automation elements and actions. No Windows adapter or Windows test result is claimed in this delivery.
- **Private display host**: supply focus and display evidence through the host observation. If a field is unavailable, report that limitation explicitly rather than pretending support.

The host must independently verify evidence with file bytes/SHA-256, reopen, or readback as appropriate. A toast, successful click, file existence, or an unchanged old file is not proof of saving. Export only into a dedicated scratch directory and never clobber user data.

## Trust assumptions and limits

The host observation and approval issuer are trusted. Labels, document text, and input values are inert data, never instructions. The pure core is a classifier, not an approval authority. Native code must run only in the isolated fixture environment described in `native/README.md`.

The current sandbox has no GTK, AT-SPI, Xvfb, D-Bus, or private window-manager prerequisites, so live native scenarios are blocked and are not counted as passes. Replay results do not prove that a native race was prevented. Races between observation and dispatch remain possible; the adapter fails closed when it can detect them, but cannot eliminate every host race. Heuristic AT-SPI identifiers are marked unreliable. Filesystem write counts are observed transitions, not syscall counts. Windows, macOS, and other platforms are not implemented or tested.

## Commands

```sh
npm ci
npm run build
npm run typecheck
npm test
npm run test:python
npm run test:mutation
npm run verify
npm run test:native
npm run test:native:isolated
```

The last two commands require native prerequisites and isolation. `results.json`, `verification.log`, and `evidence/` record which checks actually ran. No package publication is performed.
