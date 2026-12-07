# Architecture

## Overview

This extension targets OpenChamber `2.5.1` (`@openchamber/sdk@2.5.1`) and runs as two bundles:

```mermaid
flowchart TD
    Panel[Panel: src/panel] --> Bridge[Host Bridge: src/host]
    Bridge --> API[Service HTTP API: src/service/runtime]
    API --> Queries[Queries: src/service/queries]
    API --> Operations[Operations: src/service/operations]
    API --> Sessions[Sessions: src/service/sessions]
    Queries --> Adapters[Adapters: src/service/adapters]
    Operations --> Adapters
    Sessions --> Adapters
```

- **Panel (`src/panel`)**: Browser UI built as an ES2022 IIFE with native DOM, xterm.js, and `@openchamber/sdk`. It never accesses the cluster or server filesystem directly.
- **Host Bridge (`src/host`)**: Centralizes SDK calls, RPC clients, and panel state management.
- **Service (`src/service`)**: Node 24 ESM loopback HTTP service (`runtime: host`) authenticated by the host-issued bearer token.
  - `queries/`: Read-only cluster, kubeconfig, Helm, and workspace queries with bounded concurrency and response limits.
  - `operations/`: Explicit user-confirmed write operations (Delete, Scale, Expose, Apply, Helm, Kubeconfig) coordinated through `g4-submit.ts` and `configuration-lock.ts`.
  - `sessions/`: Interactive container Terminal/Exec and Port Forward sessions.
  - `adapters/`: Controlled HTTPS, WebSocket, filesystem, `kubectl`, and `helm` process adapters (fixed argument arrays, no shell interpolation).
- **Shared (`src/shared`) & Parsing (`src/parsing`)**: Portable schemas, protocol types, and pure YAML/JSON helpers shared by panel and service.

## Data & Security Boundaries

- Credentials and kubeconfig contents stay server-side; `ExecCredential` runs on demand when accessing the cluster.
- Secret values are returned only on explicit user request and are excluded from tree DTOs and persisted preferences.
- Project workspaces live in service memory per normalized project directory so switching chats preserves state without re-querying.
