# DesktopPilot final audit and enhancement plan

## Scope and conclusion

This audit covers the deterministic `dp@1` core, CLI, replay port, approval ledger, snapshot compactor, native Linux adapter/fixture, tests, packaging, and documentation. The existing architecture is sound: a pure classifier, a separate host port, explicit evidence, and fail-closed native isolation. The final changes consolidate those paths rather than adding another automation engine.

The project has no runtime npm dependencies, no telemetry or runtime network path, strict TypeScript, deterministic tests, real source mutations, and reproducible source/dist archives. Native live coverage remains blocked in the current environment because GTK, AT-SPI, Xvfb, and D-Bus are unavailable. Windows support remains unimplemented and unverified.

## Findings and dispositions

| Severity | Finding | Disposition |
| --- | --- | --- |
| High | A replay dispatch receipt could contain effects from the pre-dispatch timeline step, weakening causal evidence. | Fixed: receipts carry no evidence; only later timeline steps exposed through `ReplayPort.effects` are evidence. |
| High | Native bridge responses were TypeScript-cast without runtime validation, allowing malformed observations or substituted references to cross the trust boundary. | Fixed: strict observation, snapshot, and reference parsers reject malformed data and discard labels. |
| Medium | Snapshot compaction retained every full state indefinitely. | Fixed: history is bounded to 32 states by default; evicted bases return `MISSING_BASE`. Secret labels are not retained. |
| Medium | Core validation returned aliases of caller-owned objects and could reread stateful getters. | Fixed: fields are read once into validated locals and plain objects are returned. `dp@1` decisions are unchanged. |
| Medium | There was no hosted regression gate. | Added GitHub Actions using the existing `npm run verify` pipeline. |
| Low | Enhancement priorities and residual technical debt were not consolidated in one document. | Added this audit and updated integration documentation. |
| Coverage limit | Native scenarios cannot run without the optional system prerequisites and isolation. | Kept explicit `BLOCKED` reporting; no fake live result or skip-to-pass conversion. |

## Prioritized enhancement candidates

Impact, effort, and risk are qualitative engineering judgments. “Integrated” means the capability was added to an existing compartment; “consolidate” means the capability already exists and should not be duplicated.

| Rank | Enhancement | Impact | Effort | Risk | Decision |
| --- | --- | --- | --- | --- | --- |
| 1 | Make replay evidence causal and independent of dispatch responses | High | Low | Low | **Integrated** in `ReplayPort`; regression coverage proves pre-dispatch effects are ignored. |
| 2 | Validate native transport responses and preserve reference identity | High | Medium | Medium | **Integrated** in `src/native/validation.ts`; malformed data fails closed. |
| 3 | Bound snapshot history and secret-label retention | High | Medium | Low | **Integrated** with a configurable history bound and explicit eviction behavior. |
| 4 | Harden core validation against mutable/stateful inputs | High | Medium | Low | **Integrated** without changing the frozen `dp@1` output contract. |
| 5 | Add offline, mutation, native-gate, and package CI | High | Low | Low | **Integrated** in `.github/workflows/ci.yml`. |
| 6 | Prefer stable automation IDs and target-bound references | High | Medium | Medium | **Consolidate:** opaque references and target filtering already exist; retain them and follow the Microsoft guidance below. |
| 7 | Use accessibility events with bounded fallback waits | Medium | Medium | Medium | **Consolidate:** the native bridge already has event-driven waiting with bounded polling; response validation now protects it. |
| 8 | Require independent SHA-256, reopen, or readback evidence | High | Medium | High | **Consolidate:** the independent native observer already exists; no second proof channel was added. |
| 9 | Add a Windows UI Automation transport | High | High | High | **Deferred:** the port boundary is documented, but no Windows adapter or real Windows tests are claimed. |
| 10 | Add coordinate/visual fallback or an always-on screen daemon | High | High | Very high | **Rejected:** it duplicates the reliability layer and violates the no-blind-fallback and isolation requirements. |

## Web research sources

- [Microsoft: Using UI Automation for Automated Testing](https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/using-ui-automation-for-automated-testing) — reference `2R7gRFxc`. Supports stable automation identity, caution with localized names, and explicit handling of dynamic focus/targets.
- [Freedesktop: PyAT-SPI event example](https://www.freedesktop.org/wiki/Accessibility/PyAtSpi2Example/) — reference `lLg1gnUh`. Supports registered accessibility event listeners for focus and state changes.
- [X.Org: Xserver manual](https://x.org/releases/X11R6.7.0/doc/Xserver.1.html) — reference `PYvYWjUc`. Documents `-nolisten tcp`, used by the private Xvfb launcher.
- [OWASP: MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html) — reference `uKmxL4Ln`. Least privilege, execution-time authorization, human approval, sandboxing, and resource limits are adapted as principles; DesktopPilot does not depend on MCP.

## Residual technical debt and limits

- The native GTK/AT-SPI bridge is source-reviewed and syntax-checked but not live-tested in this sandbox. Heuristic identifiers remain unreliable by design.
- Observation-to-dispatch races cannot be eliminated completely; the adapter stops when it can detect a stale or ambiguous state.
- Snapshot history is count-bounded, not a byte quota for every retained tree. Compact output itself remains byte-budgeted.
- No Windows, macOS, browser, Electron, IDE-plugin, telemetry, or runtime-network capability is claimed.

## Verification

Run the complete pipeline with:

```sh
npm ci
npm run verify
```

`results.json`, `verification.log`, and `evidence/` contain the actual counts and native status. The strict native command remains nonzero when prerequisites or isolation are absent; it is not converted into a skipped pass.
