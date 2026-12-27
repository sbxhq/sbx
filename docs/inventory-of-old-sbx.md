# sbx inventory: what the system does, grouped

Written 2026-11-19 on `fix/embed-memory-reason` (`ce764eb`) as the first step of the
rewrite (TypeScript + Hono + Effect, SQLite first, runs locally, managed later).
Line counts are for `control/sbx_control/` unless noted. Tests (~22k lines) are not counted.

Each area ends with **Cleanup**: what looks duplicated, oversized or only needed by one
deployment shape. These are suggestions to decide on, not decisions.

---

## The product in one picture

```
             ┌──────────── clients ────────────┐
             │ sbx CLI (2.4k)   web app (15k)  │   + sbx-admin (root CLI on the host)
             └───────────────┬─────────────────┘
                             │ HTTP API (~128 routes)
┌────────────────────────────┴──────────────────────────────────────────────┐
│ control service                                                           │
│  repos & recipes ─► templates ─► sandbox lifecycle ◄─ env & secrets       │
│        │                              │      ▲                            │
│   catalog & shared services     previews & gate   extensions/connectors   │
│        │                              │                                   │
│   people & sign-in        runtimes (core side) ─► runtime backends        │
│                                                     Embed │ E2B Cloud │   │
│                                                     Boat  │ fake      │   │
└───────────────────────────────────────────────────────────────────────────┘
   install, host & operations: systemd units, nginx/TLS, root effects, updates, backup
```

## Size by area

| #   | Area                                             |            Python lines | Core of the product?      |
| --- | ------------------------------------------------ | ----------------------: | ------------------------- |
| 1   | Sandbox lifecycle                                |     3,356 + guest 1,035 | **Core**                  |
| 2   | Repos & recipes                                  |                   1,514 | **Core**                  |
| 3   | Templates                                        |                   1,808 | **Core**                  |
| 4   | Env & secrets                                    |                   2,442 | **Core**                  |
| 5   | Previews & gate                                  |                   1,666 | **Core**                  |
| 6   | People & sign-in                                 |                   1,069 | **Core**                  |
| 7   | Runtimes, core side                              |                   1,485 | Core (interface)          |
| 8   | Runtime backends                                 |                   5,075 | Plug-ins                  |
| 9   | Extensions & agent connectors                    |                   2,948 | Plug-ins                  |
| 10  | Catalog & shared services                        | 2,351 + `catalog/` 5.6k | Plug-ins + core interface |
| 11  | Endpoints (private services for hosted runtimes) |                   1,349 | Situational               |
| 12  | Install, host & operations                       |     4,703 + shell ~1.4k | Self-host only            |

Roughly **half** of the Python is product core. The rest is plug-ins (backends, connectors,
catalog) and running one Linux box by hand (install, nginx, systemd, root effects, updates).

---

## 1. Sandbox lifecycle — core

Create, start, pause, resume and delete a repo's sandboxes; keep them in sync.

| Module                                |          Lines | Does                                                                               |
| ------------------------------------- | -------------: | ---------------------------------------------------------------------------------- |
| `core.py`                             |          1,152 | Workspaces: checkout, injected env, app processes, writing contributions           |
| `lifecycle.py`                        |            379 | Durable state record per sandbox (`sandbox_lifecycle`), fenced operations          |
| `sandboxes.py` / `sandboxes_api.py`   |      423 / 226 | Registry rows (owner, branch, slug), shared operations, `/api/sandboxes`           |
| `sandbox_runtime.py`                  |            299 | What gets written into a booted VM: guest helper, start contract, SSH identity     |
| `sandbox_layers.py`                   |            125 | Hook for platform features in every runtime write (endpoints uses it)              |
| `keeper.py`                           |            183 | Every minute: keep busy ones awake, pause idle, delete old, deliver env, reconcile |
| `waking.py`                           |            103 | Resume a paused sandbox when a preview request arrives                             |
| `delivery.py`                         |             98 | Pending env changes per sandbox, survive restarts                                  |
| `views.py`, `resources.py`, `jobs.py` | 141 / 67 / 160 | Read-only views, sizing facts, job/timer inspection                                |
| `template_files/sbx_guest.py`         |          1,035 | Agent **inside** every sandbox                                                     |

CLI: `up down ls open logs push sandbox ssh-config urls tunnel`. Web: Sandboxes, Sandbox page.

**Cleanup**

- `core.py` mixes workspace setup, env writing and process control; split into lifecycle steps.
- Three places hold sandbox state (registry row, lifecycle record, delivery queue). One
  sandbox table + one explicit state machine (transitions as data, one apply function) covers it.
