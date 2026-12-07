# Development and Build

## Prerequisites

- Node.js `24.x`
- `pnpm` `12.x`
- Docker (required for running tests in a network-isolated container)

## Common Commands

```sh
pnpm install --frozen-lockfile
pnpm run typecheck   # Type-check shared, service, panel, and scripts
pnpm run lint        # Run oxlint across src, scripts, and tests
pnpm test            # Run tests inside a network-isolated Docker container (host execution is blocked)
pnpm run test:prepare # Install Linux x64 dependencies into the Docker volume (first-time setup)
pnpm run build       # Build panel/main.js, service/main.js, assets, and THIRD_PARTY_NOTICES.txt
pnpm run build:dev   # Unminified build with source maps
pnpm run package     # Create dist/openchamber-kubernetes-v<version>.zip
pnpm run check       # Run typecheck, lint, containerized test, and build sequentially
```

> Tests are forbidden on the host to prevent accidental access to host kubeconfigs or live clusters. `scripts/test.ts` refuses to run outside the `network_mode: none` Docker container.

## Publishing for Git URL Installation

OpenChamber clones the default branch and loads the prebuilt files referenced by `package.json` (`panel/{index.html,main.css,icon.svg,main.js}`, `service/main.js`, and `THIRD_PARTY_NOTICES.txt`). Run `pnpm run check` and commit the updated prebuilt files together with your source changes.
