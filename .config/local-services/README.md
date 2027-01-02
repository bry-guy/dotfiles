# Local Services

Per-machine daemons (Docker/Colima-based) that I want available locally on my dev
machines but do not run in the homelab. Defined here so they're declarative,
machine-local, and driven by `mise` tasks.

## CLI

```sh
mise run services           # list configured services
mise run services:setup     # install secret material from 1Password
mise run services:up        # docker compose up -d for all enabled services
mise run services:down      # stop services
mise run services:restart   # down + up
mise run services:status    # docker compose ps + health probe
mise run services:logs -- <service>
mise run services:doctor    # preflight + remediation hints
```

All commands accept optional service names to scope to a subset, e.g.:

```sh
mise run services:up <service>
```

`logs` always requires a single service name.

Underneath the tasks call:

```text
~/script/local-services <subcommand>
```

which reads:

```text
~/.config/local-services/services.toml
```

## Adding a service

1. Add an entry to `services.toml` (see schema comment at the top).
2. Drop the compose file under
   `~/.config/local-services/services/<name>/compose.yaml`.
3. If the service needs secrets that should come from 1Password, add
   `[[services.<name>.secrets]]` blocks pointing at `op://` references and
   machine-local destinations.
4. `mise run services:doctor <name>` to verify, then
   `mise run services:setup <name>` and `mise run services:up <name>`.

## Secrets posture

- Secret values are never committed.
- `services:setup` only installs material that already exists in 1Password.
- New tokens, credentials, or Connect servers must be created in 1Password.com
  first; reference them from `services.toml`.

## 1Password Connect (retired)

The local 1Password Connect service was retired and removed in favor of the
cluster 1Password Connect server (`https://connect.bry-guy.net`).
