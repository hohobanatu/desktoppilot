# Native laboratory

Native execution is optional and fail-closed. The fixture and bridge are source artifacts; they are not evidence of a live run unless `native/check.mjs` actually completes them.

## Prerequisites

The optional Linux bridge uses system Python 3, GTK 3, AT-SPI, Xvfb, and D-Bus. Check without installing anything:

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
node native/run_isolated.mjs
```

The fixed launcher creates a temporary private HOME and scratch directory, starts a private Xvfb display with TCP listening disabled, starts a private D-Bus session, and runs the strict native check with an allowlisted environment. It does not use the real desktop, clipboard, accessibility bus, credentials, applications, or documents. It does not accept a command from input.

The strict command can also be run directly in an already established isolated environment:

```sh
npm run test:native
```

It exits nonzero for missing prerequisites, missing isolation, zero scenarios, or a failed scenario. A caught adapter exception is a failure, not a skip. Regular offline verification remains `npm test`.

## Evidence

The fixture writes only beneath `DESKTOP_PILOT_SCRATCH_DIR`. Saves use a same-directory temporary file, flush and `fsync`, then `os.replace` so observers never read partial content; exports retain exclusive no-clobber creation. A separate observer reads those files and computes SHA-256 hashes. Fixture status labels and successful accessibility actions are not treated as disk proof. Native reports include expected result, observed result, action count, disk delta, elapsed time, and evidence type. Missing native coverage is reported separately from pure and replay counts. The atomic helper has an offline Python unit test at `native/fixture/test_atomic_write.py`.