- `keeper` + `waking` + `jobs` are threads; they become rows in a job table.
- The guest agent becomes a small compiled binary (no Python in images).

## 2. Repos & recipes — core

| Module                                              |         Lines | Does                                                                  |
| --------------------------------------------------- | ------------: | --------------------------------------------------------------------- |
| `recipes.py`                                        |           411 | Read `.sbx/sbx.yaml` + scripts (operator copy or repo default branch) |
| `repo_onboarding.py`                                |           335 | First repo: check GitHub access, add, scaffold a recipe               |
| `setup_pr.py`                                       |           303 | Open the recipe as a draft PR via the GitHub App                      |
| `readiness.py`                                      |           215 | What a repo still needs, and who must act (agent / person / admin)    |
| `repos.py` / `repos_api.py` / `repo_path.py`        | 117 / 88 / 45 | Repo facts, agent brief, `/api/repos` (21 routes, the largest group)  |
| `template_files/setup-brief.md`, `package-brief.md` |           499 | Briefs handed to coding agents                                        |

CLI: `repo recipe env attach detach`. Web: Repos, Connect repo, Repo setup/env/packages/recipe/runtime.

**Cleanup**

- `repos`, `repos_api`, `repo_onboarding`, `readiness` overlap; one "repo" module with
  onboarding as a flow on top.
- `setup_pr` is GitHub-specific → belongs to the GitHub extension.

## 3. Templates — core

| Module                  | Lines | Does                                                               |
| ----------------------- | ----: | ------------------------------------------------------------------ |
| `template_builds.py`    | 1,005 | Build state per (runtime, key), start, schedule                    |
| `templates.py`          |   461 | Plan a template: platform layer + extension contributions + recipe |
| `template_scheduler.py` |   158 | Rebuild rounds (stale, nightly)                                    |
| `contributions.py`      |   110 | What any extension puts into a template/runtime                    |
| `dist_api.py`           |    74 | CLI download + repo bundles for builders                           |

**Cleanup**

- `template_builds` is a hand-rolled job system; becomes jobs in the shared job table.
- CLI download endpoints go away once the CLI is a released binary.

## 4. Env & secrets — core

| Module                                     | Lines | Does                                                                        |
| ------------------------------------------ | ----: | --------------------------------------------------------------------------- |
| `env.py`                                   |   233 | What a repo's sandboxes get as env and where each value comes from          |
| `variables.py`                             |   230 | Variables by scope: installation / repo / person-in-repo, `${random:N}`     |
| `vault.py`                                 |   245 | Secrets of the installation itself (sign-in, deploy key, DNS, runtime keys) |
| `secret_store/`                            |   790 | Where values live: local (Fernet in SQLite) or Infisical                    |
| `secret_requests.py` + api                 |   742 | Agent asks the owner for keys; owner pastes them on `/keys/<id>`            |
| `infisical_api.py`, `connections/store.py` |   202 | Infisical webhook/poll, store settings card                                 |
| `infisical/` (repo root)                   |   117 | Compose file + enable script for a local Infisical                          |

CLI: `env secrets`. Web: Repo env, Keys page.

**Cleanup**

- Five overlapping concepts: _variables_, _env_, _vault_, _secret store_, _sealed columns_.
  Target: **variables** (scoped values, some secret) + **one secret store interface**.
- Infisical support (~700 lines + compose) — keep, make it an extension, or drop for now?
  Managed mode will want a KMS-style store instead.

## 5. Previews & gate — core

| Module                        |     Lines | Does                                                                     |
| ----------------------------- | --------: | ------------------------------------------------------------------------ |
| `gate.py`                     |       559 | nginx `auth_request` before every preview: allow / login / forbid / wake |
| `preview_pages.py`            |       279 | "Starting…/stopped/failed" page for every state                          |
| `preview_proxy.py`            |       197 | nginx upstreams per runtime, tokens, TLS to ingress                      |
| `ip_previews.py`              |       230 | Preview origins on an install with only an IP (port per preview)         |
| `addressing.py`, `routing.py` | 187 / 119 | Host names ↔ sandbox+port, detected ports                                |
| `tls_front.py`, `tls_pin.py`  |   50 / 45 | nginx 443 front config, self-signed cert pin in sandboxes                |

**Cleanup**

- Today previews = nginx config generated by Python + a gate endpoint. In the rewrite the
  Hono server can **be** the proxy (or Caddy in front), removing most generated nginx.
- `ip_previews` + `tls_pin` exist only for installs without a domain. Keep?

## 6. People & sign-in — core

`auth.py` 389, `users.py` 306, `users_api.py` 108, `connections/sign_in.py` 150,
`settings_api.py` 48 (`/api/me`), `spa.py` 68. OIDC, passwords, or no login; API tokens;
CLI login flow (`/cli/login`, `/cli/token`).

