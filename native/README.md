# Native laboratory

Native execution is optional and fail-closed. The fixture and bridge are source artifacts; they are not evidence of a live run unless `native/check.mjs` actually completes them.

## Prerequisites

The optional Linux bridge uses system Python 3, GTK 3, AT-SPI, Xvfb, D-Bus, and a private window manager for focus-dependent cases. Check without installing anything:

```sh
python3 --version
python3 -c "import gi; gi.require_version('Gtk', '3.0'); from gi.repository import Gtk"
python3 -c "import pyatspi"
command -v Xvfb
command -v xvfb-run
command -v dbus-daemon
command -v dbus-run-session
```

If any check fails, native cases are `BLOCKED` with `NATIVE_PREREQUISITES_MISSING`. Do not install host packages or use sudo for this project.

## Isolated run

From the source root, after `npm ci && npm run build`:

```sh
npm run test:native:isolated
```

The fixed launcher creates a temporary private HOME and scratch directory, starts a private Xvfb display with TCP listening disabled, starts a private D-Bus session, and runs the strict native check with an allowlisted environment. It starts an already installed window manager only on that private display. If no private WM is available, it emits `PRIVATE_WM_UNAVAILABLE`; it never falls back to the real desktop. It does not accept a command from input.

The strict command can also be run directly in an already established isolated environment:

```sh
npm run test:native
```

It exits nonzero for missing prerequisites, missing isolation, missing private WM, zero scenarios, duplicate scenarios, blocked or skipped scenarios, or a failed scenario. A caught adapter exception is a failure, not a skip. Regular offline verification remains `npm test`.

## Capabilities and identity

The Python bridge detects the focused-object API, process ID API, state sets, state constants, and event listeners independently. It does not require `pyatspi.Registry.getFocusedObject`. Focus is `safe` only with positive focused/active/showing evidence for the selected fixture window; `no_focus`, `unknown`, and `unsupported` remain distinct. Unknown target states are nullable and fail closed.

The fixture writes a private metadata file containing its actual PID, Linux process-start token, random process-lifetime instance, and synthetic document/window identities. The bridge verifies that token against `/proc` and traverses only the matching fixture application. References bind task, instance, window, document, revision, snapshot, target, PID, and process lifetime. Dispatch is restricted to stable fixture targets; there is no coordinate or real-desktop fallback.

## Matrix and evidence

`native/matrix.mjs` defines 29 unique native cases, including the original 18 replay scenarios plus reorder, hidden and duplicate controls, two similar documents, focus theft, approval expiry, overwrite refusal, real AT-SPI positive consent and dialog cancellation, restart reconciliation, and uncertain outcome. `native/check.mjs` gives each case a fresh fixture process and scratch directory, uses bounded readiness rather than a fixed startup sleep, and records redacted stage-specific errors. Strict report validation rejects empty, duplicate, blocked, skipped, and failed coverage.

The fixture writes only beneath its dedicated scratch directory. Saves use a same-directory temporary file, flush and `fsync`, then `os.replace`; exports retain exclusive no-clobber creation. A separate observer reads regular files and computes SHA-256, size, mtime, and observed write transitions. `writeCount` is a transition count, not a claimed syscall count. Fixture status labels and successful accessibility actions are not treated as disk proof. Native reports include expected result, observed result, action count, write count, disk delta, elapsed time, and evidence type. Missing native coverage is reported separately from pure and replay counts. Offline Python tests cover capabilities and atomic writes; live native coverage is labeled `BLOCKED` when the isolated prerequisites are unavailable.
