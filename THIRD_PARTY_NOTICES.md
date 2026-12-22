# Third-party notices

DesktopPilot has no runtime npm dependencies. The following development-only packages are pinned by `package-lock.json`; their original license texts are included in `licenses/`.

- TypeScript: Apache License 2.0; see `licenses/typescript-Apache-2.0.txt`.
- `@types/node`: MIT License, Microsoft Corporation; see `licenses/types-node-MIT.txt`.
- `undici-types` (transitive development dependency): MIT License, Matteo Collina and Undici contributors; see `licenses/undici-types-MIT.txt`.

The optional native laboratory uses system Python, GTK, AT-SPI, Xvfb, and D-Bus when installed by the host. Those system packages are not bundled or redistributed here; their respective system licenses apply.