**Cleanup**

- There is no org/tenant concept yet; add it here (one default org locally).
- "No login" mode: keep for local, but it should be the local default rather than a
  server option.

## 7. Runtimes, core side

`runtimes.py` 372 (which runtime a sandbox uses), `runtime_settings.py` 429 and
`runtime_changes.py` 363 (edit `/etc/sbx/runtime.env` from the web, applied as a root
effect), `runtimes_api.py` 115, `reach.py` 52, `reachability.py` 123, `connections/runtime.py` 31.

**Cleanup**

- ~800 lines exist because runtime config lives in a root-owned env file that the web
  server can't write. Storing runtime config in the DB (secrets in the store) removes
  `runtime_changes` and most of `runtime_settings`.

## 8. Runtime backends — plug-ins

| Backend                                                                           |      Lines | Notes                                                                |
| --------------------------------------------------------------------------------- | ---------: | -------------------------------------------------------------------- |
| interface `runtime/base.py` + `__init__.py`                                       |      1,418 | Protocol + registry; `__init__` is large for an entry point          |
| shared E2B adapter `runtime/e2b/`                                                 |        263 |                                                                      |
| Embed `runtime/embed/`                                                            |     ~1,000 | Self-hosted Firecracker; capacity, network, storage, netcheck, proxy |
| E2B Cloud `runtime/e2b_cloud/`                                                    |        257 |                                                                      |
| Boat `runtime/boat/`                                                              |     ~1,330 | Includes Dockerfile replay builder                                   |
| fake `runtime/fake/`                                                              |        237 | Tests' in-memory backend                                             |
| helpers: `dockerfile.py`, `hosted.py`, `scoped.py`, `env_file.py`, `listening.py` |       ~490 |                                                                      |
| `embed/` (repo root) + `vendor/e2b-embed/`                                        | 456 + 3.5k | Storage GC, snapshot compaction, vendored compose                    |

**Cleanup**

- Add **docker (local)** backend for running on a Mac (open decision).
- Embed's host-side code (capacity, iptables, storage GC) moves to the **host agent**, not
  the control plane.
- Boat SDK / E2B SDK are TypeScript-native too; check both have TS SDKs before porting.

## 9. Extensions & agent connectors — plug-ins

| Piece                                                            |       Lines | Does                                                               |
| ---------------------------------------------------------------- | ----------: | ------------------------------------------------------------------ |
| `extensions.py`                                                  |         326 | Registry; Python entry points `sbx.connectors`                     |
| Amp `connectors/amp/`                                            | ~1,300 + sh | Orb provider: threads in sandboxes, OCI registry reader, snapshots |
| Claude Code `connectors/claude_code/`                            |        ~530 | Cloud sessions run in sandboxes via self-hosted runner             |
| Codex `connectors/codex.py`                                      |          73 | CLI in templates, personal login                                   |
| GitHub `connections/github.py`, `github_api.py`, `github_app.py` |         710 | App, webhooks, PR previews, git credential helper                  |

CLI: `extensions login open`. Web: Extensions page.

**Cleanup**

- Amp is the biggest single extension (incl. its own OCI registry client). Is it still used?
- Python entry-point loading won't survive the rewrite; extensions become TS modules
  in-repo (or executables over JSON for third parties).
- GitHub is wired as a "connection" _and_ an extension _and_ has `setup_pr` in core. Make it
  one extension.

## 10. Catalog & shared services — plug-ins + interface

