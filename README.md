# DesktopPilot

DesktopPilot 1.0.1 is an independent deterministic decision and evidence library for desktop actions. It is designed so an uncertain observation causes a fresh observation or a new approval, not a blind click or an automatic retry.

## Profiles

- **Pure `dp@1` core**: zero runtime dependencies, no clock, randomness, shell, evaluation, or external I/O. `evaluate(input)` returns exactly a compact decision object or throws `InvalidInputError`.
- **Replay**: deterministic timelines for adversarial observations and evidence, with at-most-once dispatch.
- **Native Linux laboratory**: an optional GTK/AT-SPI adapter and a benign two-window fixture. Native execution is fail-closed unless a private HOME, Xvfb display, D-Bus session, and scratch directory are established.

No browser, web DOM, Electron, IDE plugin, telemetry, runtime network, or generic screen-control daemon is used.

## Build and test

Node.js 22 or newer is required.

```sh
npm ci
npm run build
npm run typecheck
npm test
npm run test:python
```

The build creates `dist/index.js`, `dist/index.d.ts`, and `dist/cli.js`. The regular test command is offline. It includes explicit black-box cases, 300 seeded generated cases, malformed inputs, CLI and library consumers, replay, snapshots, approvals, and fake-transport adapter checks.

Run the real source mutation suite and the complete reproducible verification/package pipeline with:

```sh
npm run test:mutation
npm run verify
```

## CLI

```sh
node dist/cli.js check --input scenario.json
```

The command writes exactly one compact JSON object and one newline to stdout. Valid scenarios, including refusals, exit 0. Malformed JSON or schema errors exit 3 with `{"error":"INVALID_INPUT"}`. Missing files and internal I/O errors exit 2 with `{"error":"IO_OR_INTERNAL"}`. Diagnostics never go to stdout.

Library use:

```ts
import { evaluate, InvalidInputError } from 'desktoppilot';

const result = evaluate(input);
```

See `INTEGRATION.md` for the port interfaces, trust assumptions, host mappings, and portability gaps. See `AUDIT.md` for the final and intermediate audits, web research, and prioritized enhancement decisions. GitHub Actions runs the same offline/package verification pipeline with actions pinned to full commit SHAs.

## Isolated native laboratory

The fixture creates two synthetic documents in two same-titled GTK windows, with Save, Export, editable fields, a confirmation dialog, delayed write, fake success, wrong content, and password controls. Tests must use accessibility actions; the fixture's status text is never proof of a disk write. An independent observer hashes files in the dedicated scratch directory.

Prerequisite checks and the strict native command are:

```sh
python3 -c "import gi, pyatspi"
command -v Xvfb
command -v dbus-daemon
npm run build
npm run test:native
```

`npm run test:native` deliberately exits nonzero when prerequisites, isolation, or a private window manager are missing. To launch the fixed fixture in a private environment when `xvfb-run` and `dbus-run-session` are available:

```sh
npm run test:native:isolated
```

The launcher uses a temporary private HOME and scratch directory, a private Xvfb display, a private D-Bus session, and a private window manager when one is already installed. It does not install packages, use sudo, access the real desktop, or accept arbitrary commands. Bare Xvfb without a window manager is reported as `PRIVATE_WM_UNAVAILABLE`, not treated as a passing focus test.

The bridge detects AT-SPI capabilities instead of assuming `getFocusedObject`. It traverses only the authorized fixture process tree and reports focus as `safe`, `no_focus`, `unknown`, or `unsupported`; target visibility, enabled, sensitive, and showing states remain nullable when unknown. The strict matrix contains 29 uniquely named replay/native controls, including real AT-SPI confirmation Yes/No actions and a separate dialog-cancellation case. Empty, duplicate, blocked, skipped, or failed native reports fail strict validation. Replay and native counts remain separate.

The independent observer records SHA-256, byte size, mtime, and filesystem write transitions. `writeCount` is explicitly an observed-transition count, not a claimed syscall count. Fixture status text and successful accessibility actions are never disk proof. No native result is claimed when prerequisites are unavailable; see `results.json` and `evidence/native.json` for the actual status.

## Deliverables

The repository includes the six DesktopPilot 1.0.1 artifacts `source.zip`, `dist.zip`, `evidence.zip`, `results.json`, `verification.log`, and `SHA256SUMS`; the established filenames are retained for compatibility and the version is embedded in their contents. The source archive supports a clean install/build from its extraction root. The dist archive supports fresh import and CLI use without rebuilding. Archives exclude `node_modules`, profiles, credentials, and local user paths.

Original work is MIT licensed. Dependencies are development-only; their notices and license texts are included in `THIRD_PARTY_NOTICES.md` and `licenses/`.