| Piece                                                                                        | Lines | Does                                                                                                                                                  |
| -------------------------------------------------------------------------------------------- | ----: | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog/__init__.py`, `attachments.py`, `connections.py`, `provisioning.py`, `resources.py` | 1,470 | Package model, connections (installation), attachments (repo), per-sandbox resources, actions                                                         |
| `catalog_api.py`                                                                             |   199 | `/api/catalog`                                                                                                                                        |
| `hosted_services.py`                                                                         |   451 | "Managed servers": Postgres/ClickHouse containers on a private Docker network                                                                         |
| `cow_storage.py`, `postgres_cow.py`                                                          |   231 | XFS reflink storage for Postgres clones                                                                                                               |
| `catalog/` packages (repo root)                                                              |  5.6k | 22 packages: connection + provision pairs for Postgres, Neon, Supabase, PlanetScale, ClickHouse, Temporal, Tinybird, Upstash, OpenRouter, AWS, static |

CLI: `catalog attach detach`. Web: Services page, Repo packages, Attach form.
Uncommitted related work: worktree `cap-container-logs` (package `server:` with Compose).

**Cleanup**

- Two ways to run a shared Postgres: `hosted_services` (built in) and the `postgres-server`
  package. The pending `server:` design would make packages the one way.
- Package scripts are Python today (4.3k); define the package contract as
  "executables + JSON in/out" so they can stay in any language.

## 11. Endpoints — situational

`endpoints/` 1,235 + `endpoints_api.py` 114: TLS stream forwarding (own CA, client certs,
forwarder in sandbox, nginx stream config) so sandboxes on hosted runtimes (E2B Cloud, Boat)
can reach this host's private services.

**Cleanup**

- Only needed when sandboxes run at a provider _and_ use services on the sbx host. In
  managed mode this is the "services tunnel" problem; consider a standard tunnel
  (WireGuard/Tailscale-style) per sandbox instead of a custom CA + forwarder.

## 12. Install, host & operations — self-host only

| Piece                                                        |     Lines | Does                                              |
| ------------------------------------------------------------ | --------: | ------------------------------------------------- |
| `install.sh`, `control/*.sh`                                 |      ~750 | Install, releases, host guard, report             |
| `control/tls.sh`                                             |       493 | nginx + certbot setup                             |
| `acme_dns.py`, `connections/domain.py`                       |       558 | Own DNS server for DNS-01, domain + wildcard cert |
| `host.py`, `host_requests.py`                                |       634 | systemd units; root-side "effects" queue          |
| `admin.py`                                                   |       641 | `sbx-admin` (30 subcommands)                      |
| `setup.py`, `setup_api.py`                                   |       560 | First-run wizard                                  |
| `updates.py`                                                 |       466 | Self-update from GitHub releases                  |
| `backup.py`, `uninstall.py` (new)                            | 162 + 280 | Backup/restore, uninstall                         |
| `settings/`, `state.py`, `paths.py`, `platform.py`, `app.py` |    ~1,060 | Config with history, SQLite schema, paths, wiring |
| `connections/` base + api, `howto.py`                        |      ~280 | Settings cards, GitHub App handoff, help links    |

CLI: `setup update doctor version uninstall-server`. Web: Setup wizard, Settings (general,
runtimes, people, updates, endpoints, uninstall), CLI page.

**Cleanup**

- The split between a non-root web server and a root "effects" queue drives much of the
  complexity (`host_requests`, `runtime_changes`, `endpoints/nginx`, `updates`). With a
  **host agent** that owns root work, the control plane never touches the host.
- Own DNS server + generated nginx: could be replaced by Caddy (automatic TLS, on-demand
  certs, DNS-01 plugins).
- `sbx-admin` duplicates much of the API; per AGENTS.md every action must be in the API/CLI
  anyway, so `sbx-admin` can shrink to bootstrap + break-glass.
- Self-update, backup, uninstall: keep for self-host, but outside the core service.

---

## Naming clashes to fix in the rewrite

| Word           | Means today                                                                          |
| -------------- | ------------------------------------------------------------------------------------ |
| **connection** | (a) a catalog package kind, (b) settings cards in `connections/`, (c) the GitHub App |
| **runtime**    | (a) the compute backend, (b) a sandbox's written runtime layer (`sandbox_runtime`)   |
| **template**   | (a) VM image, (b) `template_files/` shipped briefs and guest code                    |
| **setup**      | (a) first-run wizard, (b) repo setup checklist, (c) recipe PR                        |
| **service**    | (a) managed servers, (b) catalog `sandbox_services`, (c) systemd units               |

## Proposed target layout (TypeScript)

```
packages/contract     Effect Schema: API types shared by server, CLI, web
packages/core         sandboxes, repos+recipes, templates, variables+secrets, people, previews, jobs
packages/runtime-*    embed, e2b-cloud, boat, docker (local), fake
packages/ext-*        github, claude-code, codex, amp
apps/control          Hono server (API + gate/proxy), SQLite now, Postgres later
apps/agent            host agent: root work, Embed host side, shared servers
apps/guest            in-sandbox agent (compiled binary)
apps/cli              sbx (compiled binary)
apps/web              today's web/
catalog/              packages, executables + JSON contract
```

## Questions for the owner

1. **Amp connector** (~1.3k + OCI registry client): keep, or drop for the rewrite?
2. **Infisical** secret store: keep as an extension, or drop until managed?
3. **IP-only installs** (`ip_previews`, `tls_pin`): keep, or require a domain (and `localhost` locally)?
4. **Endpoints**: keep the custom TLS forwarder, or replace with a standard tunnel later?
5. **Own DNS server + generated nginx**: OK to replace with Caddy (or the Hono proxy)?
6. **`hosted_services`** vs catalog `server:` packages: make packages the only way?
7. Local sandboxes: **Docker backend** or cloud provider?
