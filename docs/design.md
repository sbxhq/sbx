# sbx rewrite: clean-slate design

2026-11-19. Not a port. We keep what sbx **does for people** and choose fresh how to do it.
The module-by-module map of today's code is in [inventory.md](inventory-of-old-sbx.md), for reference only.

Decided so far:

- **Hosting: Cloudflare Workers** (2026-11-20). The server is a Worker, run in workerd
  everywhere: locally in Miniflare (`deploy/cloudflare/`). Postgres, one client per request (see
  "Where jobs run"). Durable work goes through a Postgres outbox run by **Cloudflare Workflows**,
  recurring work through a Cron Trigger (2026-12-14, see Jobs). The local Docker Compose stack
  (Postgres, Infisical) stays for development. Embed stays on a KVM host.

- TypeScript, Effect 4 with its `HttpApi` (no Hono). Scripts, migrations and the CLI run on Bun;
  Bun also manages packages and will compile the CLI and guest agent.
  The web app and tooling run on Vite+ (oxlint, oxfmt,
  Vitest, TypeScript 7). Bun only if we need it to compile the CLI into one binary.
- **Postgres from the start**, in its own small container next to Infisical's (~30–50 MB
  idle). Managed later only changes the connection URL.
- Runs fully locally; managed later.
- Domain/TLS is not the app's job; making an installation public is the operator's.
- Secrets live in **Infisical, run in Docker**, the same locally and in production.
- Compute backends: **E2B Cloud and Boat**, and **Embed** as its own install that sbx reaches
  like E2B (no Docker backend). sbx talks to them through its own provider clients on
  **[distilled](https://github.com/alchemy-run/distilled)**'s Effect SDKs
  (`@distilled.cloud/e2b`, `@distilled.cloud/boat-dev`, Apache-2.0).
- Coding agents: any harness over SSH, and vendors' self-hosted runners through one adapter each,
  Amp's orbs first (see "Coding agents").

---

## What sbx does (capabilities)

| #   | Capability                                                                                                                                                                   | Who uses it         | Build order |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ----------- |
| C1  | Connect a repo and describe how it runs (recipe)                                                                                                                             | owner, coding agent | 2           |
| C2  | Build a sandbox image for a repo                                                                                                                                             | platform            | 3           |
| C3  | Sandboxes per branch / agent: create, pause, resume, delete                                                                                                                  | dev, agent          | 4           |
| C4  | Get into a sandbox: shell, editor, coding agent, logs, files                                                                                                                 | dev, agent          | 5           |
| C5  | Env and secrets in sandboxes (Infisical); agent asks the owner for missing keys                                                                                              | owner, agent        | 2           |
| C6  | Previews of the running app, public or behind sign-in, wake on request                                                                                                       | dev, reviewer       | 5           |
| C7  | Sign-in, people and roles, API tokens, one hidden org                                                                                                                        | everyone            | 1           |
| C8  | Compute backends: Embed, E2B Cloud, Boat                                                                                                                                     | owner               | 3           |
| C9  | Shared services per sandbox: DB branches/clones, accounts (catalog), managed servers (Postgres, ClickHouse, package servers), reaching them from cloud sandboxes (endpoints) | owner               | 7           |
| C10 | Coding agents in sandboxes: Claude Code, Amp                                                                                                                                 | agent               | 6           |
| C11 | GitHub: PR previews, recipe PRs, repo access for sandboxes                                                                                                                   | owner               | 2           |
| C12 | Install, update, back up / restore, uninstall a self-hosted server (web, CLI, API)                                                                                           | operator            | 8           |

**All of them must work before the rewrite replaces the live instance.** The order is only
the build order, by what depends on what. Every capability is reachable from the CLI and
HTTP API, not only the web app (AGENTS.md).

## What leaves the app

| Today                                                                                                                                                                                                                                                                     | After                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain + wildcard cert setup, own DNS server for DNS-01, certbot, `tls.sh` (~1.3k lines)                                                                                                                                                                                  | **Out.** sbx listens on plain HTTP with a configured `BASE_URL` and `SBX_PREVIEW_URL`. Whatever sits in front does TLS.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| IP-only previews, self-signed cert pins                                                                                                                                                                                                                                   | **Out.** Locally previews use `*.localhost`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Generated nginx config + `auth_request` gate                                                                                                                                                                                                                              | sbx's own HTTP server proxies previews (sign-in check, wake, "starting…" page).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| systemd units per feature + root "effects" queue: the web server runs unprivileged, so to change something on the host (runtime keys in `/etc/sbx/runtime.env`, nginx, firewall, an upgrade) it drops a request file that a root systemd unit picks up, then sbx restarts | **Gone.** Of today's 9 effects: `tls`, `control` (restart), `endpoints` leave with the domain/nginx; `runtime-change` becomes a DB write; `upgrade` and `uninstall` become Compose; `host-guard`, `runtime-env`, `runtime-network` are Embed's host setup (KVM, hugepages, sandbox firewall), done as root by Embed's own installer and re-run by the operator if they change it. sbx itself never needs root.                                                                                                                                                                                                  |
| Self-update button (downloads a GitHub release, swaps `/opt/sbx-control/current`), backup/restore of `sbx.db` + keys, uninstall                                                                                                                                           | sbx ships as **Docker images + one Compose file** (sbx, Infisical, a small `updater`). All three stay features in the web app, `sbx` CLI and API. **Update:** sbx checks GitHub releases and asks the updater, which has the Docker socket, to pull the new images and recreate the stack; it reports back. **Backup/restore:** sbx streams one archive: `pg_dump` of sbx's and Infisical's databases + Infisical's encryption key; restore takes the same archive. **Uninstall:** the updater stops the stack and removes its volumes. On an Embed host, Embed's installer offers the same three for its part. |

## Making it public is the operator's job

sbx never sets up its own reachability. The docs say when an installation must be public
and show one or two ways to do it (Caddy on a server, Cloudflare Tunnel from a laptop).

| Situation                                                                                           | Needs a public `BASE_URL`?            |
| --------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Sandboxes on E2B Cloud or Boat (they call back for git credentials, image bundles, catalog actions) | Yes                                   |
| Embed on the same machine as sbx, only you use it                                                   | No                                    |
| GitHub App webhooks, PR previews                                                                    | Yes                                   |
| Teammates open previews or the web app                                                              | Yes (or a private network they share) |

Previews need a wildcard DNS name and certificate for `*.<preview domain>` (`SBX_PREVIEW_URL`);
locally, `*.localhost` needs neither.

`sbx doctor` checks the situations that apply and, if the URL isn't reachable, links that docs page.

## Running locally

`docker compose up` (or `bun dev` for sbx itself plus Compose for Infisical) runs the server,
web app and Infisical on `localhost`. Sandboxes:

- **On a Mac:** E2B Cloud or Boat. They call back, so the local server needs a tunnel
  (Cloudflare Tunnel, documented).
- **On Linux with KVM:** Embed on the same machine, nothing public needed.

## Shape

```
apps/server         Effect HttpApi: API, preview proxy, the outbox's jobs. A Cloudflare
                    Worker (HttpRouter.toHttpEffect), in Miniflare locally.
                    Postgres via Drizzle 1.0 on Effect (drizzle-orm/effect-postgres over
                    @effect/sql-pg); Better Auth on the same database.
apps/cli            sbx, compiled binary
apps/web            React on Vite+, static files served by Cloudflare; TanStack Router
                    (file routes) and Query; calls the server through the typed
                    HttpApi client from packages/contract
apps/guest          agent inside each sandbox, compiled binary
packages/contract   Api (Effect HttpApi): one group per feature, with its schemas
packages/ui         shadcn/ui components on Base UI and the Tailwind theme, used by apps/web
apps/controllers    the vendors' runner controllers and their supervisor, one container
deploy/compose.yaml sbx, its Postgres, Infisical (+ its Postgres, Redis), updater
                    (+ Embed's stack on Linux hosts)
deploy/cloudflare   the Worker's Cloudflare glue (ingress/), its bundle (build.ts) and
                    local development in Miniflare (dev.ts)
```

- **Compute through our own provider clients.** `connection/provider/` has one client per
  provider, each in its own folder (`e2b/E2bClient.ts`, `boat/BoatClient.ts`,
  `daytona/DaytonaClient.ts`, `modal/ModalClient.ts`), behind one
  `ProviderClient` interface, on
  distilled's SDKs, which are generated from each provider's own API description: typed
  errors, retries, credentials per call. The `Connection` service hands out the provider client for a
  sandbox's connection, so nothing else talks to a provider. `exec` runs every command sbx runs in
  a VM, on E2B's envd and each provider's command API, with no secret in its arguments (see
  "Commands, files and the base image" and "The operation's commands through the provider").
- **One database, one job table.** Sandbox state is one row + one state machine; every
  background thing (builds, pauses, environment delivery, cleanup) is an outbox job run by a
  Cloudflare Workflow (see Jobs).

## Code layout

Code is grouped **by feature**, the same names in every place a feature shows up.
Packages exist only for what more than one app needs.

```
packages/contract/src/
  Api.ts                       the root API: .add(HealthApi).add(…)
  ids.ts                       shared branded ids
  health/HealthApi.ts          GET /health, no prefix (load balancers, Cloudflare checks)
  <feature>/<Feature>Api.ts    one group per feature, prefix /api, its schemas and errors

apps/server/src/
  worker.ts                    the Worker's entry points: fetch, scheduled, the two Workflows' runs;
                               the isolate's services built once, each invocation's database
  workerHttp.ts                the API's router, or a preview host's, by Host
  workerJobs.ts                each job kind's body, runJob, the scheduled jobs
  cron.ts                      the recurring jobs' schedules (UTC)
  ServerConfig.ts              config from the environment
  http/routes.ts               composes the API handlers and Better Auth into Routes
  http/webSockets.ts           WebSockets on Workers: accept a request's upgrade, connect out
  http/AfterResponse.ts        a request's work left for after its response (waitUntil)
  cache/EdgeCache.ts           the data center's cache (Cloudflare's Cache API); settledCache.ts,
                               an isolate's
  outbox/                      the outbox: its table, enqueue, claim, start, complete, fail, prune
  workflow/                    asStep and the Workflow's steps; signals.ts, a wait for a provider
  database/Database.ts         the Effect Drizzle service, on the invocation's connections
  database/InvocationDatabase.ts  an invocation's Postgres client and Better Auth's pool
  database/initialize.ts       migrations, run before the Worker starts (dev.ts, a deployment)
  database/schema.ts           re-exports every feature's tables (drizzle-kit reads it)
  auth/                        Better Auth: Auth.ts, AuthenticationLayer.ts (signed-in check), schema.ts,
                               AuthStore.ts (its tables as the other features read them)
  health/HealthHandlers.ts
  <feature>/                   <Feature>Handlers.ts (thin: decode, call, map errors),
                               <Feature>.ts (the service with the logic), schema.ts (tables)

apps/web/src/
  routes/                      TanStack Router file routes: Route + one page component
  <feature>/                   that feature's components (account, people, invitations)
  shared/                      run-api.ts (the typed client from Api), form, dialogs, theme
packages/ui/src/components/    shared shadcn components
```

- **A new feature** is a `<Feature>Api` group in the contract added to `Api`, a
  folder in the server with handlers, service and tables, and routes in the web app.
- **Handlers stay thin**: the logic lives in the feature's service, so the CLI, jobs and
  agents reuse it.
- **Groups carry their own prefix** (`/api`); only `health` sits at the root.
- **Tables live with their feature** in `<feature>/schema.ts`; `database/schema.ts` only
  re-exports them for drizzle-kit and Drizzle. A foreign key points one way, from the
  dependent table (`sandboxes.repository_id`), and a query that needs the reverse
  direction joins from the dependent table. Tables never reach the contract: API schemas are separate and each
  feature's service maps rows to them.
- **A feature reaches another only through that feature's service** (decided 2026-12-03): it
  selects, inserts, updates and deletes only its own tables, and may join another's;
  `sbx/feature-queries-own-tables` fails lint otherwise. A check that must hold under a lock calls
  the owner's method inside the transaction, which runs on the transaction's connection. Where two
  services would need each other, the owner offers one without the dependency back: `Template`
  locks the repositories on a connection, since `Repository` needs `Connection`, and `DeadLetter`
  leaves the VM's destroy to its retry workflow, so `Connection` can ask it.

  ```
  caller                        owner's service                          in one transaction
  Account.me ─────────────────▶ AuthStore.organizationsOf
  Invitation.preview ─────────▶ AuthStore.pendingInvitation
  Repository.add, .change… ───▶ Connection.hasConnection
  Repository.remove ──────────▶ SandboxStore.repositoryHasSandboxes      ┐ the repository's
                             ─▶ Image.lockTemplatesOf                    ┘ row held
  Connection.remove ──────────▶ SandboxStore.connectionHasSandboxes      ┐
                             ─▶ DeadLetter.connectionHasDeadLetters      │ the connection's
                             ─▶ WebhookReceiver.connectionHasWebhook     │ row held
                             ─▶ Template.lockRepositoriesOn              │
                             ─▶ Image.lockImagesOn                       ┘
  Sandbox.create ─────────────▶ Repository.get
  SandboxStore.readOperation ─▶ WebhookReceiver.receivesEvents
  SandboxJobs.reconcile ──────▶ Connection.allConnections
  ServiceAccount (in use?) ───▶ DeadLetter.serviceAccountHasDeadLetters
  DeadLetterRetry ────────────▶ DeadLetter.readParkedProviderSandbox, Connection.clientFor
  ```

- **No import cycles**, anywhere: `import/no-cycle` fails lint. Two features that need each
  other share a lower feature or become one.
- **Only `packages/*` is shared.** Domain logic stays in its feature folder until a second
  app needs it; then it moves into a package.
- **A feature with a workflow splits by role** (decided 2026-11-26, after Temporal's layout of
  definitions, activities, workflow body, then client and worker, and after bella's and sugabots'
  definitions kept apart from implementations). The root holds the definitions (tables, record,
  machine, the outbox jobs, the workflow's definition, the shared read and write path);
  `api/` (handlers, the API, inbound events), `operation/` (the workflow's steps and body) and
  `worker/` (event jobs' handlers, observing events, scheduled jobs) hold the implementations.
  Imports point toward the root, `worker/` may start `operation/`, and lint refuses the rest:

  ```
  request ─▶ SandboxHandlers ─▶ Sandbox ──────────────┐   the API
  delivery ─▶ WebhookHandlers ─▶ WebhookEvents        │
                                   └─▶ Sandbox.receiveProviderEvent
                                                      │   request: row + job, one transaction
                                                      │   delivery: the job only
                                                      ▼
                                   SandboxStore: applyEvent, record, readOperation,
                                                   startOperation (SandboxRun), finishedOperations
                                                      ▲
  workerJobs.ts (each job kind's body)                │
     ├─ SandboxRun ─▶ runSandboxOperation: order and decisions
     │                  └─▶ SandboxOperationSteps: owns the journaled steps ┤ (+ provider client)
     ├─ SandboxObserve ─▶ SandboxObserver.observeProviderSandbox ───────────┤
     │                     an operation's sandbox ─▶ signalProvider (workflow/signals.ts)
     └─ SandboxDestroyLeaks ─▶ SandboxJobs.destroySandboxLeaks
  Maintenance: SandboxJobs.reconcile (SandboxObserve per sandbox), pauseUnusedSandboxes ─┘
  ```

  ```
  feature root (definitions)  ◀── api/
                              ◀── operation/ ◀── worker/
                              ◀──────────────── worker/
  ```

  Webhooks follow the same layout: `WebhookOperation.ts` and `WebhookReceiver.ts` (its URL and
  cached signing secret, which both the API and the steps use) at the root, the steps and body in
  `operation/`, started by `Webhook` in the transaction that writes the webhook's status.

## Sandbox domain

The **concept** of today's sandbox domain stays; the details are designed fresh.

Kept from today:

- An **explicit state machine**: transitions as data, one pure function applies them,
  no state-machine framework.
- **One operation at a time** per sandbox, **fenced** by an operation id so a stale one
  can't write.
- **Checkpoints** that say how usable a sandbox is, and a **status and allowed actions
  derived** from the record, never stored separately.
- Every change is **recorded** (a `sandbox_events` row).

Different from today: the machine only holds what people and the API act on. Progress
inside an operation (clone done, resources made, setup ran) is the workflow's step
history, so the machine needs far fewer phases than today's 17.

**Sandbox state.** The record is `apps/server/src/sandbox/SandboxRecord.ts` (Effect Schemas
shaped like the row, so reading a row is a Schema decode), the machine is
`SandboxMachine.ts`; the names are
in `packages/contract/src/sandbox/states.ts`. `tools/sandbox-model` walks every reachable
record and checks the rules below.

| State        | Kind      | Means                                                                               |
| ------------ | --------- | ----------------------------------------------------------------------------------- |
| `running`    | stable    | VM up; `application_state` says how the app is (`application_detail` why it failed) |
| `paused`     | stable    | VM paused at the provider                                                           |
| `failed`     | stable    | last operation failed or the VM vanished; why in `state_detail`                     |
| `creating`   | transient | create workflow running                                                             |
| `restarting` | transient | app being restarted or set up again                                                 |
| `updating`   | transient | new environment being written                                                       |
| `pausing`    | transient | pause workflow running                                                              |
| `resuming`   | transient | waking for a preview, `sbx open` or an agent                                        |
| `deleting`   | transient | delete workflow running; retries until it succeeds                                  |

A transient state is owned by exactly one operation (`operation_id` set); a stable one by
none. A deleted sandbox has no state: the delete workflow removes the row, and its history
stays in `sandbox_events`. No soft delete.

**Events.** Three kinds: **commands** (`pause`, `resume`, `restart`, `delete`, and
`update_environment` from the environment job), **outcomes** the current operation's workflow
reports (`provisioned`, `succeeded`, `failed`), and **observations** (`provider_missing` from a
provider event or the reconcile, `application_changed` from the health check). A VM the
provider paused or stopped by itself is recorded as a `pause` by sbx, not a state of its own.

**The graph** is one table in `SandboxMachine.ts`, `SandboxMachine`, keyed by state, then by event:
where the event leads. An event missing from a state isn't allowed there.

| State        | Accepts                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `creating`   | `provisioned` → `creating` · `succeeded` → `running` · `failed` → `failed` · `delete` → `deleting`                                         |
| `running`    | `pause` → `pausing` · `restart` → `restarting` · `update_environment` → `updating` · `delete` → `deleting` · `provider_missing` → `failed` |
| `paused`     | `resume` → `resuming` · `delete` → `deleting` · `provider_missing` → `failed`                                                              |
| `failed`     | `restart` → `restarting` · `delete` → `deleting`                                                                                           |
| `restarting` | `provisioned` → `restarting` · `succeeded` → `running` · `failed` → `failed` · `delete` → `deleting`                                       |
| `updating`   | `succeeded` → `running` · `failed` → `failed` · `delete` → `deleting`                                                                      |
| `pausing`    | `succeeded` → `paused` · `failed` → `failed` · `delete` → `deleting`                                                                       |
| `resuming`   | `succeeded` → `running` · `failed` → `failed` · `delete` → `deleting`                                                                      |
| `deleting`   | `succeeded` → row removed · `failed` → stays and retries                                                                                   |

Plus "already done" entries: `resume` while `running`, `pause` while `paused` or `pausing`,
`restart` while `restarting`, `resume` while `resuming`, `delete` while `deleting`; and
`application_changed` while `running`. Three rules sit around the graph: an outcome must come
from the operation that owns the sandbox; an event the graph doesn't list is refused (a
command), a workflow bug (an outcome) or ignored (an observation); and what a transition
does to the record's data (a new operation id, the VM id, the app state, `revision`).

- A **command** starts an operation with a new `operation_…` id. Asking for what is already
  happening or done (pause while `pausing` or `paused`, resume while `resuming` or
  `running`) changes nothing and succeeds, so agents can retry. Anything else not in the
  table is a conflict.
- An **outcome** must carry the current `operation_id`; one from an operation that no longer
  owns the sandbox (a delete took over) is rejected as stale and writes nothing.
- The **actions** offered to people (`pause`, `resume`, `restart`, `delete`) are derived: exactly
  the commands the graph leads somewhere from the current state. The **status** label is derived from
  `state` and `application_state`.

**App state** (`application_state`, set only while `running`): `starting` · `healthy` ·
`unverified` · `stopped` · `failed`. Setup progress during `creating` and `restarting` is the
workflow's step history, not a state.

**Two guards on every write.** `operation_id` is the fencing token: only the operation that
owns the sandbox may end it. `revision` is the row's version: every change raises it by one,
and a write says `WHERE revision = <what I read>`; if another write came first it matches no
row, and the writer re-reads and applies the event again. An operation's id is also its
workflow's idempotency key (its Workflow instance id), so the same command can't start two
workflows. Each sandbox has its own outbox queue (`sandbox:<id>`), which runs one job at a time, so
its operations run one after another and never at once. A request writes its event and enqueues
the `SandboxRun` job in one transaction (`Outbox.withTransaction`, a transactional outbox), so an
operation is never written without the job that runs it.

**Rules every stored record keeps** (checked by the walk, and check constraints on the table):

1. `operation_id` is set exactly in transient states.
2. `application_state` is set exactly in `running`.
3. `external_id` is set in `running`, `paused`, `pausing`, `resuming`, `updating`.
4. `state_detail` is set in `failed` and only there or in `deleting`.

The walk also checks that every change raises `revision` by one, stale outcomes never
change a record, every record can still be deleted, every record but a deleting one can get
back to `running`, the offered actions are exactly the accepted commands, and every row of
the table is used.

**Columns on `sandboxes`:** `state`, `state_detail` (jsonb: `OperationFailed { operation,
message }` or `ProviderMissing`), `application_state`, `operation_id`,
`external_id`, `revision`.

**`sandbox_events` row per change**, written in the same transaction as the sandbox: `sandbox_id`
(no foreign key: the row is deleted, its events stay 30 days), `kind`, `from_state`,
`to_state`, `operation_id`, `revision`, the actor (a person or a job), `detail`.

**How it runs**

- Each operation is a **Cloudflare Workflow** instance running an outbox job (see Jobs); it is
  started by the command that claims the sandbox and ends with an outcome event.
- The provider's view of the VM (running, paused, missing) reaches sbx as **provider events**
  (below); a VM that vanished is a `ProviderMissing` observation.
- Concurrency between server instances and workflow retries (two writers, a delete racing a
  finishing pause) gets a **Quint** model when the workflows are built.

**Provider events**

E2B, Boat and Daytona send a webhook for each change to a sandbox, so sbx learns within seconds when a
VM was paused, stopped, resumed or killed, whether sbx asked for it or not (E2B's timeout pause,
Boat's TTL stop, a VM deleted in a dashboard). No polling for this.

| Provider                   | Events sbx uses                                                                            | Registered by                                                                            | Key it needs                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| E2B (and an Embed install) | `sandbox.lifecycle.paused`, `resumed`, `killed`                                            | sbx itself, through E2B's API, when the connection is added                              | the connection's team API key (E2B keys have no scopes); sbx chooses the signing secret                         |
| Boat                       | `sandbox.archived` (a stop finished), `sandbox.ready`, `sandbox.hydrated`, `sandbox.error` | the operator, once at setup, with a Boat key that has `account.admin` (the admin preset) | sbx's own key stays limited to sandboxes; it only stores the signing secret, which Boat shows once              |
| Daytona                    | `sandbox.state.updated`, `sandbox.created` (through Svix)                                  | the operator, in Daytona's dashboard (Webhooks, which Daytona turns on per organization) | none: sbx stores the endpoint's `whsec_` secret; events have no labels, so sbx finds the sandbox by the VM's id |
| Modal                      | none: Modal sends no sandbox events                                                        | (not offered; polled while an operation waits, and read by the reconcile)                | none                                                                                                            |

- **The providers' events don't enter the domain as they are.** Each layer speaks its own
  language (an anti-corruption layer around the sandbox domain):

  | Layer             | Lives in                                             | Speaks                                                           | Does                                                                                                                                                                                                                                      |
  | ----------------- | ---------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Integration event | the provider                                         | E2B's `sandbox.lifecycle.paused`, Boat's `sandbox.archived` JSON | arrives at `POST /api/webhooks/connections/<connection id>/events`                                                                                                                                                                        |
  | Translation       | `connection/provider/`, in each client (`readEvent`) | the provider's words in, ours out                                | checks the signature with the webhook's secret, decodes the payload with an Effect Schema, reads the sandbox id from our `sbx` label where the payload has labels, returns a `ProviderSandboxEvent`, or none for an event sbx doesn't use |
  | Domain decision   | `sandbox/`                                           | only ours                                                        | the observer compares the observed state with the sandbox; the machine decides                                                                                                                                                            |

- **Our event is the `state()` vocabulary.** `ProviderSandboxEvent` is `{ eventId, sandboxId,
  externalId, state }`, where `state` is a `ProviderSandboxState` or `gone`. The
  provider's view of a VM reaches sbx pulled (`state()`, by the reconcile) or pushed
  (`readEvent`, by a webhook), and one pure rule next to `SandboxMachine` decides what a
  difference means, so the two can't disagree. Provider event names exist only in
  `E2bClient.ts` and `BoatClient.ts`; a new provider is a new client folder, nothing in `sandbox/`.
- **The endpoint belongs to the sandbox feature.** Its handler calls `Sandbox`, which asks
  `Connection` to translate and then enqueues our event as a `SandboxObserve` job in the
  sandbox's observation queue, keyed by `eventId` so a redelivery is stored once. `connection/`
  never imports `sandbox/`.
- **The observer records it** like any observation, at the revision it looked at, from a fresh
  `state()` read (see Delivery): a pause or stop by the provider becomes a `pause` by sbx, a
  running VM a `resume`, `gone` `provider_missing`. A state that only confirms an operation
  sbx started (paused after our own stop) completes that operation's wait instead.
- **Delivery, retries and order.** A provider delivers at least once, maybe late, maybe out
  of order, and retries while we don't answer 2xx:
  - **Store first, answer second.** The endpoint does no provider calls and no domain work: it
    verifies, translates and stores the event as a job in the outbox, then answers. It answers
    2xx only once the job is stored, so a crash before that makes the
    provider deliver again.
  - **Status codes tell the provider what to do.** 2xx: stored, or not ours (dropped on
    purpose). 401: bad signature, logged and kept on the webhook; retrying won't help. 5xx: we
    couldn't store it (the database is down), so the provider retries.
  - **Duplicates are stored once.** `eventId` is the job's deduplication key; a redelivery finds it.
  - **Order doesn't matter.** An event is a reason to look, not the truth: the observer reads the
    VM with `state()` before deciding, so a late `paused` after a `resumed`, or a missed event
    in between, can't make sbx record the wrong state. The rule then works only from that read
    and the sandbox's revision, like every observation.
  - **Replays are refused.** Where the provider signs a timestamp, deliveries older than a few
    minutes fail the check.
  - **What still gets lost** (sbx down longer than the provider retries) is found by the
    hourly reconcile.
- **Boat's pause waits for `archived`.** The pause workflow sends the stop, then waits durably
  for the event (the Workflow's `waitForEvent`, which the observer's `sendEvent` ends), with a
  deadline after which one state read decides. A resume never goes out while Boat is still archiving.
- **Secrets:** each webhook's signing secret lives in Infisical next to its connection's key. sbx
  chooses E2B's when it registers the webhook; Boat shows its own once, at creation, so a lost
  one means rotating it (`rotateWebhookSigningSecret`). Boat allows 10 endpoints per account.
- **Local development** needs the server reachable from the provider, the same tunnel that
  sandboxes need to call back (see "Local development").
- **Events can be missed** (sbx down longer than the provider retries, an endpoint
  misconfigured, an incident at the provider). The `SandboxReconcile` job (`SandboxJobs.ts`, Jobs) is the
  safety net: at start and every hour it reads each sandbox's VM with `state()` and passes it
  through the same rule as an event, and destroys VMs with the `sbx` label that no sandbox
  points at.
- **Webhooks (built 2026-11-25).** A feature of its own (`webhook/`, `/api/webhooks`), one per
  connection (`webhooks.connection_id`, a foreign key: a connection with a webhook can't be
  removed, so its webhook is removed first). In the web app it is part of the connection form
  (Settings → Connections).

  ```
  GET    /api/webhooks/endpoint?connectionId=   the URL to register at the provider (Boat), before
                                                anything is added
  POST   /api/webhooks {connectionId}           E2B: adds it and starts registering
  POST   /api/webhooks {connectionId, signingSecret}
                                                Boat: the operator registered the URL and pastes
                                                Boat's whsec_…; added registered, no workflow
  DELETE /api/webhooks/:id                      starts removing (status removing)
        │  one transaction: the row's status + operation_id, and the workflow's message
        ▼
  WebhookOperation workflow (keyed by the operation id; each step safe to run again)
    register:  PrepareSigningSecret         /<organization id>/<webhook id>, once
               RegisterProviderWebhook      create it at the provider, signed with that secret
               RemoveLeakedProviderWebhooks delete every other one whose URL is ours (a crashed
                                            run's), keeping the new one
               RecordRegistered             row registered + external_id
           or  RecordRegistrationFailed     not_registered with the error; the secret goes
    remove:    RemoveProviderWebhook    delete the recorded one and every one whose URL is ours
               RecordRemoved            secrets, then the row
           or  RecordRemovalFailed      row back as it was, with the error
    PrepareSigningSecret and the Record… steps hold the webhook's row and change nothing once
    another operation took over or a removal deleted it.
  ```

  - Nothing calls a provider inside a request or a database transaction. A request records what it
    wants and enqueues the workflow's job in the same transaction (`Outbox.withTransaction`),
    so a crash leaves both or neither; a second request while one runs answers `WebhookBusy` (409).
  - No provider makes registering idempotent, so sbx finds what it registered by URL. The endpoint
    URL names the connection, which has at most one webhook
    (`<SBX_API_URL>/api/webhooks/connections/<connection id>/events`, `BETTER_AUTH_URL` when
    unset), so it is known once the connection exists: the connection form shows it when the
    webhook is switched on and adds nothing until Save. After registering, sbx deletes every other webhook at that
    URL, so one a crashed run created goes too.
  - A manual webhook's signing secret is replaced in place (`PUT /api/webhooks/<id>/signing-secret`),
    like a connection's key: the secret store's value, the receiver's cached copy and the recorded
    refusal, which was checked against the old secret. sbx can't ask the provider whether a secret
    is right, so the next delivery tells. An automatic webhook's secret is sbx's own, so a new one,
    or a failed registration, means removing the webhook and adding it again. The URL stays the same.
  - Each provider says how its webhook is set up (`webhookSetupOf` in `makeProviderClient.ts`):
    `automatic` (its client offers `webhooks.registration`), `manual` or `unsupported`.

- **Provider events (built 2026-11-24).** How one event travels:

  ```
  provider ──POST /api/webhooks/connections/<connection id>/events
     │        (no session: the signature over the raw body authenticates it)
     ▼
  WebhookHandlers.receiveWebhookEvent ─▶ WebhookEvents.receiveEvent
     │
     ├─ the webhook's signing secret (secret store, cached ten minutes)
     │     └─ ProviderClient.webhooks.readEvent   E2B: e2b-signature, SHA-256(secret+body)
     │                                            Boat: x-ascii-signature, HMAC over
     │                                                  "<delivery>.<timestamp>.<body>", 5 min
     │        ─▶ TranslatedProviderEvent { eventId, sandboxId | null, externalId, state | gone }
     │           or none (an event sbx doesn't use, a VM without our label)  ─▶ 204
     │        rejected ─▶ webhooks.last_refused_at = now, last_refusal = why,
     │                    last_refusal_cause = signing_secret | connection | delivery
     │                    ─▶ 401 WebhookEventNotVerified
     │     webhooks.last_event_at = now
     │
     ├─ Sandbox.receiveProviderEvent: the connection's sandbox by sandboxId, or, with none,
     │  the one whose external_id is the VM's (no labels in the payload)?  none ─▶ 204
     │
     └─ outbox: SandboxObserve in sandbox-observation:<sandbox id>, key = webhook id + event id
           stored ─▶ 204        storing failed ─▶ 500, provider retries
                                   │
  a Workflow per job (one at a time per queue; Run in sandbox:<id>, Observe beside it)
                                   ▼
  SandboxObserver.observeProviderSandbox: read the row (revision r), then state(externalId) once
     │
     ├─ transient (an operation owns it): reached what it waits for, or failed/gone?
     │     └─ signalProvider: sendEvent to the instance running sandbox:<id>, its type
     │        sha256(operation id, target, external id) ─▶ the operation's waitForEvent
     │        (3 min timeout) ends
     │
     └─ otherwise applies Observed { externalId, observation } to the machine   (SandboxMachine.ts)
           running + paused/pausing ─▶ pause    (an operation that finds it paused)
           paused  + running/starting ─▶ resume (an operation that finds it running)
           running/paused + gone ─▶ provider_missing ─▶ failed
           anything else (failed, another VM) ─▶ unchanged
           history records the pause/resume/provider_missing, actor Provider { providerEventId }
           written at revision r; moved on ─▶ dropped

  SandboxJobs.reconcile (Maintenance's SandboxReconcile, every hour on the hour): SandboxObserve
  (no event id, key = run + sandbox) for every stable sandbox, the same path as an event, then
  labelledSandboxes per connection ─▶ for VMs whose sandbox points elsewhere,
  SandboxDestroyLeaks in that sandbox's queue (in Run's turn); for VMs whose sandbox this
  organization recorded and deleted, destroyLeaks
  ```

  - **Finding the sandbox.** E2B's payload carries the sandbox's metadata, so the `sbx` label;
    Boat's carries only the VM's id and name, so a Boat VM is also named `sbx: <sandbox id>`.
    A payload without labels (a Boat VM made before it was named, a provider whose events have
    none) gives a null `sandboxId`, and the endpoint finds the connection's sandbox whose
    `external_id` is the VM's (index on `connection_id, external_id`): no provider call, and a VM
    no sandbox points at is dropped. Decided 2026-11-24.
  - **Two queues per sandbox.** A `SandboxRun` waits for its operation, so an observation queued
    behind it would wait too and could never wake it; observations have their own queue
    (`sandbox-observation:<id>`), one at a time beside the operations'.
  - **History.** `sandbox_events.provider_event_id` marks a change a provider event led to.
  - **Replays.** Boat signs each attempt's timestamp (refused after 5 minutes). E2B signs only
    the event, whose timestamp a retry repeats, so an E2B event older than an hour is refused;
    a replay inside that is stored once (webhook and `eventId`) and only makes the observer look.
  - **What E2B doesn't send.** Killing a paused E2B VM sent no `killed` event in testing; the
    reconcile records it.
  - **Waiting.** `OperationInProgress.receivesEvents` (journaled, optional, so an older
    operation replays as polling) says whether the connection's webhook is registered. Then
    `WaitUntilRunning`/`WaitUntilPaused` become a read (`ReadBeforeAwaiting…`), then
    rounds of a `waitForEvent` of a minute (`Await…`) and a read (`ReadAfterAwaiting…`), three
    of them, or more while the start moves (`waitLimitOf`). The event's type (`providerSignalType` in `workflow/signals.ts`) names
    the operation, the target state and the VM, and a wait refuses to run in an instance that
    isn't its operation's, so an event about a VM a restart replaced, or meant for another
    operation, can't end the wait. Boat's pause only sends the stop now; the wait sees `archived`.
    Without a webhook, the same steps poll as before.
  - **Reconcile.** It destroys only VMs labelled with a sandbox this organization recorded, so
    VMs of another install sharing the provider account (or labels that aren't sandbox ids)
    are left alone. For a sandbox that still exists it doesn't destroy anything itself: it enqueues
    `SandboxDestroyLeaks` in the sandbox's queue, which takes the same turn as `Run`, reads the row again
    and skips a sandbox in an operation (`SandboxJobs.destroySandboxLeaks`), so an operation admitted
    meanwhile never loses the VM it is making. One sandbox's failure doesn't stop the others.

- **Before webhooks and the reconcile existed,** a VM changed or removed at the provider is found
  on the sandbox's next action: the operation reads the VM first and records what it found
  (`failed`, "The provider sandbox is gone"), and a restart replaces it. A command that is
  already done (Resume on a `running` sandbox) starts no operation and reads nothing, so the
  change stays unnoticed until the next real operation. Decided 2026-11-22.

## Jobs

Today these are threads and timers inside sbx-control (keeper, template scheduler,
Infisical poll, update watch, connectors' loops, one-off threads). In the rewrite (decided
2026-11-22, built 2026-12-14):

- **Triggered jobs: a Postgres outbox, run by Cloudflare Workflows.** A request writes its
  change and the job that follows from it in one transaction; a Workflow instance runs the job,
  one durable step per activity, and resumes at the step where it stopped.
- **Recurring jobs: one Cron Trigger every minute**, which starts a `Maintenance` Workflow for
  the jobs due that minute (`cron.ts`).
- No queue library, no Effect Cluster, nothing long-lived in the server: it runs in workerd as a
  Cloudflare Worker, locally in Miniflare (`deploy/cloudflare/dev.ts`, what `bun run dev` runs).

### Where jobs run

```
deploy/cloudflare/ingress/worker.ts   Cloudflare glue only: bindings, WebSocketPair, Workflow
   │                                  steps and instances, adapted to the server's interfaces
   ▼
apps/server/src/worker.ts   fetch ─▶ workerHttp.ts (the API's router, or a preview host's)
                            scheduled ─▶ dispatch, then Maintenance for the minute's due jobs
                            runOperation ─▶ workerJobs.runJob (the Operations Workflow)
                            runScheduled ─▶ workerJobs.runMaintenance (the Maintenance Workflow)
```

`ingress/worker.ts` holds no domain logic: what to dispatch, when, what a Workflow's status
means, step retries and timeouts, the event type a wait listens for and every scheduled job are
the server's. The Worker's variables are one list, `ingress/bindings.ts`, which
`tools/env-checks` compares with every `Config` the server reads.

**Isolate and invocation.** A Worker isolate serves many requests, but workerd ties a socket to
the request that opened it, so sbx follows Cloudflare's guidance for Postgres from Workers (as
behind Hyperdrive: a client per request, never shared) and Maple's shape:

```
isolate (built once, on its first invocation; one shared Layer.MemoMap)
  ServerConfig, Auth's options, the API's and the previews' routers,
  Connection / ServiceAccount client caches and their circuit breakers,
  SecretStore's token, the preview endpoint cache, GitHubApp's tokens
  │  invocations that arrive during the build each build their own; the first to
  │  finish is kept, the others close theirs, and a failed build keeps nothing
  ▼
invocation (an HTTP request, a scheduled tick, a Workflow run)
  InvocationDatabase: Effect's Postgres client and Better Auth's node-postgres pool,
  each up to 5 connections, opened by the first statement (no probe), connect timeout 10 s
  on the driver, prepare: false; closed when the invocation ends, refused after it
  (InvocationDatabaseClosed)
  a request's work after its response (AfterResponse), in waitUntil: each piece with the
  request's context, 20 s at most, a failure logged; dispatch doesn't wait for it
  │
data center (Cloudflare's Cache API, shared by its isolates; EdgeCache)
  answers that hold no credential, for seconds: a preview's route, its port's readiness,
  a member's membership, when a sandbox's use was last written
```

The isolate's caches share only finished answers (`cache/settledCache.ts`): workerd cancels an
invocation that waits on work another invocation started ("your Worker's code had hung"), and a
lookup runs on its own invocation's database connections. So a miss runs the caller's own lookup,
misses at the same time each look up, and the last to finish stays. Effect's `Cache` and
`Effect.cached*` would let a second invocation join the first one's lookup, so
`sbx/no-shared-lookups` keeps them out of `apps/server`, and Effect's `Semaphore` with them: a
cancelled invocation never gives its permit back. The same holds for the isolate's build.

`Database` and `Auth` are built once and hold no socket: each statement and transaction runs
on a connection of the current invocation's pool (`database/InvocationDatabase.ts`), and Better
Auth is made once per invocation's pool (a `WeakMap`). An upgrade answers its request with a
`WebSocketPair` at once; the SSH relay and preview WebSockets keep running on that request's
connections (`http/webSockets.ts`).

**The outbox** (`outbox/`, table `outbox`):

```
request or step ─ one transaction ┬ the change (sandboxes + sandbox_events, a webhook's status…)
                                  └ Outbox.enqueue(job, { queue, deduplicationKey, payload })
                                      pg_advisory_xact_lock(queue): writers to one queue in
                                      commit order; (queue, kind, deduplication key) unique
                                      after commit: OutboxListener.jobsEnqueued
                                  │
dispatch (after the request; after the step, as a step of its own; every minute's tick)
   Outbox.claim: the first uncompleted job of each queue, not started, due (available_at),
     lease expired; FOR UPDATE SKIP LOCKED; attempts + 1, claimed_by, 2 minute lease
   ─▶ Operations.create(instance id, { jobId, claimedBy, attempt })
        instance id: the job's own id, or what its kind names (SandboxRun: the operation id),
        "-attempt-<n>" from the second attempt, "-retry-<n>" for a dead letter's retry
   Outbox.inspect: started jobs, once per lease: errored ─▶ restart from Finish (or the start);
     terminated ─▶ a failed attempt
                                  │
Operations Workflow (workerJobs.runJob)
   Start    Outbox.start(claim): started_at; none when a newer claim owns the job ─▶ ends
   body     the kind's steps (run*Operation, or one step named after an event job's kind)
   Finish   one transaction, every write matching (id, claimed_by, attempts):
              done ─▶ completed_at (and a retried dead letter goes)
              failed, attempts < max ─▶ released: available_at = now + backoff
              failed, last attempt ─▶ completed_at + a dead letter (run_job)
   Dispatch the next job of its queue
```

| Constant               | Value                                                      | Where               |
| ---------------------- | ---------------------------------------------------------- | ------------------- |
| `MAX_ATTEMPTS`         | 5 attempts, then a dead letter (`SBX_OUTBOX_MAX_ATTEMPTS`) | `outbox/Outbox.ts`  |
| `RETRY_BASE`           | 30 s, doubled per attempt (`SBX_OUTBOX_RETRY_BASE`)        | `outbox/Outbox.ts`  |
| `RETRY_CAP`            | 10 min (backoffs 30 s, 1, 2, 4 min)                        | `outbox/Outbox.ts`  |
| claim lease            | 2 min                                                      | `Outbox.claim`      |
| `STEP_RETRIES`         | 3, after 10, 20, 40 s (defects)                            | `workflow/steps.ts` |
| `STEP_TIMEOUT_MINUTES` | 40 min an attempt, unless the step says                    | `workflow/steps.ts` |
| `DISPATCH_BATCH`       | 10 claims and 10 inspections                               | `worker.ts`         |
| retention              | completed jobs kept 7 days                                 | `Outbox.prune`      |

The two variables override the attempts and the first backoff, so a local run parks a failing job
in about three minutes instead of half an hour (`SBX_OUTBOX_MAX_ATTEMPTS=2`,
`SBX_OUTBOX_RETRY_BASE="1 second"`): each attempt still spends its step's own retries (about 70
seconds), and the attempt after a backoff starts at the next minute's tick. Production leaves them
unset.

Locally, a Worker that reloads (an edit to the server) while a step runs leaves that Workflow
instance `running` in Miniflare for good, and its queue waits behind it; deployed Workflows resume
such an instance. Wipe `deploy/cloudflare/.wrangler` and the stuck job's row, or don't edit the
server while a job runs.

- **Fencing.** Each claim counts an attempt and every write that finishes or releases it
  matches on `(id, claimed_by, attempts)` (as Maple's notification outbox does), so an attempt
  whose lease expired before it started, and was claimed again, can neither start nor complete
  the newer one. Operations keep their own fence besides (`operation_id`, the machine).
- **Retries.** A step's defect is retried three times by Cloudflare; a typed failure is the
  step's value. A body that still fails fails the attempt, which runs again, as a new Workflow
  instance from the first step, after its backoff, so every step must be safe to run again (see
  Sandbox domain). The queue waits meanwhile: its later jobs don't overtake a failing one.
- **Dispatch** happens when a job is likely due: after a request that enqueued something
  (a request-scoped `OutboxListener` set after commit), as a `<step>: dispatch` step after a
  step that enqueued, as `Dispatch` after a job, and every minute, which also delivers a claim
  whose Workflow never started.
- **A queue is the caller's decision**: `sandbox:<id>` (`SandboxRun`, `SandboxDestroyLeaks`,
  so a cleanup takes an operation's turn), `sandbox-observation:<id>` (`SandboxObserve`),
  `sandbox-application:<id>` (`SandboxApplication`, so no operation waits for the app),
  `tunnel:<id>` (`TunnelClose`, so a close that keeps failing holds up no operation),
  `billing:<organization id>` (`BillingSync`), `installation:<id>`, `repository:<id>`,
  `user:<id>` (`GitHubApply`), `image:<id>`, `webhook:<id>`, `service-resource:<id>`,
  `dead-letter:<id>` (`DeadLetterRetry`), `agent-controller:<agent account id>`
  (`AgentControllerSync`), `organization-deletion:<organization id>` (`OrganizationDeletion`).
- **Parked jobs** become dead letters (`run_job`, see "Dead letters"), and their queue moves on.
  An `ImageOperation` is the exception (`workerJobs.giveUpJob`): its image records `failed` with
  the reason instead, so the row doesn't say `building` with nothing building it, and the person
  builds it again from there.
  A GitHub delivery has no organization to park it for, so it is logged and dropped; the hourly
  `GitHubReconcile` sends every installation's queue the same message.
- Why Workflows: Effect's Cloudflare cluster (`@effect/platform-cloudflare`) was experimental and
  left `MessageStorage` out of scope, so an outbox was needed anyway; Cloudflare Workflows are
  generally available, and the open-source Effect apps on Cloudflare closest to ours (Executor,
  Maple) run a Postgres outbox into Workflows. What we gave up, the per-sandbox mailbox, is the
  queue: one job at a time per `sandbox:<id>`.

**Deploying while jobs are in flight.** A Workflow replays its steps' journaled results with the
code it runs now, so a change to a step's name, success or error schema breaks an instance in
flight: let operations finish (no sandbox in a transient state, no started job in `outbox`)
before deploying such a change. The migration that adds the outbox drops Effect Cluster's tables
(`cluster_messages`, `cluster_replies`, …; everything named `cluster_%`) without carrying their
messages over, so deploy it with no operation in flight; an operation it interrupted is found by
the hourly reconcile, and its sandbox can be acted on again.

**Recurring** (`cron.ts`, UTC; each a step of the minute's `Maintenance` Workflow, whose
instance is `maintenance-<minute>`, so a repeated tick starts none):

| Job                          | When          | Does                                                                                    | Was                                     |
| ---------------------------- | ------------- | --------------------------------------------------------------------------------------- | --------------------------------------- |
| `SandboxIdlePause`           | every minute  | pause sandboxes past their TTL; no Workflow when none is                                | ClusterCron `SandboxIdlePause`          |
| `SandboxReconcile`           | `0 * * * *`   | `SandboxObserve` per stable sandbox, leaks destroyed                                    | ClusterCron `SandboxReconcile`          |
| `OutboxRetention`            | `0 * * * *`   | completed jobs older than 7 days deleted                                                | ClusterCron `OperationJournalRetention` |
| `GitHubReconcile`            | `30 * * * *`  | `GitHubApply` to every installation's queue                                             | ClusterCron `GitHubReconcile`           |
| `BillingReconcile`           | `*/5 * * * *` | `BillingSync` per organization, a twelfth of them each run                              | ClusterCron `BillingReconcile`          |
| `AgentControllerReconcile`   | `15 * * * *`  | `AgentControllerSync` per active agent account                                          | (new: controllers on Cloudflare)        |
| `BaseImageRebuild`           | `0 2 * * *`   | base images built from older steps than the code's built again                          | (new)                                   |
| `TemplateRefresh`            | `0 3 * * *`   | templates behind their default branch built again                                       | ClusterCron `TemplateRefresh`           |
| `TunnelIdleClose`            | `5 * * * *`   | `TunnelClose` per paused sandbox unused 12 hours; leaks removed                         | (new)                                   |
| `AgentSessionCleanup`        | `20 * * * *`  | agent sessions' sandboxes paused or failed for 3 days deleted                           | (new)                                   |
| `OrganizationDeletionResume` | every minute  | an `OrganizationDeletion` pass per organization being deleted; no Workflow when none is | (new)                                   |
| (the tick itself)            | every minute  | dispatch: claims whose Workflow never started are delivered again                       | `resumeSuspendedOperations`             |

Jobs not built yet, from the plan: `sandbox.cleanup` (hourly, delete people's sandboxes paused too
long; agent sessions' are `AgentSessionCleanup`), `catalog.reconcile`, `secrets.poll`, `system.update_check`, `events.prune`.

**Triggered by something happening**

| Job                                     | Trigger                                                                                |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| `sandbox.prepare`                       | create: clone, attach catalog resources, write env/secrets, run setup, start processes |
| `sandbox.resume`                        | a preview request or `sbx open` hits a paused sandbox (must start within ms: NOTIFY)   |
| `sandbox.pause` / `sandbox.delete`      | idle timeout reached, user action, PR closed                                           |
| `sandbox.deliver_env`                   | a variable or secret changed (also Infisical's webhook)                                |
| `sandbox.provider_event`                | a provider's webhook, translated by its client: record it or finish a wait             |
| `template.build`                        | recipe changed, push to default branch, extension or catalog layer changed             |
| `github.pr_preview`                     | PR opened/updated/closed: create, move or delete its sandbox, comment its previews     |
| `github.recipe_pr`                      | an agent asks sbx to open the recipe as a draft PR                                     |
| `catalog.provision` / `catalog.release` | per sandbox: create or remove its DB branch, key, namespace…                           |
| `agent.dispatch`                        | a vendor's runner asks for a session's sandbox: spawn, pause or delete                 |
| `endpoints.deliver`                     | an endpoint grant changed: new certs/config to running sandboxes                       |
| `system.update` / `system.backup`       | operator clicks update / backup (handed to the updater)                                |

### Deploying to Cloudflare

The infrastructure is code, in `deploy/cloudflare/alchemy.run.ts` (Alchemy 2), run only at deploy
time: nothing of Alchemy is in the Worker's bundle, which `build.ts` makes as for local
development. Each stage's hostnames are in `stages.ts`; the Worker's variables and secrets are the
names of `ingress/bindings.ts` that the deployment's environment sets. How to deploy, and the
credentials, are in `deploy/cloudflare/README.md`.

```
 browser ── https://staging.getsbx.com ── route staging.getsbx.com/*
                       ▼
        Worker sbx-<stage>-web-app (ingress/webApp.ts, small: starts at once)
          │  a page, /assets/* ─▶ ASSETS (apps/web/dist)
          └─ /api/*, /health ── service binding SERVER ──┐
 browser ── https://<label>.sbxstaging.uk ── route *.sbxstaging.uk/*
                       (proxied wildcard record, Universal SSL)
                                                         ▼
                              Worker sbx-<stage> (ingress/worker.ts, every request first)
                               │  every path ─▶ the server (workerHttp.ts)
                               │
          Cron Trigger * * * * * ─▶ scheduled ─▶ OPERATIONS, MAINTENANCE (Cloudflare Workflows,
                               │                 classes Operations and Maintenance in the Worker)
                               ▼
                         HYPERDRIVE (pool near the origin, caching off)
                               │ TLS
                               ▼
                         Postgres (SBX_DATABASE_URL) ◀── migrations, run directly before a deploy
```

The web app's files have a Worker of their own (2026-12-30), since the server's takes about half a
second to load when it isn't running, and every page waited for it.

The stage gives `BETTER_AUTH_URL` and `SBX_PREVIEW_URL`. Previews are on a zone of their own
(`sbxstaging.uk` for staging, `onsbx.dev` for production), not under the app's, since a preview mustn't share a parent domain with the web app
(see "Addresses"); a custom domain takes no wildcard, hence the route. Each stage's previews are one
level below its zone's apex (`<label>.onsbx.dev`), which Universal SSL covers; a stage whose previews sit
deeper gets an advanced certificate from the stack, a paid add-on (Advanced Certificate Manager). The preview domains go on the Public Suffix List later, so browsers keep
previews apart from each other too. Hyperdrive pools connections to the origin in transaction mode; the server
still opens a client per invocation, so nothing of it depends on a session.

Staging deploys from GitHub Actions: every push to `main` runs the checks, and once they pass, the
`staging` environment migrates the database and runs Alchemy, if the revision is still `main`'s head
(checks can finish out of order). One deployment runs at a time; a newer push waits behind it.

Every variable a deployment, the Worker or local development reads lives in sbx's Infisical
project, so GitHub and laptops hold none (decided 2026-12-15): one environment per stage, which the
deploy job reads through GitHub's OIDC token, and `dev`, which `bun run dev` and `bun run infra:up`
read with Infisical's CLI, falling back to `apps/server/.env` and the local Infisical without a
login.

```
push to main ─▶ check ─▶ deploy-staging (environment staging, one at a time)
                           ├─ still main's head? no ─▶ skip
                           ├─ staging's variables ─▶ Infisical (OIDC)
                           ├─ migrate ─────────────▶ Postgres, directly (SBX_DATABASE_URL)
                           ├─ alchemy deploy ──────▶ Worker, Workflows, DNS; Hyperdrive looked up
                           └─ /health, /api/auth/ok, /sign-in
```

The public site and the docs share `getsbx.com` as two Workers (decided 2026-12-20). The landing
site (`apps/site`, Worker `sbx-site`) has the hostname as a custom domain; the docs (`apps/docs`,
Fumadocs on TanStack Start, Worker `sbx-docs`) take a few paths as routes, which Cloudflare runs
before the custom domain. Both are static files, deployed by Cloudflare's Workers Builds. The docs
are a subpage, not a subdomain, so search engines count them as getsbx.com's.

```
 browser ── https://getsbx.com/… ──┬─ /docs, /docs/*, /docs.md, /__tsr/* (routes)
                                   │      ▼
                                   │   Worker sbx-docs ─▶ ASSETS (apps/docs/.output/public):
                                   │      pages, search index, llms.txt, sitemap.xml, a .md per page;
                                   │      /__tsr/ holds the data TanStack Start loads between pages
                                   └─ everything else (custom domain)
                                          ▼
                                       Worker sbx-site ─▶ ASSETS (apps/site/dist), /ingest/* ─▶ PostHog
```

### Connections per organization

Built 2026-11-22; the first of the three plans here. The server used to read one key per
provider from `apps/server/.env`, shared by every organization. Now each organization adds its
own connections, each with its own key:

```
 providers (one row per provider,                connections (one row per organization and provider)
   shared by every organization)                 ┌───────────────────────────────────────────────┐
 ┌──────────────────────────────────┐            │ id  connection_…       organization_id        │
 │ id  e2b|boat|daytona|modal        │◀───────────│ provider_id                                   │
 │ name, self_hostable, key_parts    │            │ api_url  (a self-hosted install, or empty)    │
 │ enabled                           │            │ key_status   unchecked | accepted | rejected  │
 │ ...timestamps                     │            │ ...timestamps                                 │
 └──────────────────────────────────┘            └───────────────────────────────────────────────┘
                                                   unique (organization_id, provider_id)
                                                          ▲
                                                          │ sandboxes (connection_id, external_id)
                                    key: Infisical /<organization id>, named <connection id>
```

- `providers` lists the providers sbx can talk to, seeded by migration (each one needs
  its client in `connection/provider/`, so a person never adds one). It has no `organization_id`, and is
  exempt in `tools/schema-checks/organization-scope.test.ts` for that reason. `enabled` lets an
  operator stop offering a provider to every organization. Its id is the `ProviderId`
  literal, so code still matches on it exhaustively.
- An organization can connect several providers (E2B, Boat, Daytona, Modal, Instabox, Superserve, Sprites, Beam), one connection each.
- The key never touches Postgres: saving it first checks it with one cheap call (listing the
  organization's VMs), then writes it to Infisical through `SecretStore`. A key the provider
  refuses is not saved (`ConnectionKeyRejected`, with the provider's reason), so a wrong key never
  replaces one that works; when the provider can't be asked, the key is saved as `unchecked`.
- Infisical is in the server: `SecretStore` (`apps/server/src/secret/`) with its Infisical
  implementation (built 2026-11-22). Since 2026-12-04 it calls Infisical with distilled's SDK
  (`@distilled.cloud/infisical`, imported only under `secret/`) instead of a hand-written `HttpApi`
  description, and pipes every call through the shared call layer (`external/calls.ts`), as
  provider and service clients do: a deadline of a minute, and one circuit, "Secret store", keyed
  by the instance's URL (`SBX_INFISICAL_URL`). It logs in once (Universal Auth), keeps the access
  token until a minute before it expires and passes it to each call as the SDK's `Credentials`; the
  login is a call of its own, so a signed call never waits on the login's circuit probe or the other
  way round. A failure is an `InfisicalError` with a `failure` (`not-found`, `unauthorized`,
  `rejected`, …), `retryable` and Infisical's message. An `unauthorized` answer is about sbx's own
  identity, so it marks no key rejected. The SDK types a secret's value as a plain string;
  `SecretStore` takes and returns it `Redacted`.

  ```
   Connection, ServiceAccount, Webhook, Auth, …
        │ get · create · update · put · delete · createFolder · listNames · check
        ▼
   SecretStore (secret/SecretStore.ts)
        │ each call: the access token, then the call signed with it
        ├─ loginWithUniversalAuth ─── cached until a minute before it expires
        │      │ externalCalls("login")
        │      ▼
        └─ getSecretByNameV4, createSecretV4, … with Credentials { apiKey: token, apiBaseUrl }
               │ externalCalls(operation)
               ▼
   externalCalls (external/calls.ts)
        distilled's errors      → InfisicalError { failure, retryable, message }
        no answer in a minute   → timeout, retryable
        circuit "Secret store",
          key SBX_INFISICAL_URL → circuit-open, retryable, while Infisical is down
               │
               ▼
   @distilled.cloud/infisical ── HTTP ──▶ Infisical (SBX_INFISICAL_URL)
  ```

- `sandboxes.connection_id` points at the connection; the provider is the connection's, read
  through it (the provider client knows its own `providerId`).
  No backfill: the migration needs an empty `sandboxes` table, so local sandboxes are deleted
  before it runs.
- `Connection.clientFor(connectionId)` reads the row and the key and reuses the client for ten
  minutes (a settled cache; replacing or removing a key drops it at once). A connection whose
  key is gone answers `ConnectionUnavailable`, as before: an operation records `failed`, and a
  delete suspends until the key is back.
- The `.env` keys (`E2B_CLOUD_API_KEY`, `E2B_DOMAIN`, `BOAT_API_KEY`, `BOAT_API_BASE`) are gone;
  an operator adds those keys to an organization through the app. The in-process memory
  provider is gone; a fake for tests will mock one of the real provider clients instead.
- API, web and CLI: list connections, add one with its key, replace or check the key, remove one
  (refused while a sandbox uses it).
- Web: Settings → Connections, in a settings dialog built from shadcn's `sidebar-13` block (a
  sidebar in a dialog; `src/settings/`), open while the URL has `?settings=connections`, from the
  user menu or the Sandboxes card's "No connection yet" alert. The section (`src/connections/`) uses
  the same pieces as the People card:
  - a `Table`, one row per connection: provider, one status `Badge` (the worst of: key refused,
    provider not responding, webhook failing, key not checked; else Connected) and Manage. A
    webhook is failing when it isn't registered, its last change failed, or sbx refused its last
    delivery and accepted none since (a wrong signing secret looks like a silent provider, and
    each operation then waits for its event until the deadline). The refusal's cause says what
    fixes it, and the form says that: a new signing secret only when the signature failed (the
    provider client names the check that failed) or sbx holds none; the key when the connection's
    client couldn't be built; nothing in sbx for a delivery that was too old. A sandbox's History
    sheet shows its connection's problem too, since a refused delivery can't say which sandbox it
    was about.
  - One form adds a connection and manages it (`connection-dialog.tsx`, a `Dialog` with a TanStack
    Form), so there is no other dialog for a key or a webhook:

    ```
    ┌ Add Daytona / Daytona ──────────────────┐
    │ [only when something is wrong]          │
    │ API key        [ Saved               ]  │  one input per key part; empty keeps the key
    │ ─────────────────────────────────────── │
    │ Webhook                           [on]  │  hidden where the provider has none
    │ URL            https://…/events  [copy] │  manual setup only, once the connection exists
    │ Signing secret [ Saved               ]  │  manual setup only; empty keeps the secret
    │ Remove                  Cancel  Save    │
    └─────────────────────────────────────────┘
    ```

    The switch starts on where sbx registers the webhook (`automatic`). Where the operator does
    (`manual`), Connect with the switch on keeps the form open on the new connection, which now
    shows the URL to register and takes the secret. Switching the webhook off removes it. A manual
    webhook's secret is replaced like the key (empty keeps it); a webhook whose registration failed
    is switched off, saved, and added again. A key the provider refuses keeps the form open on its
    error, with nothing saved. Remove checks that no sandbox or dead letter points at the
    connection, then takes the webhook away, then the connection, after the shared confirm dialog.

  - Add connection: a `DropdownMenu` of the offered providers the organization has no connection for
    yet, opening that form. The fields' rules are Schemas in `@sbx/contract` (`ApiKey`,
    `ApiKeyPart`, `WebhookSigningSecret`).
  - No connections yet: `Empty`, with Add connection as its action.
- Only admins and owners add, re-key, check and remove connections and their webhooks; every
  member sees them ("Organization roles").
- **Connection settings (2026-12-22).** A connection carries settings besides its key, as a
  service account does, for a provider whose key alone doesn't say where sandboxes go (a token that
  reaches several teams). `providers.connection_settings` lists them with the same definitions as
  `services.account_settings` (`AccountSettingDefinition` in the contract's `key/fields.ts`: fixed,
  listed or entered), `connections.settings` holds the values by name, checked against those
  definitions (`invalidSettingOf` in `secret/keys.ts`, shared with service accounts) and fixed once
  the connection is added. The client is built with them (`ProviderConnection.settings`), so its
  `checkKey` and every call use them; a provider with settings offers `accountSettings`
  (`detect`, `settingChoices`) on a client built from a key not yet saved. A refusal about a
  setting names it (`ProviderError.setting` → `ConnectionSettingInvalid`).

  ```
   connection form               API (/api/connections)                     provider client
   key typed ──────────▶ POST /providers/:providerId/detect { key } ──▶ accountSettings.detect
             ◀────────── settings it reveals (prefilled)                 (checkKey where none)
   each listed setting ▶ POST /providers/:providerId/setting-choices ─▶ accountSettings.settingChoices
             ◀────────── choices for its picker
   Connect ────────────▶ POST / { providerId, key, apiUrl, settings }
                           invalidSettingOf(connection_settings) ──▶ checkKey (with settings)
                           row (settings) → key in the secret store
  ```

### Daytona

Built 2026-11-24. A provider like the others: a folder under `connection/provider/` on distilled's
`@distilled.cloud/daytona` (Daytona's REST API), a case in `makeProviderClient.ts`, a `Providers`
literal and a migration row. Daytona can be self-hosted, so its row has `self_hostable` and the
client calls the connection's API URL when it has one.

```
 SandboxOperation ──▶ Connection.clientFor ──▶ makeProviderClient(providerId)
                                                  │
              ┌──────────────┬────────────────────┼──────────────────────────┐
              ▼              ▼                    ▼                          │
         E2bClient      BoatClient         DaytonaClient                    │
                                           api_url ?? app.daytona.io/api    │
              └──────── providerCalls: context, errors, deadline, circuit ──┘

 DaytonaClient                              Daytona
   create(sandbox, operation) ── POST /sandbox  name = operation id, label sbx = sandbox id
                                 409 "already exists" ─▶ GET /sandbox/<operation id>
   pause(id)                  ── POST /sandbox/<id>/stop      (stopped: disk kept, not memory)
   resume(id)                 ── POST /sandbox/<id>/start   (same id; 409 mid-change is retried)
   destroyLeaks(sandbox)      ── GET /sandbox?labels={"sbx": sandbox}  (lags ~2 s behind a create)
```

- Daytona pauses by stopping: the sandbox keeps its disk, not its memory. Daytona's own pause keeps
  memory, but only VM sandboxes have it and a new sandbox is a container. It stops a sandbox after
  a day without activity (`autoStopInterval`), which reads as `paused`, like Boat's TTL: a backstop,
  since sbx pauses a sandbox unused for its own TTL first (Previews, "Pausing an unused sandbox").
- A create names the sandbox after its operation id. Daytona refuses a second sandbox with a name
  in use, so a retried create finds the first one: Daytona's list lags a new sandbox by a couple of
  seconds, so `destroyLeaks` alone couldn't be relied on right after a create. The sandbox's id, not
  the operation's, would clash on a restart with an old sandbox stuck in `error`.
- Resizing and snapshotting happen to started and stopped sandboxes alike and leave them as they
  were, so they read as `starting`, and the operation's wait reads again until they are over. An
  event in one of them (or in `unknown`) is skipped.
- Daytona's events come through Svix: `svix-id`, `svix-timestamp` and `svix-signature` (`v1,` and a
  base64 HMAC-SHA256 over `<id>.<timestamp>.<body>`, keyed with the `whsec_` secret's bytes). They
  carry Daytona's sandbox id and its new state but no labels, so `readEvent` answers
  `sandboxId: null` and sbx finds the connection's sandbox by its external id. The operator adds the
  endpoint `<SBX_API_URL>/api/webhooks/connections/<connection id>/events` in Daytona's dashboard
  and pastes its secret into sbx.
- Daytona refuses a start, stop or delete while it changes the sandbox's state itself (an idle
  auto-stop takes a second or two) with `409 "Sandbox state change in progress"`; the client retries
  that call for up to 20 seconds. Boat accepts a resume mid-archive, so it needs nothing.
- Stopping a stopped sandbox answers 400 and deleting one that is being deleted answers 409; both
  count as done once the sandbox's state says so.

### Modal

Built 2026-11-24. A provider on distilled's `@distilled.cloud/modal`, which speaks Modal's gRPC API.
Its key has two parts, so a provider now says what a person enters as its key:

```
 providers.key_parts            web app (add / replace key)          API            ModalClient
 ┌──────────────────────┐       ┌──────────────────────┐
 │ e2b      {API key}   │──────▶│ one input per part   │── parts joined ──▶ { key } ──▶ split on ":"
 │ modal    {Token ID,  │       │ Token ID     [·····] │   by ":"           one field     tokenId
 │           Token      │       │ Token secret [·····] │   (KEY_PART_                     tokenSecret
 │           secret}    │       └──────────────────────┘    SEPARATOR)       (not two parts:
 └──────────────────────┘                                                     unauthorized, Modal
                                                                              isn't asked)
 ModalClient ── gRPC frames over the connection's fetch ──▶ api.modal.com (its proxy bridges to gRPC)
   create  ── AppGetOrCreate "sbx" ─▶ SandboxCreate  image = the connection's built image,
                             name = <sandbox id>-<operation id's suffix>, tag sbx = sandbox id,
                             sleep infinity, 24 h
              "name in use" ─▶ SandboxGetFromName (the sandbox this operation's first try started)
   state   ── SandboxWait timeout 0: running; ended with a snapshot tag = paused; else gone
```

- The API keeps one `key`. `ProviderDetails` and `ConnectionDetails` carry `keyParts`, so the
  connection form shows one labelled input per part and joins them with `KEY_PART_SEPARATOR`
  (`:`); each part is checked to hold neither spaces nor the separator. The web app never names a
  provider (`tools/vendor-checks`).
- Modal creates in an App named `sbx`, made on first use, from the connection's image, running
  `sleep infinity` for up to 24 hours (Modal's longest).
- Each create and resume names the Modal sandbox it starts after the sbx sandbox and the operation:
  `<sandbox id>-<operation id without its prefix>` (`startedSandboxName`; both ids in full are longer than
  Modal's 64 characters). Modal refuses a second running sandbox with a name in use, so a retried
  create or resume finds the one its first try started. As for Daytona, a later operation never
  adopts an earlier one's sandbox: a create that failed and couldn't destroy its sandbox for ten
  minutes parks it as a dead letter, and a restart named after the sandbox alone would adopt that
  sandbox, which a person retrying the dead letter then destroys under the running sandbox:

```
 create  op-1 ─▶ sandbox-1-op1 never runs ─▶ destroy fails 10 min ─▶ dead letter (sb-1)
 restart op-2 ─▶ SandboxCreate sandbox-1-op2 ─▶ sb-2 (a new name, never "name in use" on sb-1)
              ─▶ RecordProvisioned(sb-2) ─▶ DestroyLeaks(keep sb-2) also tries sb-1
 retry the dead letter ─▶ destroy(sb-1): gone, or destroyed now; sb-2 is untouched
```

Skipping a dead letter whose VM a sandbox points at again would also have stopped the destroy,
but it would leave the restart running on a VM that never reached `running`, and a retry racing
the restart's create, before it records the VM, would still destroy it.

- Modal ends a sandbox after its 24 hours without a snapshot, so its state is lost; E2B and Boat
  pause theirs instead. sbx's pause after inactivity, when it comes, has to pause a Modal sandbox
  well before then.
- Modal can't pause in place. A pause is a memory snapshot, which ends the sandbox once it is taken;
  a resume restores the snapshot into a new sandbox, so the external id changes:

```
 running sb-A ──pause──▶ SandboxSnapshot ─▶ sn-X ─▶ tag sb-A  sbx-snapshot = sn-X
                         Modal ends sb-A once sn-X is taken; the operation waits until it reads paused
 state(sb-A): snapshot tag ─▶ pausing until sn-X is taken and sb-A has ended (its name is free),
                              then paused; failed when sn-X failed

 paused sb-A ──resume op-3──▶ SandboxRestore sn-X, name <sandbox id>-<op-3's suffix>
                         ─▶ sb-B (no tags) ─▶ tag sb-B  sbx = sandbox; returns sb-B
 SandboxOperation:       ResumeProviderSandbox ─▶ sb-B ≠ sb-A ─▶ RecordProvisioned(sb-B)
                         ─▶ DestroyLeaks(keep sb-B) ─▶ WaitUntilRunning(sb-B) ─▶ RecordSucceeded
 a resume run again after a crash: SandboxRestore answers "name in use" ─▶ sb-B, found by name
```

- `ProviderClient.resume` takes the operation id, as `create` does, and returns the id the provider
  sandbox runs under after resuming. E2B, Boat and Daytona return the id they were given; Modal
  returns the restored sandbox's, named after that operation. When it differs,
  the operation records it with `Provisioned`, which `resuming` now accepts as `creating` and
  `restarting` do (the sandbox model walks the new edge), and destroys every other running sandbox
  with the label (`recordStartedProviderSandbox` in `operation/runSandboxOperation.ts`, shared with create).
- The `ResumeProviderSandbox` step now journals the id instead of nothing, so deploy this with no
  sandbox in `resuming` or `restarting`.
- A pause tags the snapshot id as soon as Modal answers, so a pause run again after a crash finds
  it and leaves it to finish; it snapshots again only when that one failed. A crash between Modal's
  answer and the tag still loses the snapshot (Modal can't look one up by sandbox), and the pause
  fails with nothing to restore. A restored sandbox gets the label after it starts, so `destroyLeaks`
  lists the running sandboxes of the `sbx` App and destroys those labelled with the sbx sandbox or
  named after it (`<sandbox id>-…`).
- Modal has no call that deletes a memory snapshot: deleting a paused sandbox ends what it can and
  leaves the snapshot for Modal to expire.
- Transport: Modal's API takes gRPC frames over plain HTTP/1.1 `fetch` (its proxy bridges to gRPC),
  so the client uses the connection's `HttpClient`, under Bun and on Workers alike. distilled's
  `node:http2` transport also works under Bun; a Cloudflare Worker has no working `node:http2`, so
  there the HTTP/2 transport would be `grpc-transport-cloudflare-http2`. sbx's calls need neither.

### Circuit breaker per provider

Built 2026-11-22, after connections per organization. When a provider is down, every
operation on it used to spend its retries, wait and fail one by one, and keep calling a provider
that couldn't answer. A circuit breaker per provider endpoint notices the outage once and stops
the calls until the provider is back.

```
            failures trip it (consecutive)                 open time ends
 CLOSED ───────────────────────────────────────▶ OPEN ───────────────────────▶ HALF-OPEN
   ▲  calls run                                  calls fail fast:              one probe call
   │                                             ProviderError "circuit-open", runs
   │                                             retryable, retry after …         │
   └──────────────── probe succeeds ─────────────────────────────────────────────┘
                     probe fails ─▶ OPEN again (open time grows, capped)
```

- Built on Effect's `CircuitBreaker` (`effect/persistence/CircuitBreaker`), wrapped around
  every provider call in `providerCalls` (`connection/provider/ProviderError.ts`, over the call layer
  shared with services and the secret store in `external/calls.ts`), with the call's deadline inside
  it so it sees one outcome per call. It trips after 5 failures in a row; open time grows from
  30 seconds, doubling, capped at 5 minutes.
- One circuit per provider endpoint: a provider's own service (`e2b`, `boat`) is shared by every
  organization, so one outage opens the circuit for all of them; a connection with an API URL (a
  self-hosted install) has its own (`e2b:<api url>`), so one organization's unreachable install
  never stops E2B Cloud for everyone else.
- What trips it: only failures that say the provider is unwell (`unavailable`, `timeout`).
  `not-found` and `rejected` mean the provider answered (a success). `unauthorized` is about
  one organization's key: the circuit ignores it, and that connection's `key_status` becomes
  `rejected`, so a bad key in one organization never stops the others.
- Where its state lives: in the server's memory (Effect's `layerStoreMemory`). With one runner,
  that one state is shared by every organization. Once several runners exist, Effect's
  `layerStoreRedis` replaces it (one line in `Connection.layer`), so they share it too. It stays out
  of Postgres on purpose: every provider call reads its circuit, and a database call on that
  path costs more than the outage it guards against; circuit state is short-lived and fine to
  lose (a restart learns of an outage again after five failures).
- Operations while it is open: a call through an open circuit fails at once as a retryable
  `circuit-open` `ProviderError` with when to try again. A step that meets it waits that long and
  calls again, for up to 10 minutes, instead of spending its three quick retries; then it
  records `failed` ("e2b is unavailable; …"), except a delete, which keeps waiting. Once the
  open time is over, the next call is the probe.
- Requests while it is open: `GET /api/connections` reports the connection as unavailable, and a
  create on it answers a typed `ConnectionUnavailable` at once instead of queueing an operation
  that can only fail.
- Web: a connection whose circuit is open shows Not responding in Settings → Connections, and its
  item in New sandbox
  is disabled with the same reason.
- Each runner logs the transitions its calls cause. Alerting on an open circuit is not built
  yet.

### Dead letters

Built 2026-11-22, after the circuit breaker. A provider call that still fails after all its
retries is parked as a **dead letter** instead of being retried forever in the operation, so it
never holds the sandbox's queue (a delete behind it), yet doesn't vanish either. Nothing retries
a dead letter on its own: a person retries or dismisses it.

```
createSandbox: WaitUntilRunning fails
  → DestroyFailedProviderSandbox (retries for 10 min) ─ ok ─────────────────▶ RecordFailed
                                                      └ still failing ─▶ DeadLetter ─▶ RecordFailed

 dead_letters
 ┌──────────────────────────────────────────────────────────────────────────────────┐
 │ id  dead_letter_…   organization_id   connection_id   sandbox_id   operation_id  │
 │ external_id   action (destroy_provider_sandbox)   error   attempts               │
 │ last_attempt_at   ...timestamps                         unique (operation_id, action)
 └──────────────────────────────────────────────────────────────────────────────────┘
```

- Writing one is an activity (`ParkDeadLetter`, `DeadLetter.park`), safe to run twice (unique
  on operation and action), followed by an error log.
- First case: the destroy after a create whose VM never got running. Later
  cases use the same table: a stale create's cleanup, anything a step gives up on. `action`
  says what to call on a retry.
- A failed create hands its VM to the dead letter and stops recording it, so a
  restart starts a fresh one instead of picking up one that is being destroyed (a small
  `SandboxMachine` change, checked by `tools/sandbox-model`).
- `sandbox_id` is plain text, not a foreign key: a dead letter outlives its sandbox's row.
- API (`/api/dead-letters`): list an organization's dead letters; retry one; dismiss one
  (deletes the row, for a VM a person removed at the provider). A retry calls the provider in
  a workflow, never in the request: the request marks the row `retrying` and sends the workflow
  in one transaction, so asking twice runs one retry. A VM's destroy runs in `DeadLetterRetry`
  (keyed by the dead letter and its attempt), once; a resource's delete in `ServiceResourceOperation`
  (below). Either deletes the row when it works, or records the error and counts the attempt.
- A connection with dead letters can't be removed: retry or dismiss them first.
- **A job that failed every attempt** (built 2026-12-14) is parked too, as action `run_job`:
  `job_id` and `job` (the stored job: kind, queue, deduplication key, instance id, organization,
  payload), `sandbox_id` and `operation_id` empty, unique per job. `Finish` writes it in the
  transaction that completes the job, so its queue moves on. A retry enqueues the same job again
  in its queue (`Outbox.requeue`: deduplication key `…:retry-<n>`, instance `…-retry-<n>`,
  `outbox.dead_letter_id` pointing back); when that job finishes its dead letter goes, and when it
  fails every attempt again its error and attempt count are recorded. The row shows "Run job",
  the job's kind and its queue.

  ```
  job fails attempt 5 ─▶ Finish: outbox.completed_at + dead_letters (run_job, job)
  Retry ─▶ one transaction: dead_letters.retry_requested_at + Outbox.requeue (dead_letter_id)
           ─▶ the job runs again ┬ done ─▶ the dead letter goes
                                 └ every attempt fails ─▶ error, attempts + 1, retrying off
  Dismiss ─▶ the row goes; the job doesn't run again
  ```

- Web: Settings → Dead letters (`src/dead-letters/`), a section of the settings dialog shown
  only when there are any: a `Table` of the call, its connection, attempts and last error, with a
  row `DropdownMenu` of Retry and Dismiss (Dismiss confirms through `AlertDialog`). A retry
  shows Retrying until it ends: the row goes when it worked, and shows the new error and
  attempt count when it didn't. The user menu's Settings item shows their count.

## Recipes and images

### Recipes in sbx (built 2026-11-24)

The first version keeps the recipe in sbx; reading `.sbx/` from GitHub comes with the
connector, and building and running it with template generation:

```
 web: Repositories ─► recipe editor (CodeMirror)          API: /api/repositories
        │                 │ issues while typing                │
        │                 └──── checkRecipe ◄──────────────────┤ same rules
        ▼                       (packages/contract/             ▼
 repositories  ◄── recipes       src/repository/recipe.ts)  Repository service
 owner, name,      dockerfile,                               add, list, remove,
 default_branch,   sbx_yaml,                                 recipe (or the starter),
 connection_id?    updated_by_user_id                        saveRecipe (refused with issues)
```

- **Dockerfile:** `FROM sbx`, then only `RUN`, `ENV` and `WORKDIR`. E2B, Daytona and Modal
  can build from any base and copy files in; one provider can't build images at all and
  replays steps in a sandbox before saving it, so this is what every provider can build.
- **`sbx.yaml`:** `size` (`small` 2 vCPU / 4 GB, `medium` 4 / 8, the default, or `large`
  8 / 16, as Amp, Boat and Lizard size agent sandboxes; each provider gets these numbers), `prepare` (a command), `setup` (a command), `processes` (name → a command, or `run` and
  the `ports` it listens on: name → a port, or `{ port, health, preview }`), `health_timeout`,
  `env` (plain values).
  Unknown keys are refused, so later versions can add fields safely. Tools live in the
  repository's `mise.toml`. `prepare`, `setup` and the processes are shell commands, run from the
  repository's root, so a recipe calls whatever the repository has (`mise run setup`,
  `bun run db:migrate`, a few lines of shell) without the repository adding anything for sbx.
  Setup runs before the processes start whenever they aren't running: on a create, a restart,
  and a resume whose VM lost them; a resume that kept them running skips it. It may therefore
  run more than once in a VM, so it must be safe to repeat, as migrations and installs are.
- **`prepare` and `setup`:** `prepare` is the last of the repository steps, after the clone and
  `mise install`, so the template is built with it: what it installs and builds (`node_modules/`,
  `target/`) is in every sandbox from the template, and a sandbox's `FetchBranch` keeps those
  ignored files, so its own installs only catch up. Like the Dockerfile's steps it runs as the
  sandbox user, in a login shell (so it finds mise's tools), without services or secrets, and it is
  part of the template's fingerprint: changing it makes the template out of date. A sandbox without
  an up-to-date template runs it with the other repository steps, and a kept VM whose recipe
  changed runs it again in its checkout (`RunRecipeSteps`), so it must be safe to repeat too.
  `setup` stays for what needs the services (migrations, seeds) or the VM itself, and runs in
  every sandbox. A step is one line for providers that build from a Dockerfile, and a template
  build has no env to pass it in (a Dockerfile's `ENV` stays in the image, expands `$` and can't
  hold a line break), so `prepare` travels in the step in base64, which no shell reads as syntax
  (`loginShellCommand`); the build's log names the step `prepare` (`withPrepareNamed`). Keeping it apart from the Dockerfile's steps lets a template be refreshed
  later by running only `prepare` again on a newer commit.
- **Issues** name their file and line; the web editor checks as you type with the same
  function the server runs on save.
- **Parsing:** the `yaml` library reads `sbx.yaml` and `dockerfile-ast` the Dockerfile (its
  instructions, lines, directives, heredocs and `ENV` pairs); sbx keeps only its own rules.
  `dockerfile-ast` is patched (`patches/`) to check for a byte-order mark with `TextEncoder`
  instead of Node's `Buffer`, so the same check runs in the browser.
- **Editor:** each file's editor talks LSP (`@codemirror/lsp-client`) to a language server in a Web
  Worker, so nothing runs on the server:

  ```
  CodeEditor (packages/ui) ── LSP over postMessage ──▶ Web Worker (apps/web/src/repositories/)
    sbx.yaml   ─▶ sbx-yaml-language-server.worker.ts:   yaml-language-server's service, against
                  the JSON Schema of RecipeSettings (descriptions are the hover docs)
    Dockerfile ─▶ dockerfile-language-server.worker.ts: dockerfile-language-service (completion,
                  hover, Docker's syntax errors) + checkRecipe's sbx rules as errors
  Save ─▶ PUT /recipe ─▶ checkRecipe on the server, the one that decides
  ```

  The servers give completion, hover and the editor's errors; the issue list under the editor and
  the save stay `checkRecipe`'s. Completion offers only the instructions a recipe can use.

- **Open, to plan before building it:** the rest of the lifecycle around the recipe (hooks
  around each stage, what a running sandbox does when the recipe changes).

### Commands, files and the base image (built 2026-11-24)

Building an image on a provider that can't build images, preparing a sandbox, starting an agent's
runner and probing an unused sandbox all run commands in a VM. `ProviderClient` has one call for
them all, and sbx's base image is written once, as steps every provider can build ("The operation's
commands through the provider" has how a script reaches the VM):

```
 SandboxOperation's steps, AgentDispatch, the idle probe; a build's replayed steps
        │  exec({ externalId, command, cwd?, env?, secrets?, timeout }) ─▶ { exitCode, outputTail }
        ▼
 ProviderClient ─┬─ E2bClient:  getSandbox (envd token) ─▶ envd process.Start, script on stdin, streamed
                 ├─ BoatClient: the script uploaded ─▶ executeSandboxCommand, waited (≤ 5 min) or detached ─▶ polled
                 ├─ DaytonaClient: the script uploaded ─▶ toolbox session `sbx`, run async ─▶ polled ─▶ its logs
                 └─ ModalClient: sandboxGetTaskId ─▶ execContainer, script on stdin ─▶ output in 50 s holds

 connection/provider/image.ts
   ImageStep  = Run { command, user: root | user } | Env { name, value } | Workdir { path }
   BASE_IMAGE = from ubuntu:24.04, steps: packages (git, curl, sudo, build tools),
                the sandbox user, mise, Node.js and npm, Chrome for Testing,
                mise's shims on PATH, MISE_YES, trusted home, WORKDIR
```

- **`exec`** runs `bash -lc` as the sandbox user, `user` (home `/home/user`, `sudo` without a
  password), the same on every provider but Modal. On Daytona that user comes from sbx's base image,
  whose default image runs as `daytona`. Modal runs every command as root and its containers block
  `sudo` for anyone else ("no new privileges"), so on Modal commands run as root with
  `HOME=/home/user`. `LOGIN_USERS` (in the contract) says which, and every SSH connection through the
  relay logs in as it. A command that exits non-zero is a result, not a
  failure: only the call failing is a `ProviderError`. It keeps the last 4000 characters of
  the output, stderr folded into stdout in the order it was written (`outputTail`), enough to show
  why a task failed, with every secret it was given redacted. `cwd` and `env` become lines of the
  script (`shell.ts`), so every provider runs exactly the same script.
- **Its deadline is the caller's** (`timeout`); a command still running after it is a retryable
  `timeout` like any slow call. Boat's client waits for a command in a single request when Boat's
  deadline for it, the caller's plus 5 seconds, is within 5 minutes (Boat would wait 10; how long a
  request from the Worker may stay open is unverified). A command that ends just past the caller's
  deadline still returns its exit code; one Boat stops at its own (`timedOut`) is the same
  retryable `timeout`. A waited command can't be stopped once sent, so the call's deadline also
  covers the minute Boat may hold it for a sandbox that is still starting. distilled resends the
  request only when Boat throttled it, since a failed one may have started the command; the step's
  own retry still runs the command again, as every step may. A longer command (`setup`, a fetch,
  an image build) starts detached and is polled, soon at first, then every second. Daytona's client starts
  every command async in a toolbox session and polls it, and Modal's reads the output in holds of
  50 seconds until a batch carries the exit code. Modal's stderr option doesn't fold stderr into
  stdout, so its script starts with `exec 2>&1`.
- **`writeFile`**, which wrote a text file in a VM, is gone: nothing called it.
- **The base image is steps, not a Dockerfile.** `Run` names its user: the base sets up the
  system as `root`; a recipe's `RUN` lines run as the sandbox user, who has `sudo`. Every base step
  can run twice, so a provider that replays the steps on its own Ubuntu 24.04 (where `user`
  already exists) ends up the same as one that builds from `ubuntu:24.04`. Sailboxes replays them on
  Debian 12, so a step names a package as both have it (`libgtk-3-0`, which Ubuntu's `libgtk-3-0t64`
  provides). Beam starts a VM only from an image that has its own installer's packages and services, so
  its client first has Beam build `ubuntu:24.04` with them, then replays the steps in a VM of it.
  mise isn't pinned:
  `mise.run` installs the newest release that is a few days old.

### Building images on a provider (built 2026-11-27)

`buildImage({ buildId, name, from, steps, size, log })` builds an image on the connection's
provider and answers `Built { reference }` or `BuildFailed { message }` (a step that failed is a
result; only the provider failing is a `ProviderError`). `from` is a public image (`PublicImage`:
`ubuntu:24.04`, for every base image and full template build) or an image sbx built on the same
connection (`BuiltImage`, by its reference: a template's refresh starts from the template). `create({ …, image, size })` starts a sandbox
from that reference, `deleteImage(reference)` removes it. Modal's client keeps its images: Modal answers
identical builds with one image, which another connection's build may hold before recording it.

```
 ImageStep[] ─┬─ E2bClient:     E2B template build from the steps (USER user last)   ─▶ template id
              │                 BuiltImage: fromTemplate
              ├─ DaytonaClient: snapshot built from dockerfileOf(from, steps),       ─▶ snapshot name
              │                 polled until active / build_failed
              │                 BuiltImage: as Boat, a sandbox from the snapshot replays the steps
              │                 and is saved with createSandboxSnapshot, then deleted
              ├─ ModalClient:   imageGetOrCreate(dockerfileOf(…) lines), joined      ─▶ image id
              │                 BuiltImage: baseImages [{ imageId, dockerTag: base }], FROM base
              └─ BoatClient:    no image builds: a sandbox labelled sbx-build=<build id> replays the
                                steps (replayImageSteps), is saved, then destroyed  ─▶ snapshot id
                                BuiltImage: the sandbox is created from the saved snapshot
```

- Daytona's builder can't pull a snapshot's image from Daytona's own registry
  (`cr.app.daytona.io/…` answers 401), so a Dockerfile can't start `FROM` a snapshot sbx built; its
  build on one runs in a sandbox instead. That snapshot keeps the size of the one its sandbox
  started from: Daytona takes no size for a sandbox from a snapshot, and has no resize
  (`/sandbox/:id/resize` answers 404). A template's refresh starts from the template, which has its
  size already.
- On every provider, an image built on another keeps working once that one is deleted (tried
  2026-12-02), so a refresh deletes the template it started from.

- `dockerfileOf` (`image.ts`) writes each `RUN` under the user it names and ends with
  `USER user`, so sandboxes started from the image run commands as the sandbox user (on Modal,
  root: see `exec`).
- E2B gives an image's `ENV` to the template's start command, not to the commands envd runs, so
  E2B's build also writes each variable to `/etc/profile.d/sbx-env.sh`, which `bash -lc` reads,
  as Boat's replay does.
- Each build is its own image: E2B's templates and Daytona's snapshots are named
  `<name>-<build id>`, and a failed build deletes what it made. Modal answers an identical image
  for identical steps, so a rebuild there can return the previous reference: whoever keeps images
  deletes the previous one only when its reference differs.
- Boat's build waits a few seconds for its build sandbox to start, inside the build call. Boat
  sends `sandbox.ready`, but provider events go to sbx sandboxes, and a build sandbox isn't one.
- A Boat sandbox restored from a snapshot (every sandbox sbx starts there, a build sandbox from a
  base image, and every resume) is `ready` before its files have all come in: `/home/user` is a
  mount serving them until Boat swaps in the real disk, about 7 to 10 seconds later for a template
  with a toolchain (Boat says it can take minutes). A process started before the swap is cut off
  from its home (process-compose's socket stopped answering), and replacing folders meanwhile fails
  at random, so the Boat client reports such a sandbox `starting` until it is `hydrated`, and
  `sandbox.hydrated` wakes a wait for it. A restore of many files takes minutes
  (4.5 were measured), so a wait goes on while it moves: it ends after five minutes without
  progress (Boat went through hard links for 2 minutes after a copy, saying nothing new), or twenty in all (`MACHINE_START_MINUTES`), and fails the operation like any VM that never
  starts. Progress is a phase, percentage or file count not seen before. A provider that reports
  none, and a pause, get the same five minutes.
- How far a start is comes from `ProviderClient.startingDetail`, which any provider client can offer:
  the provider's phase and, where it copies files in, the percentage copied. Boat says both
  (`hydration`); Daytona, boxd and Instabox say the phase, their own states on the way to running.
  While a start waits for its VM, `followStart` reads it, every 5 seconds when it polls and before each round of an event wait, and
  keeps the percentage in `sandboxes.start_copied_percent`, which the API answers in `startProgress`
  and the web app and `sbx sandbox create --wait` show ("Copying files, 62%"). It keeps the wait
  going but never ends it: a failed read is skipped, and a copy can end short of 100. Each change is
  logged with the file counts ("A VM's start moved on"). When the wait runs out, the error says the
  last phase and percentage, since the VM is destroyed right after.
- A build has an hour (`BUILD_TIMEOUT_MINUTES`) before it is a retryable timeout.
- A size (`SANDBOX_SIZES` in the contract) is the same everywhere, set where each provider takes
  it: E2B's templates and Daytona's snapshots carry it from their build (a sandbox starts at its
  image's size), Modal sizes the sandbox at create (`resources`), and Boat's machine types are our
  sizes (`small`, `default` for medium, `large`).

A recipe is two files the coding agent writes, plus any scripts the app wants:

```
.sbx/
  Dockerfile   # the image: starts from sbx's base, RUN / ENV / WORKDIR only
  sbx.yaml     # the run side: size, prepare, setup, processes and their ports, env
```

- **sbx's base image:** Ubuntu 24.04 with the guest agent, git, curl, jq, **mise** and
  process-compose (which runs a sandbox's processes), Node.js 24 with npm, and a headless Chrome
  (see "A browser and Node in every sandbox"). Recipes
  install languages with `RUN mise use node@24 go@1.25`; mise reads `.nvmrc`,
  `.tool-versions`, `mise.toml`, `go.mod`, and its Node comes before the base image's on a login
  shell's PATH. No Python guaranteed in the base.
- **Why RUN-only:** Boat can't start from an image; it replays the steps in its own
  Ubuntu 24.04 and refuses `COPY`/`ADD`. Embed and E2B Cloud build from images, so they
  can cache it as one. One rule keeps every recipe portable across all three.
- **Coding agents** go in through the recipe like any tool; sbx's base image carries only what sbx
  starts itself (Amp's CLI, for its orbs) and what agents expect of any machine (Node and a
  browser; see "Coding agents").
- **Later, not in `sbx.yaml` yet:** an `env_file:` key that writes chosen env into a file like
  `.env.local` (replacing scripts like `configure.py`), and `attachments`.
- **Checks** such as `verify.py` are the app's own tests, in any language.
- **Builds:** one job type (on push, recipe change, nightly) instead of today's scheduler;
  a create waits for or reports a running build.
- **Not now:** `devcontainer.json` as an input (few repos have one); zero-config detection
  (Railpack-style) as a later managed feature.

Services where each sandbox gets its own resource (a database branch) are code in sbx, one client per
service, the way providers are: see "Services per sandbox".

### A recipe written by an agent (built 2026-12-08)

A person's own coding agent writes the recipe in their checkout, with what sbx knows that the
repository doesn't: how a template is built, what the base image has, the rules of each file, and
every service sbx offers, with the ones the organization has accounts for. It is how most people
make their first template, so it gives the agent the steps an agent took when asked to make Maple
run in a sandbox: learn how the app runs in development from the repository's own files, ask the
person which setup they want where there are several, give each dependency a source (a service, so
each sandbox gets its own; the VM, with Docker for the dev setup's containers; the app's own
development mode instead of an outside account), generate the app's secrets once in `setup`, put
each step where it belongs (`prepare`, `setup`, processes with health paths and pinned ports, a
seed), and report a table of the dependencies and their sources.
`sbx recipe prompt <repository>` prints it, and the repository's page copies the same one (Write
with your agent, beside Save); the agent writes `.sbx/`, checks it and saves it with the CLI. The
prompt starts by getting that CLI where `sbx whoami` names nobody: it runs `sbx update`, or installs
it with `curl -fsSL <app origin>/install.sh | sh` (below, "Installing it"), and signs in with `sbx login <app origin>`, which the person approves, or with an API key
the person sets as `SBX_URL` and `SBX_API_KEY`. A credential only the person has goes into a
repository variable (`sbx env`), never the recipe: the agent imports what the checkout already
has with the person's go-ahead, or names the variables for the person to set. The agent also
notes every hiccup sbx gives it (an unclear rule, a surprising answer from the CLI, a check it
thinks is wrong) in `.sbx/hiccups.md` as it works, and at the end, whether or not the
sandbox's app came up, asks the person whether to send them to sbx's team as feedback (`sbx feedback`,
below). It says the recipe works only once a sandbox's app is up with its health checks passing:

```
 sbx recipe prompt acme/web ── GET /api/repositories, /:id/recipe, /api/services/accounts
   └─ recipePromptOf (contract, repository/recipeGuide.ts): the steps (getting and signing in the
      CLI, how the app runs, which setup the person wants, sources,
      where each step goes, check, save, report), the recipe sbx has now, and
      recipeGuideOf(accounts): how sbx builds and runs a recipe, each file's rules,
      the names of the services and which the organization has an account for, and
      an example whose database comes from one
 the repository's page: Write with your agent ── AgentPromptDialog: sbx login, the command below,
   and Copy prompt, the same recipePromptOf over the page's own queries
 claude "$(sbx recipe prompt acme/web)"        the person's agent, in their checkout
   writes .sbx/Dockerfile and .sbx/sbx.yaml
   sbx recipe schema ── sbx.yaml's JSON Schema (recipeSettingsJsonSchema, the one the editor's
      language server reads), no sign-in
   sbx recipe check ── checkRecipe on .sbx/, locally, no sign-in; file:line: message, exit 1
   sbx recipe save acme/web ── checkRecipe, then PUT /api/repositories/:id/recipe
   sbx service list ── GET /api/services, /api/services/accounts: servicesGuideOf, every
      service with its options, outputs and account, as the organization has them now
   sbx recipe build acme/web --wait ── POST /:id/template, then GET until it ends: built, or the
      error and the end of the log, exit 1
   sbx recipe template acme/web --log ── GET /:id/template, /:id/template/log: built or failed,
      and the end of what the build printed
```

- Agents cut the middle out of a long output (Codex keeps 10,000 tokens, Claude Code 30,000
  characters), so the services' details and the JSON Schema are commands of their own, and
  `tools/api-checks/agent-output-length.test.ts` keeps each output whole.
- The setup prompt works from any folder: outside a checkout the agent clones the repository. It
  starts with `sbx update`, and goes on with the sbx it has when that fails.
- The prompt is the guide, not a copy of the docs: the parts that can drift (sizes, sbx's ports,
  the services with their options and outputs, every key of `sbx.yaml` with its description) are
  read from the contract's own definitions when it is printed.
- Agents copy the example, so it shows the case sbx wants: a database from a service, never one
  started in the VM, and from a service the organization has an account for where it has one.
- Where a repository can be set up in more than one way (several apps or profiles, Postgres or
  SQLite, two services that fit one dependency), the agent asks the person once, before it writes
  anything, with the options, what each costs them and the one it recommends. It asks only what
  changes the recipe and isn't settled by the repository or the saved recipe, and a run with nobody
  to answer takes its own recommendation and says so in the report.
- Every sandbox waits for `setup` (at most `SETUP_TIMEOUT_MINUTES`, which the server and the prompt
  both read from the contract), so the prompt sends data that is slow to make and the same for
  every branch to what a service's resources are made from, and `setup` makes it only where it is
  missing. Each service's description says whether a resource starts with that data.
- sbx keeps the saved recipe, so the agent leaves `.sbx/` uncommitted; whether the files go into
  the repository is the person's choice.
- The agent asks the person only for credentials from outside accounts. It makes up what only the
  app checks: `setup` generates a session or encryption key, and a password someone signs in with is
  a Config repository variable the agent pipes in, which members can read back.
- A small change to the app comes before a workaround in the recipe: where a server binds
  `127.0.0.1` or picks its port, the agent changes the app behind a setting, on a branch, instead of
  adding a relay. The rule is in the step that writes the recipe, since an agent that reads the
  guide in parts can miss it further down.
- The agent can't run the recipe where it is, on the person's machine rather than in an sbx VM. It
  says what it assumed, and the template's build is what proves the recipe, as for one written by
  hand; `sbx recipe build --wait` starts it and ends with its outcome.
- `recipeGuideOf` is meant for sbx's own drafting too: a server-side agent that reads the
  repository through GitHub and proposes a recipe in the editor, from the same rules.

### Getting started (built 2026-12-21)

Every organization opens on its sandboxes. One that isn't onboarded, a person's own or a team, with no
sandbox and no repository, greets who may connect a provider there with a small dialog
(`onboarding/welcome-dialog.tsx`): Get started, or Skip. It comes up once, since either answer, and Skip
for now on Get started, is remembered in this browser per organization. So whoever makes a team is led
into it right after paying, while a member who joins, and can't connect a provider, isn't. Either kind
is onboarded once a sandbox's app came up (healthy, or without a health check):
`organizations.onboarded_at`, written with that observation (`SandboxStore.observeApplication`) and
never cleared, so a failed first sandbox doesn't end onboarding and deleting every sandbox doesn't start
it again. The sidebar links to Get started until then, and so does the empty Sandboxes page, both only
for who may connect a provider.
It is a split pane: one step at a time on the left, and on the right a
picture of what that step adds, drawn from the team's own data as it fills in (the provider, the
repository, the sandbox's status). While following along, the right shows the recipe itself once the
agent saved it, read-only and up to date with its later saves (`RecipeViewer`). Each step opens once the
one before is done, and the page opens on the first one that isn't. The page adds no endpoints and no
tables of its own: every step reads and writes through the API the rest of the web app uses, and each
form sits inline on the page.

```
 /get-started (onboarding/get-started-page.tsx), each step done when its data says so
   Provider       connection form inline (useConnectProvider) ── POST /api/connections
                  done: a connection whose key is accepted; its base image starts building,
                  and its row says the person can continue
   GitHub         optional, only when sbx has a GitHub App: link the account, install the App
                  done: a repository GitHub answers names an installation
   Repository     the picker ── POST /api/repositories, on the connection just made
   Agent          one prompt to copy (setupPromptOf), Continue ── startSetup(repositoryId)
                  └─ localStorage "sbx-setup": { repositoryId, dismissed }
   Sandbox        Follow along: useSetupProgress, every 5 s until the sandbox runs, and
                  after that while its rows show (every minute behind the guide's ring)
                    Sign in     an API key exists (the agent's `sbx login`, approved on the page it
                                opens, or with its code typed in this row); the key may be another
                                machine's, so the row takes a code until the recipe is saved
                    Recipe      repository.recipeSavedAt
                    Services    each service the saved recipe names has an accepted account;
                                a missing one opens its account form inline
                    Sandbox     a sandbox of this repository is ready; one that starts shows its
                                steps (startProgress: machine, repository, services, setup, app),
                                since when it is at one, and each service and process by name; a
                                failed one marks the step it failed at and says why, with
                                Restart and a prompt for the agent (SandboxTrouble)
                    Test        only here: its app in a new tab, or its SSH command without a port
   Coding agents  optional, only on a plan with agents: an agent account: its key
                  (AgentVendorDetails.keyStep, keyNote), and the session type to add at the vendor
                  (sessionTypes, one per repository)
   Finish         "You're all set" (or "Your sandbox is starting") for a moment, then the
                  picture on the right grows into /sandboxes, a view transition (enter-app)

 every signed-in page: SetupGuide (shared/app-shell.tsx), while "sbx-setup" isn't dismissed, which
   it is by itself once a sandbox of the repository has run
   a progress ring, and a popover with the same four rows (SetupStatus); a toast here and on
   the Coding agents step once a sandbox that was starting runs or fails, so nobody has to wait
 /repositories/:id, Set up: the Agent and Sandbox steps above, from the same components, for a
   repository added later; where it runs only when there is a choice. It has the page to itself,
   without tabs, until Finish or Skip for now. Copying the prompt or Continue follows the setup
   (startSetup), so it stays open once the recipe is saved, through the services and the sandbox
   It is no tab: after Skip for now, the empty Sandboxes tab and the Setup guide lead back to it
```

- The person, not the agent, enters every key: the provider's and each service's go through the
  web app's forms, so no key passes through an agent's chat.
- The agent's side is the CLI that already exists (`sbx login`, `sbx recipe prompt`, `check`,
  `save`, `sbx service list`, `sbx sandbox create`); each part of Follow along also offers a way to do
  it in the web app instead, for a person without an agent.
- What the setup follows lives in the browser, not the database: it is one person's walk through
  their first sandbox, and switching teams hides it, as the guide reads only the current team's
  repositories.

### A base image per connection (built 2026-11-27)

Every sandbox starts from sbx's base image on its connection's provider (`BASE_IMAGE`: Ubuntu
24.04, `user`, mise, process-compose), built once per connection. A connection without one can't start sandboxes.
The image is a row in `images` (`image/schema.ts`), one per connection, not columns on the
connection: the build, its log and its outcome live with the image, and one workflow builds it.

```
 Connect (key accepted) / key replaced or checked, no image yet / Build or Rebuild in the connection form
   └─ Image.startBuild ── one transaction: upsert images (status = building, new operation_id,
                          log cleared) + ImageOperation.execute (discard)
 ImageOperation (image/ImageOperation.ts; steps and body in image/operation/)
   ReadImageOperation ─▶ BuildImage (buildImage, its output appended to images.log)
     ├─ Built  ─▶ RecordImageBuilt (reference, built_at) ─▶ DeletePreviousImage (if it differs)
     └─ Failed / ProviderError / NoConnection ─▶ DiscardImageBuild ─▶ RecordImageFailed (error)
   the job fails its last attempt ─▶ giveUpJob: Image.recordFailed (error), no dead letter
 Connection.list / get ── left join images: baseImageStatus, baseImageError, baseImageBuiltAt
 Sandbox.create ─▶ connectionForNewSandbox: BaseImageNotBuilt (409) until built_at is set
 CreateProviderSandbox ─▶ create({ …, image: images.reference })
 Connection.remove ─▶ the image's row cascades; after it, deleteImage(reference), best effort
```

- `reference` is the latest image that **built**: a rebuild that runs or fails keeps it, so
  sandboxes go on starting from it. `status` and `error` describe the latest build; `log` keeps its
  last 8000 characters, shown in the connection form while it builds or after it failed
  (`GET /api/connections/:id/base-image/log`). No row means no build yet.
- Steps that record an outcome hold the image's row and change it only while `operation_id` is
  still theirs, so a build a newer one replaced records nothing. A build still `building` after five
  hours (an hour per attempt, retried) counts as dead and can be started again.
- A build's output reaches the log while it runs: a provider that builds images streams it (E2B,
  Modal) or answers its log so far (Daytona), and one that replays the steps passes on what the
  running step has printed (`onOutput` in `replayImageSteps`), every three seconds, in whole lines.
- The connection's row shows Building image, Image failed or No image; New sandbox disables a
  connection without an image and says why.

### A template per repository (built 2026-11-27)

A repository runs on the connection it names (`repositories.connection_id`), chosen when it is
added or later on its page (`PUT /api/repositories/:id/connection`), and none until then: it
isn't built and gets no sandboxes until it is connected. Its
**template** is the image sandboxes of that repository start from on that connection: the recipe's
Dockerfile on top of the base image's steps, the repository cloned into `/home/user/<name>` (public
repositories only, for now), `mise install` run in it, then the recipe's `prepare`. It is another row in `images`, with the
repository's id (`repository_id`; the base image's is null), one per repository and connection,
built by the same `ImageOperation`.

```
 Repository.add, changeConnection ─▶ Template.buildFirstTemplate (unless the repository has a
                                     template on that connection already)
 Build or Rebuild on the repository page ─▶ Template.buildTemplate
 Refresh on the repository page ─▶ Template.buildTemplate(refresh) ─▶ Image.startBuild(refresh)
   └─ Image.startBuild(connection, repository) ── one transaction: upsert images (status =
                    building, new operation_id, log cleared) + ImageOperation.execute (discard)
 ImageOperation (image/; the same body as the base image's)
   ReadImageOperation (with the repository and its recipe)
     ─▶ templateBuildOf(repository, saved recipe or the starter): the base image's steps, the
        recipe's RUN/ENV/WORKDIR, the clone, mise install, then prepare in the checkout
        a refresh of a template still up to date: from the template itself (BuiltImage), only
        WORKDIR the checkout, git fetch + reset to the default branch, mise install, prepare
     ─▶ BuildImage (buildImage, its output appended to images.log)
       ├─ Built  ─▶ RecordImageBuilt (reference, built_at, built_fingerprint)
       │            ─▶ DeletePreviousImage (if it differs)
       └─ Failed / ProviderError / NoConnection ─▶ DiscardImageBuild ─▶ RecordImageFailed (error)
 Repository.remove, Connection.remove ─▶ after the rows are gone, deleteImage(reference), best effort
```

- `built_fingerprint` is a hash of what was built (base image steps, recipe steps and `prepare`,
  repository, branch);
  the template is out of date (`upToDate: false`) once the saved recipe gives another one. sbx
  doesn't rebuild it by itself on a save; the repository page offers Rebuild.
- **Refresh** brings a template to the newest commit of its default branch without building it
  over: a build that starts from the template itself and runs only the fetch, `mise install` and
  `prepare` in its checkout (`refreshStepsOf`), so what `prepare` installed and built only catches
  up. The template keeps its fingerprint. It is offered (`refreshable`) while the template is built,
  up to date and not building; `images.refresh` says the build in progress is one, so the
  repository page says Refreshing. A refresh asked of a template that can't be refreshed, such as
  one that went out of date after the page loaded, builds it in full. Each refresh adds to the
  image, so a Rebuild from time to time starts it clean.
- As with the base image, `reference` is the latest image that built, a rebuild that fails keeps
  it, steps record only while `operation_id` is still theirs, and a build still `building` after
  five hours can be started again (`TemplateBuilding`, 409, before that).
- A repository without a built template still gets sandboxes: they start from the base image and
  run the recipe first (Recipes 9/9). So does one whose template is out of date. On a provider
  whose images carry the size (E2B, Daytona), such a sandbox has the base image's size, `medium`,
  whatever `size` the recipe asks for, and keeps it until the VM is replaced; once the template is
  built, new sandboxes get the recipe's size. One base image per size would fix this at three
  builds per connection; the base image's size is accepted instead.

### Sandboxes from a repository (built 2026-11-27)

A sandbox belongs to a repository (`sandboxes.repository_id`) and runs on the connection the
repository runs on when it is created; moving the repository later leaves its sandboxes where they
are. `POST /api/sandboxes` takes `{ repositoryId }`, refused for a repository not connected yet
(`NoConnection`); a repository with sandboxes can't be removed (`RepositoryInUse`).

```
 SandboxOperation (create)
   ReadSandboxSetup ── SandboxStore.readSetup: the repository's template on the sandbox's
   │                   connection, else the connection's base image with the recipe's steps;
   │                   the recipe's sbx.yaml as it is now (size, prepare, setup, processes
   │                   and their ports, env)
   CreateProviderSandbox(image, the recipe's size) ─▶ RecordProvisioned ─▶ wait until running
   │ beside it, ReadNewestCommit: the default branch's head on GitHub, for a sandbox on it
   ├─ from the template:   FetchBranch (the sandbox's branch fetched and checked out, unless the
   │                       checkout is at the newest commit already; prepare's ignored files, such
   │                       as node_modules/, stay from the template), beside StartSsh
   └─ from the base image: RunRepositorySteps (recipe RUN/ENV/WORKDIR, clone, the branch's
                           checkout unless it is the default one, mise install, prepare)
   ── the workspace is ready: the sandbox is `running` from here, whatever the app does ──
   RecordWorkspaceReady ─┬─ ready:              running, starting + SandboxApplication stored
                         └─ a step above failed: RecordSucceeded, RecordApplicationState (unprepared)
 SandboxApplication (its own queue, "The workspace first, the app behind it")
   WriteApplicationEnv (~/.sbx/env) ─▶ StopProcesses (process-compose down)
     ─▶ RunSetup (the recipe's setup)
     ─▶ StartProcesses (process-compose up, with a config generated from sbx.yaml)
     ─▶ CheckHealth (process-compose project is-ready --wait)
     ─▶ RecordApplicationState (healthy, failed with the step's output, unverified)
 restart: ReadSandboxSetup, keep or replace the VM, StopSetup; a kept VM stops the old app
          (StopProcesses), then reads the recipe it was prepared for (ReadPrepared): never finished → RunRepositorySteps; an older recipe →
          RunRecipeSteps (its steps, mise install and prepare in the checkout as it is, no clone);
          this recipe → nothing; then RecordWorkspaceReady, and the app's job as for a create
 resume:  ReadSandboxSetup, resume, ReadProcessesRunning, and the recipe changed while it was
          paused (ReadPrepared, as a restart that keeps the VM). The app's job, for a VM that kept
          its processes, asks whether they are current (ReadProcessesCurrent: the recipe, setup and
          env they started with): yes → StartProcesses updates them in place, no setup; no, or a VM
          that kept none → StopProcesses, RunSetup, StartProcesses
```

- Running the app's own commands (the recipe's steps, `setup`, starting processes, the health
  check) is never retried. A failure is the application's, not the sandbox's: the VM runs, so the
  sandbox is `running` with `application_state` `failed` and the command's output in
  `application_detail`, and a restart sets the app up again in the same VM. The sandbox itself is
  `failed` only when the VM is: a provider failure, a VM that never got running (destroyed), a
  connection without its key or base image. So `state` says whether the VM is up and
  `application_state` whether the app is, which is what an agent's harness reads.
- A VM keeps the fingerprint of the recipe it was prepared for (`~/.sbx/prepared`), so a restart
  that keeps it applies a recipe changed since: the recipe's steps, `mise install` and `prepare` run again in
  the checkout as it is. The clone doesn't, since it deletes the checkout and the work in it. A
  resume does the same. Processes that survived the pause stay only when they were started with the
  recipe, `setup` and env there are now (`~/.sbx/started` keeps their fingerprint); otherwise they
  stop and `setup` runs before they start again, since it may write what they read (2026-12-30: a
  `setup` changed while paused was skipped, and the app stopped on the key it would have written).
  Whether they survived is asked of process-compose in the VM, not of the
  provider: only E2B keeps them, Daytona and Boat boot the VM again, Modal's memory snapshot
  restores the files and the sandbox's own entrypoint but not the processes started in it, and a
  server that died before the pause leaves nothing running on any of them.
- The processes run under [process-compose](https://github.com/F1bonacc1/process-compose), installed
  in the base image. `sbx.yaml` stays the recipe; `processComposeConfigOf` turns its processes,
  `start` task, env and checkout into a process-compose config (JSON), which `StartProcesses`
  passes to `scripts/start-processes.sh` in the VM. process-compose runs each process with
  `bash -lc` in the checkout, restarts one that crashes (up to three times), keeps its output, and
  stops it with TERM, then its whole process group with KILL after ten seconds. A process counts as
  started when it still runs, never restarted, five seconds later.
- The processes' ports become one process (`sbx_health`, a name a recipe can't use) that does
  nothing and is ready once every port answers: its health path with a success status, or, without
  one, a connection accepted, so a port that isn't HTTP can be listed too. The health check waits
  for every process to be ready, up to the recipe's `health_timeout`, and says which processes
  ended and which ports didn't answer.
- The scripts run in the VM are files (`sandbox/operation/scripts/*.sh`, imported as text) that
  read their inputs from env, never from text pasted into them; `tools/shell-checks` runs a pinned
  ShellCheck over every `.sh` file in `bun run check`.
- Health is an application state on a running sandbox: `healthy`, `failed`, or `unverified`
  when no process lists a port; `unprepared` when the workspace itself couldn't be made (the
  checkout), with why, as `failed` keeps it.

## Services per sandbox (designed 2026-11-30, revised after a test build)

Every sandbox gets its own resources at the outside services its app uses, so `setup` can migrate and
seed without touching another sandbox's data: a Neon or PlanetScale branch, a Supabase branch, a
Turso database. sbx makes the resource with the organization's key for that service, hands the app what
it needs as env, and keeps the resource until a person deletes it or its sandbox. The organization's key
never enters a VM or a template; only the resource's own credentials (its database URL) do.

A first build (branches `claude/service-accounts` and `claude/services-in-sandboxes`, never merged)
proved the flow end to end with Neon on E2B; this section is the design after reviewing it and
comparing eight services (Neon, PlanetScale, Tinybird, ClickHouse Cloud, Supabase, Turso, Upstash,
Xata).

**Rules that shape everything below:**

- **Explicit over implicit.** A recipe only ever causes what loses nothing: making a resource, and
  detaching one it no longer names. Deleting a resource, or making it again, happens only when a person
  asks (delete or reset a resource, delete the sandbox). People have data in their resources.
- **Services are code in sbx**, one client per service on distilled's Effect SDKs, like providers:
  no processes, no mise, no VM, so it runs the same on Workers, a self-hosted server and a laptop.
  Only hosted services for now; none that reaches a customer's own server.
- **The database describes a service** (its name, key parts and account settings), as it does a
  provider; the contract defines what code needs (a recipe's options and outputs, typed).
- **Autofill what the key reveals**: an account form asks for the key and fills in the rest it can
  find out (the region a token works in, the only project there is); pickers confirm or correct.

### The words

In `docs/ontology.md`: **service** (Neon), **service account** (an organization's key and settings
for one service), **service resource** (the resource made for one sandbox), its **location** (the ids
that address it at the service), **service client** (the code for one service).

### Tables

```
services            id (a literal), name, enabled, key_parts text[], account_settings jsonb
                    [{ name, label, choices: "fixed" | "listed", fixed?: [{ value, label }] }]
                    seeded per service by a migration, as providers are
service_accounts    id, organization_id, service_id → services, settings jsonb (by setting name),
                    base_url (null: the service's own), key_status
                    unique (organization_id, service_id); the key is in the secret store
service_resources   id, organization_id, sandbox_id → sandboxes (RESTRICT), name (the recipe's key),
                    service_account_id → service_accounts, service_id, options jsonb (as made),
                    status, location jsonb, outputs jsonb (not secret), error
                    unique (sandbox_id, name) where status <> 'detached'
dead_letters        + service_account_id, location jsonb; exactly one target, paired with its action
```

- `ServiceResourceRecord` is a Schema union decoded from the row, one member per status, and check
  constraints keep the row to one of them:

  | status     | has                     | means                                           |
  | ---------- | ----------------------- | ----------------------------------------------- |
  | `creating` | maybe a location        | recorded, being made                            |
  | `ready`    | location, outputs       | made; its outputs reach the app                 |
  | `failed`   | maybe a location, error | the service refused it; a restart tries again   |
  | `detached` | location, outputs       | the recipe no longer names it; kept, not in env |
  | `deleting` | maybe a location        | a person or the sandbox's delete asked for it   |

- `sandbox_id` is `RESTRICT`: a sandbox row can't go while it has resources, so a resource is never left
  at a service with nothing pointing at it.
- A resource records its **location** when it is made (Neon: `{ projectId, branchId }`; PlanetScale:
  `{ organization, database, branch }`). Everything later addresses it by that, never by the
  account's current settings, which can't change while the account has resources anyway.
- Secret outputs are in the secret store, one secret per resource named after its id; the row
  holds the rest.

### The service client

```
service/client/ServiceClient.ts     the interface every service implements
service/client/makeServiceClient.ts the registry: a case per service
service/client/<id>/<Id>Client.ts   everything one service needs (its SDK only here)
connection/provider/calls.ts →      one shared call layer for providers, services and the secret
  external/calls.ts                 store: distilled's errors mapped to the caller's error class, a
                                    deadline, the circuit breaker per endpoint
```

```
check(settings)                          the key and settings work (one call where possible)
settingChoices(setting, key) → choices   what a "listed" setting can be, with just the key
detect(key) → settings                   what the key reveals (region, organization, the only project)
find(resourceId) → location?             the resource an earlier create already started
create(resourceId, options) → location   starts the resource
status(location) → creating | ready | failed | gone
credentials(location) → outputs          idempotent; secrets straight to the secret store
delete(location)                         starts deleting; status says when it's gone
```

- **Built (2026-11-30):** the shared call layer (`external/calls.ts`), `ServiceClient`, the
  registry and the Neon client. Neon's settings are `{ project }`, its location
  `{ projectId, branchId }`, and a resource is a branch named after the resource id, made from the
  project's default branch with a read-write compute. `credentials` also takes the options the resource
  was made with, since Neon's `database` and `role` choose what the URL points at. A personal key
  lists projects per organization it belongs to, an organization's key without one.
- Most services make resources asynchronously (six of the eight: Neon in seconds, PlanetScale,
  Supabase and ClickHouse in minutes), so making one is create, then wait, then credentials.
- **Credentials are their own step** because several services need a separate call for them
  (PlanetScale, Turso, Xata) and some show a password once (PlanetScale, ClickHouse): the step writes
  them to the secret store before it ends, never into the workflow's journal, and a replay that
  finds none resets the credential.
- **Each client names its resources** so `find` works: from the resource id, in the service's naming
  rules (ids contain `_`, which PlanetScale and Turso refuse; limits of 50 to 64 characters), or by a
  tag where names aren't unique (ClickHouse). `delete` refuses a resource sbx didn't name or tag.
- **Errors** are a `ServiceError` like a `ProviderError`. Retryable: unavailable, timeout, 429,
  "locked" or "operation in progress" (Neon's 423), "not ready yet".
- A service's **recipe definition** in the contract types its options and outputs as literals: a
  client must return exactly the outputs its service declares, and a recipe's options decode to the
  service's own type (`NeonOptions`), so a client given another service's options doesn't compile.

**Three services (built 2026-12-01)** to compare the shapes the interface has to fit:

```
                Neon                 PlanetScale                      Tinybird
 SDK            distilled            distilled                        none: HttpClient in its folder
 key            API key              token id + token (two parts)     workspace admin token
 settings       project (listed)     organization (listed)            region (fixed, or Other: a URL)
                                     └▶ database (listed, dependsOn)
 detect         the only project     the only organization/database   the region that takes the token
 resource           branch, named        branch sbx-<id suffix>           branch sbx_<id suffix>, a job
                after the id         (no `_` allowed), ready polled   polled; listed once made
 location       projectId, branchId  organization, database, branch   host, branch, job
 credentials    pooled + direct URI  a password (MySQL) or role       the branch's token
                                     (Postgres) made, shown once
```

- A setting definition can say `dependsOn` (its choices need another setting chosen first; the form
  lists them again when that one changes) and `otherUrl` (a fixed setting that also takes a public
  https URL, checked like a self-hosted provider's).
- The registry hands out an `AnyServiceClient`: stored options are decoded with the service's
  recipe definition before its typed client sees them, so each client still takes only its own
  options.
- PlanetScale's credentials are made again on every call (a same-named password or role is deleted
  first), so a replayed `IssueCredentials` replaces one it made and lost instead of leaving it.
- Tinybird publishes no reference for branches: its client calls the paths its CLI uses, kept in
  one place (`PATHS`), and was checked live only for refusals. PlanetScale's was checked live only
  for refusals too; neither has had a resource made.

### Service accounts

```
GET    /api/services                               the offered services, their key parts and settings
POST   /api/services/:serviceId/detect             { key } → the settings the key reveals
POST   /api/services/:serviceId/setting-choices    { key, setting, settings } → choices for a listed setting
GET    /api/services/accounts                      the organization's accounts (never a key)
POST   /api/services/accounts                      add: detect, check with the service, row, then key
PUT    /api/services/accounts/:id/key              replace the key
POST   /api/services/accounts/:id/check            ask the service again
DELETE /api/services/accounts/:id                  refused while it has resources or dead letters
```

- **Built (2026-11-30):** the tables, `/api/services` and Settings → Services. The key vocabulary
  is shared in the contract (`key/fields.ts`: `KeyStatus`, `ApiKey`, key parts), and the call layer
  takes `CallGuards { circuitBreaker, circuitKey, whenUnauthorized }`, so a cached client marks its
  key rejected without wrapping each method. A refusal about a setting carries it
  (`ServiceError.setting`), so the form shows it under that setting; `inUse` (why Remove is
  disabled) is filled once resources and their dead letters exist. Base URL and regions: the column
  is there, nothing offers one yet.
- A key is used by `detect` and `setting-choices` only for that call and never stored.
- Keys with several parts (PlanetScale, ClickHouse, Upstash) use key parts, as providers do; a
  regional service (Tinybird) has a base URL, offered as a region from its fixed choices (or a URL of
  its own) and detected by trying the key against each region.
- **One key lifecycle for connections and service accounts**, pulled out of `Connection` into a
  shared helper next to the secret store: check before saving (a key the service refuses never
  replaces one that works), the row before the key, a replacement marks the key unchecked first, a
  cached client per account that marks the key rejected when the service says unauthorized.

**A setting left to each recipe.** An organization with several Neon projects has one account, and
each repository names its own project. A service's recipe definition lists the settings an account
may leave open and the option under `with` that names each (`openSettings` in `service/fields.ts`):

```
 service       setting an account may leave open   option
 Neon          project                             project
 PlanetScale   database                            database
 Supabase      project                             project
 Doppler       project, environment                project, environment
 Infisical     project, environment                project, from (which also overrides a picked one)

 account.settings { }  +  with: { project: b }   ─▶ project b
 account.settings { a }                          ─▶ project a
 account.settings { a }  +  with: { project: b } ─▶ refused: the account only uses a
 account.settings { }                            ─▶ refused: name one under with: project
```

- `settingsWithRecipe` (contract, `service/openSettings.ts`) is that rule; the registry applies it
  before a client finds or creates, and the editor shows the same refusal on the `service:` line. A
  picked project stays a limit: any member can change a recipe, so naming another would reach past
  what the admin picked.
- A key saved with a setting left open is checked by listing what that setting can be.
- `POST /api/services/accounts/:id/setting-choices` lists those choices with the stored key, for any
  member, since every member writes recipes, and only for a setting the account leaves open.
  `sbx service choices <service> <setting>` prints them, and `sbx recipe prompt` and
  `sbx service list` name them (the first 30) beside each service. A service is often connected
  after the agent read the prompt, so `sbx recipe save` lists what each service still needs, and
  `sbx sandbox create` refuses a recipe that leaves a project unnamed, both with the choices.
- The editor's completions under `services:` (`repositories/service-completions.ts`) add any offered
  service whole, connected ones first, with the options it needs, then list the choices for each.
  They come from the services' recipe definitions, so a new service has them without code; a
  setting that depends on another (an environment) is listed for the project the recipe names.
- A resource that failed takes the recipe's options as they are at the next start, so a missing or
  mistyped project is fixed in the recipe. When its project changed, a new one is made: the old one is
  detached if it has a location, and otherwise deleted through its operation, since an attempt whose
  answer was lost may have started a branch in the old project. One that was ready stays where it is.

### The recipe

```yaml
services:
  db:
    service: neon
    with:
      database: app # options apply when a resource is made; the project's default branch is copied
env:
  DATABASE_URL: ${services.db.url}
```

- `services.<name>` is a union over the services, so the JSON Schema the editor's language server
  reads has a branch per `service`: after `service: neon` it completes Neon's options, shows their
  descriptions, and underlines a wrong one, and the server decodes typed options.
- The `sbx.yaml` language server also completes `${services.` with the recipe's names and then that
  service's outputs (marking the secret ones), and runs the contract's `checkRecipe` for diagnostics:
  an unknown name or output, or anything that looks like a reference but isn't (`${service.db.url}`).
- A service the organization has no account for is a warning, not a recipe issue: saving still
  works, since the account can be added before a sandbox starts. A person's (or their agent's)
  create is refused until then (`ServicesNotConnected`, 409, naming every missing one), since the
  app could only fail. An agent session's and a pull request's sandbox starts anyway, and it, or
  one started after a key was rejected, fails as the application (below).
- The editor shows each `service:` line's account inline, from the organization's offered services
  and accounts (sent to the language server whenever they change):

  ```
  service: neon   ● green dot     connected, key accepted; hover: "Neon · project … · key accepted"
  service: neon   ▲ yellow        key rejected or not checked yet; hover says where to fix it
  service: neon   ▲ yellow        no account yet (saving still works); hover and the line below
                                  the editor link to Settings → Services
  service: neon   ◆ red           the service isn't offered, or was turned off
  ```

- Changing `with:` changes only resources made from then on, and ones that failed before they were
  made; existing sandboxes keep theirs.
- **Built (2026-11-30):** `RecipeService` is a union with a member per service, so the editor's
  JSON Schema branches on `service` and the server decodes typed options (`NeonOptions`).
  `checkRecipe` reports a `${services.<name>.<output>}` whose name or output doesn't exist, and
  anything written like a reference that isn't one (`${service.db.url}`, `$services.db.url`; "What
  an env value can name"). The sbx.yaml
  language server completes `${services.` with the recipe's names (read by `recipeServicesOf`, even
  from a recipe with other problems) and then that service's outputs, marking the secret ones. A
  service's account state is marked on its `service:` line (`serviceAccountNotes`, over the
  contract's `recipeServiceLocations`): the editor passes the offered services and accounts to the
  language server as its configuration, which turns them into diagnostics (information, warning,
  error) drawn in the theme's `--success`, `--warning` and `--destructive`. Anything that isn't
  connected is also summed up in one line under the editor, with a link to Settings → Services.
  None of it stops saving; starting a sandbox without the account is refused.

### In the sandbox operation, before the application starts

A resource is its own workflow, `ServiceResourceOperation`, laid out like `ImageOperation`; the
sandbox operation plans, starts them, and waits for them before anything of the app runs.

```
 ServiceResourceOperation { serviceResourceId, operationId, action: make | delete }
   make:   ReadResourceOperation ─▶ FindResource ?? CreateResource (location recorded)
           ─▶ WaitUntilReady (durable: polls status) ─▶ IssueCredentials ─▶ RecordReady
           a refusal anywhere ─▶ RecordFailed (error)
   delete: ReadResourceOperation ─▶ no location? FindResource ─▶ StartDelete ─▶ WaitUntilGone ─▶ Forget
           still failing after ten minutes ─▶ a dead letter with the location ─▶ Forget

 SandboxOperation (create; restart and resume the same)
   ReadSandboxSetup ─▶ PlanServices (pure: recorded resources + recipe → keep, reattach, detach, make)
   ─▶ RecordServiceResources (new rows creating; detached ones marked)
   ─▶ start ServiceResourceOperation(make) per resource to make  ┐ at the same time
   ─▶ CreateProviderSandbox ─▶ wait until running               ┘
   ── the application phase: the app is starting ──
   AwaitServiceResources ─▶ one refused: the application failed, "services.db: …"
      (a resume plans nothing: ReadServiceResourcesBeingMade, and it awaits what a create that was
      paused meanwhile still makes)
   ─▶ ReadOutputs (once; in memory, never journaled) ─▶ a resource that isn't ready: the
      application failed with its refusal, "services.db: …" (one refused before a resume shows
      here); then every ${services.…} has a value, or the application failed
   ─▶ checkout (no secrets in recipe steps) ─▶ stop ─▶ setup (with the outputs in its env)
   ─▶ start processes ─▶ RecordSucceeded ─▶ CheckHealth

 delete: destroy the VM ─▶ ServiceResourceOperation(delete) per resource, attached or detached,
         at the same time, awaited ─▶ RecordSucceeded
 by a person: delete a resource ─▶ ServiceResourceOperation(delete)
              reset a resource  ─▶ delete, then make it again from the recipe as it is now
```

- **Built (2026-11-30):** `service_resources`, `ServiceResourceRecord`, `servicePlan` (walked in
  `tools/service-plan`), `ServiceResourceOperation`, the sandbox operation's wiring and
  `/api/sandboxes/:sandboxId/resources` with the resources sheet. Where the build differs from the
  sketch above:

  ```
   SandboxOperation
     ReadSandboxSetup ─▶ RecordServiceResources  one transaction: plan, rows, and each
                         │                        ServiceResourceOperation(make) started
                         ▼                        (its message saved with the rows)
     CreateProviderSandbox ─▶ wait until running       the resources are made meanwhile
     ── the application phase ──
     AwaitServiceResources   a step that reads the rows until each operation let go of its row
                             (operation_id): ready, or failed with why
     ─▶ outputs read in memory ─▶ checkout (no service env) ─▶ setup, processes (with it)

   delete: destroy the VM ─▶ MarkServiceResourcesDeleting (deletes started in its transaction)
           ─▶ AwaitServiceResourcesDeleted (rows gone) ─▶ RecordSucceeded
  ```

  The resource operations are started detached, not as child workflows: started with the rows that
  call for them, they can't be lost between the two, and a person's delete or reset (started the
  same way from the API) outlives any sandbox operation. A resource row's `operation_id` fences its
  outcome: only the operation that owns it records ready or failed. A refused resource whose name the
  recipe drops holds nothing at the service and is forgotten; one still being made of another
  service keeps its name until its operation ends. Reset deletes the resource and makes a new resource
  from the recipe at the same time; the app gets it at its next restart.

- **PlanServices** is data in, data out, and checked like `SandboxMachine` (`tools/`): no recipe
  change ever deletes a resource; a name the recipe no longer names detaches it; the same name and
  service names it again and reattaches it; a name that switched service detaches the old one and
  makes a new one; options never cause a re-make.
- The VM and the resources are made at the same time; the app's own commands start only once both are
  there, so `application_state` is `healthy` only when the VM, the resources, `setup`, the processes
  and the processes' ports are, which is what an agent's harness reads. A resource that can't be made is the
  application's failure, not the sandbox's: the VM runs, and a restart tries again.
- Pause and resume leave resources alone: one still being made goes on through a pause, and the resume
  waits for it. A VM that fails to start leaves its resources with the sandbox.
- Outputs reach the VM as the app's env, and nowhere else sbx runs: `setup`'s, the processes' and
  the env file every shell in the VM reads (below, "The app's env in the VM"), never a recipe step or
  a template build. process-compose's config escapes every env value and command (`$` → `$$`, `\` →
  `\\`), so a password reaches the app as it is.

### The app's env in the VM

Whatever runs in a sandbox works with the env the app does: an agent's runner, `sbx ssh`, an
editor's terminal, a script someone starts by hand. Anything running there as the login user can
read every process's env already (`/proc/<pid>/environ`), so keeping the values from a shell hides
nothing; it only leaves an agent unable to run the app's commands (a migration, a test, a script that
calls the secret store). The machine is the boundary, and who gets in is decided before it
(`letsIn`, "Coding agents").

- **One file, written at every start.** `WriteApplicationEnv`, before `setup` on a start and before
  the processes on a resume, writes the app's env as it is then (the repository's variables under the
  recipe's `env`, service outputs filled in, `SBX_PREVIEW_URL_*`) to `~/.sbx/env`
  (`APPLICATION_ENV_FILE`), `export` lines quoted for a shell, mode 600, replacing the last one in
  one move, so a name dropped since is gone. The values reach the VM in the command's env, as a
  `Redacted`, and are redacted from its output like every service secret.
- **Every shell reads it,** through one hook, `/etc/sbx/application-env.bash`
  (`APPLICATION_ENV_HOOK`), which sources the file when it is there:
  - login shells (SSH sessions, editors' commands, sbx's own commands, the processes) from
    `/etc/profile.d/sbx-sandbox-env.sh`, after `sbx-env.sh`, so the app's env wins over the
    Dockerfile's `ENV`;
  - interactive ones from the last line of `/etc/bash.bashrc`;
  - an agent's runner through `BASH_ENV` (`start-runner.sh`), so every bash command it runs reads
    the file as it is then: the app's job starts beside the workspace, and a runner started before
    the file was written still gets it. A missing file is skipped without a word.
- **What already runs keeps its env.** A process's env is copied when it starts, so a running
  process sees a change only once restarted; a new shell or a runner's next command sees it at once.
  sbx's own commands export their inputs after the login shell read the file, so theirs win.
- **A step run again on a kept VM sees the last start's file.** A restart that keeps the VM and
  reruns the recipe's steps runs them in login shells, which read it; a template build never has
  one.

### What an env value can name

A recipe's `env` value is text, never run through a shell, with references sbx fills in. Anything
else in `${…}` is refused when the recipe is saved, so a typo or a shell habit (`${HOME}`,
`${PORT:-3000}`) fails in `sbx recipe check` and the editor, not as text the app gets.

| Reference                                           | Filled in                                             | When                                |
| --------------------------------------------------- | ----------------------------------------------------- | ----------------------------------- |
| `${services.<name>.<output>}`                       | the resource's output, secret ones included           | the app's start (`startEnvOf`)      |
| `${variables.<NAME>}`                               | a repository variable, inside a longer value          | the app's start; none fails the app |
| `${previews.<name>.url}`, `${previews.<name>.host}` | the sandbox's address for a port that opens a preview | `readSetup`                         |
| `${sandbox.id}`, `${sandbox.branch}`                | the sandbox's id, the branch its checkout is on       | `readSetup`                         |
| `$${…}`                                             | the text `${…}`                                       | the last pass                       |

- **Two passes.** `readSetup` fills in what the sandbox's row and recipe say (previews, the
  sandbox), which isn't secret and is journaled with the setup. The app's start fills in service
  outputs and variables in memory, never journaled, and turns `$${` into `${`; a value that names
  neither gets only that last step. Recipe steps never see a value that names an output or a
  variable, as before.
- **Checked where the recipe is.** `checkRecipe` (`envReferenceIssues`) knows the recipe's services
  and its ports that open previews, so a name that isn't there is an issue on its line. A variable
  lives outside the recipe, so a missing one fails the app's start, saying which, as a service
  output without a value does.
- **The editor completes them.** `${` offers the four kinds; `${previews.` the recipe's previews
  (`recipePreviewNamesOf`, even from a recipe with other problems) and then `url` and `host`;
  `${sandbox.` its facts; `${services.` as before.
- `SBX_PREVIEW_URL_<NAME>` stays: an app that reads it needs no recipe change.

### Infisical: a project per sandbox

Infisical has no branches, so a resource is a **project of its own**, made from the account's source
project and environment by copying its secrets: a copy as it was when made, which the source's later
changes don't reach, as a Neon branch doesn't. A project, not an environment in the source project,
because a machine identity's access is per project: an environment per sandbox would put the
sandboxes' identity in the source project, where only a custom role per environment would keep it
from the source's own environments, and an app that makes folders of its own (sbx does, one per
organization) would need more than that.

```
                Infisical
 SDK            distilled (@distilled.cloud/infisical, also the secret store's)
 key            Universal Auth client id + client secret (two parts), of a machine identity
                with the organization's Admin role that reads the source project
 settings       region (fixed: US, EU, or Other: a self-hosted URL)
                └▶ project (listed) └▶ environment (listed, dependsOn project)
 detect         the region that takes the key; the only project; the only environment
 shared         one organization identity per account key, sbx-sandboxes-<the key's client id>
 identity       (organization role no-access, Universal Auth with Infisical's defaults)
 resource       project sbx-<id suffix>, with one environment of the source's slug; the
                shared identity is its member (role member)
 location       url, sourceProjectId, environment, projectId, sharedIdentityId
                (recorded before 2026-12-15: identityId, a project identity of its own)
 credentials    a client secret of the shared identity described by the project's id;
                url, projectId, environment and the identity's client id beside it
```

- **Automatic from the key on.** The account form asks only for the identity's client id and
  secret. `detect` tries the key on US and EU (a self-hosted URL is typed in only when neither takes
  it), picks the project and environment when there is one of each, and otherwise lists them to pick
  from (sbx's own `sbx-…` projects left out). `check` makes and deletes nothing: it logs in and reads
  the source environment, and refuses the environment setting when the identity can't see it.
  Infisical has no call that answers whether an identity may create projects and manage other
  identities' Universal Auth, so a missing organization role shows on the first `create`, as a
  refusal that says which role to grant. Infisical's Member role may create identities but not
  attach Universal Auth to one or make its client secrets, and its free plan has no custom roles,
  so the account's identity needs Admin. After that nothing is set up by hand: each sandbox's
  project and environment, the shared identity and its memberships are sbx's.
- **One identity for every sandbox of the account.** Infisical's free plan allows five identities,
  people included, and projects without limit; an identity per sandbox reached that limit after two
  or three sandboxes (a paused one keeps its own). So the account's sandboxes share one organization
  identity, as a Neon account's branches share its key, and each sandbox gets a Universal Auth
  client secret of its own on it, revoked when the sandbox's resource is deleted. The trade-off: a
  sandbox's credential reads every other sandbox project of the account, each a copy of the same
  source plus what an app wrote there, never the source itself. Universal Auth's lockout (three
  failed logins in 30 seconds lock it for five minutes) is the identity's, so a sandbox that keeps
  logging in with a revoked secret locks out every sandbox of the account for that while.
- `create` makes what is still missing of the project, its environment, the shared identity (role
  `no-access` in the organization), its Universal Auth and its membership of the project (role
  `member`), so a replay finishes an interrupted one; `find` finds the project by its slug, the
  shared identity by its name and its membership of the project. Two creates at once can each make
  the shared identity; each then keeps the earliest of that name and deletes its own if it lost. An
  account re-keyed with another identity gets another shared identity; resources made before keep
  the one their location names.
- `status` copies what the project still lacks from the source (folders, then secrets in batches,
  never overwriting a key that is already there) and answers `ready` once nothing is missing. Copying
  only what is missing makes a replayed or interrupted copy safe, and never replaces a value the app
  wrote meanwhile.
- `credentials` revokes the resource's client secrets (those described by its project's id) and makes
  one, so a replayed `IssueCredentials` replaces the secret it made and lost, as PlanetScale's
  password does, and no other sandbox's secret changes. The secret's id isn't in the location: the
  location is recorded before credentials are issued, and a replay replaces the secret.
- `delete` revokes the resource's client secrets, then hard-deletes the project, which ends the shared
  identity's membership of it; the shared identity stays. It refuses a project whose slug isn't one
  sbx made; a project or secret that is already gone succeeds.
- A location recorded before the identity was shared names the project's own identity
  (`identityId`); the client decodes either shape, and for the old one `credentials` replaces that
  identity's secrets and `delete` deletes it with the project, as before. An operation in flight
  across the change keeps the location its journal holds, since journaled locations are plain
  string records.
- A recipe uses it like every service, `service: infisical` under `services:`, and names the
  outputs it wants in `env`. It takes one option, `from`, an environment slug of the account's project
  to copy instead of the account's; left out, the account's. The outputs, matching what sbx itself
  reads:

  | output         | secret | what                                  |
  | -------------- | ------ | ------------------------------------- |
  | `url`          | no     | the Infisical the project is on       |
  | `projectId`    | no     | the sandbox's project                 |
  | `environment`  | no     | its environment's slug (the source's) |
  | `clientId`     | no     | the shared identity's client id       |
  | `clientSecret` | yes    | this sandbox's client secret for it   |

- `@distilled.cloud/infisical` may be imported by `secret/` and `service/client/infisical/`
  (`vite.config.ts`), and Infisical may be named there, in the registry and in the contract's
  literal (`tools/vendor-checks`). The secret store and the service stay apart: the service only
  ever uses the organization's own key, never sbx's `sbx-server` identity.
- **Checked against a self-hosted Infisical** (the one `bun run infra:up` starts): `create` twice
  gives one project; the copy has every secret of the source, nested folders included, with the
  same values; the sandbox's identity logs in with the newest client secret, not the revoked one,
  and can't read the source project; `delete` twice succeeds, after which `status` answers `gone`
  and the identity can't log in. With the shared identity (2026-12-15, Infisical v0.167.4): two
  concurrent creates leave one identity, `no-access` in the organization; each sandbox's secret logs
  in, a replayed `credentials` revokes only that sandbox's earlier secret, a sandbox's credential
  reads the other sandbox's project but not the source, a delete revokes only its own secret and
  keeps the identity; an old location's `status`, `credentials` and `delete` still work, and its own
  identity is deleted; an account identity with the Member role is refused with the Admin message.
  Not checked: Infisical Cloud.

### Dead letters

`dead_letters` holds parked deletes of VMs and of resources. Its target is a union, in the stored
record and in the API (`target: Connection { connectionId, providerId, name } | ServiceAccount {
serviceAccountId, serviceId, name }`), and a check pairs each action with its target
(`destroy_provider_sandbox` with a connection, `delete_service_resource` with a service account). A
resource's dead letter keeps its recorded location; retrying it starts `ServiceResourceOperation(delete)`
with that location.

**Built (2026-11-30).** A resource's delete retries a retryable failure for ten minutes; a refusal (a
branch sbx didn't name) or a failure past that is parked at once, with the location and the resource's
name in the recipe, and the resource's row is forgotten so its sandbox's delete can finish. A row
can't outlive its sandbox, so a retry starts `ServiceResourceOperation` on a `ParkedResource` target
(the dead letter, its service account and the location) instead of a resource's row: the same
start delete and wait until gone, with the same ten minutes of retries, and the dead letter is
removed only once the workflow saw the resource gone; otherwise it records the attempt and stays
parked. The API's dead letter carries
`target` and a `subject` (the VM's external id, or `services.<name>`). A service account with
parked resources can't be removed.

```
 ServiceResourceOperation(delete)
   StartDelete ─▶ WaitUntilGone ─────────────────────────────▶ Forget
        │ refused, or still failing after ten minutes            ▲
        └──▶ ParkDeadLetter (service account, location, name) ───┘
 Settings → Dead letters: Retry
   ─▶ ServiceResourceOperation(ParkedResource: dead letter, service account, location)
        StartDelete ─▶ WaitUntilGone ─▶ dead letter removed
             │ still failing after ten minutes
             └──▶ the dead letter records the attempt and its error, and stays
```

### The web app

- **Settings → Services** (`src/services/`, `?settings=services`), like Settings → Connections:
  - Each offered service, with its account if the organization has one: key status, its settings,
    when the service is unavailable, Check, Replace key, Remove (disabled, with why, while the
    account has resources or dead letters).
  - Adding an account: paste the key (one input per key part); sbx detects what it can and fills
    the settings; a "listed" setting is a picker loaded with the key (Neon's projects), a "fixed" one
    a picker of its choices (a region, with Other for a URL); Save checks with the service and shows
    a refusal on the field it is about.
  - A setting the key reveals comes after Check key, filled in: every "listed" one, and a "fixed" one
    marked `detected` (Tinybird's region).
- **Get started and the setup guide** (`src/onboarding/needed-services.tsx`) list every service the
  recipe names at once, once each; a row opens in place to the same form.
- **A sandbox's resources** (in its row's menu, a sheet like its history): each resource's name, service,
  status (making, ready, failed, detached, deleting), its outputs that aren't secret and its error;
  Delete (detached ones first, with what it costs to keep them), Reset (confirm: the data in it goes).
  A sandbox row shows a badge when it has detached resources.
- **The recipe editor**: completions, hover and errors for each service's options and for
  `${services.…}` references, as above; an issue for a service without an account links to Settings
  → Services.
- **Settings → Dead letters**: a resource's dead letter says what it was and on which service.

Screenshots of each, light and dark, go with the pull request that adds it, as for every web change.

### Where the code goes, and what checks it

```
packages/contract/src/service/       ServiceApi.ts, fields.ts (service recipe definitions), errors.ts
apps/server/src/external/calls.ts    the call layer shared with providers and the secret store
apps/server/src/secret/              the shared key lifecycle (connections and service accounts)
apps/server/src/service/
  schema.ts, ServiceResourceRecord.ts, servicePlan.ts
  ServiceAccount.ts, ServiceHandlers.ts
  ServiceResourceOperation.ts        the workflow's definition
  client/                            ServiceClient.ts, ServiceError.ts, makeServiceClient.ts, <id>/
  operation/                         ServiceResourceOperationSteps.ts, runServiceResourceOperation.ts
apps/server/src/sandbox/             PlanServices, AwaitServiceResources, ReadOutputs; resources at
                                     /api/sandboxes/:sandboxId/resources (list, delete, reset)
apps/web/src/services/               Settings → Services
apps/web/src/sandboxes/              the resources sheet
```

- Only `service/client/<id>/` imports a service's SDK, and no service is named outside its folder,
  the registry and the contract's definitions (`vite.config.ts`, `tools/vendor-checks`).
- `servicePlan` is walked against its rules in `tools/`, as the sandbox machine is.

**Later:** a job that compares each account's resources at the service with the recorded ones (`find`
over the account, for resources whose create answer was lost before anything was recorded), pausing
resources with paused sandboxes where a service can, and Supabase's persistent branches.

## Repository variables (designed 2026-12-14)

A repository's **variables** are env its every sandbox gets, as a Vercel project's environment
variables are: set once on the repository's page or with the CLI, and added to each sandbox without
the recipe naming them. They hold what is the same for every sandbox and that no service makes: a
payment provider's test key, a development GitHub App's keys, a feature flag. What differs per
sandbox (a database URL) stays a service's output, named in the recipe's `env`.

- **Every value in the secret store.** Each variable's value is a secret named after its id in the
  organization's folder; Postgres holds only its name, type and who set it when. One place for
  values means one write path, and changing a variable's type moves nothing.
- **Config or Secret, as Vercel's types.** The type only says whether sbx answers the value back:
  members read a Config value on the page (behind Show) and with `sbx env list`; a Secret's is never
  answered again, so the page shows its name, type and when it was set, and Edit replaces it. A new
  variable is a Secret unless the person picks Config.
- **Added to every sandbox, at every start.** The sandbox operation reads them once, in memory, with
  the service outputs (`ReadOutputs`, never journaled), and passes them in `setup`'s and the
  processes' env and the VM's env file ("The app's env in the VM"). Never in recipe steps or a
  template build, so no template holds one. A change
  reaches a running sandbox on its next restart or resume, which the page and the CLI say. Delivering
  one live comes later (`sandbox.deliver_env`).
- **The recipe's `env` wins** over a variable of the same name, since it is what the repository's
  own branch says.
- **Not hidden from members.** Anyone who can change the recipe or get into a sandbox can print a
  Secret's value, so Secret keeps it out of the database, the journal, logs and the web app, not
  away from the organization's members. Pull request sandboxes get them only for a head a member
  vouched for, and a fork never runs, as now.

```
 Repository page, Variables card / sbx env set
   ── PUT /api/repositories/:repositoryId/variables/:name ──▶ RepositoryVariable.set
                                         ├─▶ row: name, type, updated by (Postgres)
                                         └─▶ its value: /<organization id>/<variable id>
                                             (secret store)
 SandboxOperation (create, restart, resume)
   ... AwaitServiceResources ─▶ ReadOutputs: service outputs and the repository's variables, in memory
   ─▶ env = variables, then the recipe's env over them (its ${services.…} filled in)
   ─▶ checkout ─▶ setup (env) ─▶ processes (env)
```

**Table**

```
repository_variables   id (repository_variable_…), organization_id, repository_id → repositories,
                       name (an env name), type (config, secret), updated_by_user_id, timestamps
                       unique (repository_id, name)
```

- Setting a variable writes the row first (the id stays on a replacement), then the value, as the
  key lifecycle does; a row whose value is missing is shown as not set and left out of the env, and
  setting it again repairs it.
- Listing reads the folder's names once and a Config's value for each Config variable; removing
  one deletes its value, then its row.
- Removing a repository removes its rows, then their values.
- At most 100 per repository, each value at most 64 KiB (a PEM key fits).

**API, CLI and web app**

```
GET    /api/repositories/:repositoryId/variables          names, types, Config values, updated by
                                                         and when
PUT    /api/repositories/:repositoryId/variables/:name    { value (Redacted), type }
POST   /api/repositories/:repositoryId/variables/import   { variables: [{ name, value }], type }
DELETE /api/repositories/:repositoryId/variables/:name

sbx env list <repository>
sbx env set <repository> <NAME> [--type config|secret]    the value from stdin, never an argument
sbx env import <repository> .env [--type config|secret]   every line of a dotenv file
sbx env remove <repository> <NAME>
```

The repository's page has an Environment Variables card, laid out like Vercel's: the add form on top
(Key and Value rows, Add Another, Import .env, a paste of a whole `.env` into a key that fills the
rows, and the Config or Secret choice), then a searchable list with each variable's type, its value
hidden (a Config one behind Show, a Secret one never), and Edit and Remove. The web app and the CLI read a `.env` with the contract's `dotenvVariablesOf`, so a
file with a bad line imports nothing. Variables are part of the repository feature
(`RepositoryVariableApi`, `repository/RepositoryVariable.ts`, `repositories/variables-editor.tsx`), since
removing a repository removes them; any member can set and remove one, as any member can change the
recipe.

**Later:** organization variables shared by every repository and a person's own; a value for pull
request sandboxes apart from people's (Vercel's Preview and Development); the shells `sbx ssh` opens,
which get the recipe's `ENV` but not its `env` today, getting both; live delivery.

## Previews (designed 2026-12-02)

A **preview** is a port of a sandbox's VM that sbx serves at its own address under one preview
domain, so a person, a script or an agent opens the running app without knowing which provider
runs it. sbx's server is the proxy: it finds the sandbox from the host name, checks who may open
it, wakes a paused sandbox, and forwards the request to the provider's own address for that port.
Every provider already serves a VM's ports over HTTPS, and sbx only has to reach that address and
hold its token (owner, 2026-12-02). The app is reached as a dev server on another machine is: what
that asks of it (every address, any `Host`, its own address from `env`) is the recipe's to give, and
the recipe guide says how (owner, 2026-12-19; "No relay in the VM", below).

### Addresses

`SBX_PREVIEW_URL` (server config) gives the scheme, the preview domain and the port; locally it is
`http://localhost:8080`, since browsers send every `*.localhost` name to this machine. A preview's
host is one label under the preview domain, `<name>-<id>.<preview domain>`, so one wildcard DNS name
and one wildcard certificate cover every preview. The names are the ports the recipe's processes
list; each gets its own address:

```yaml
processes:
  web:
    run: bun run --cwd apps/web dev
    ports:
      web: 5173 # web-<id>
  api:
    run: bun run --cwd apps/api dev
    ports:
      api: { port: 8080, health: /health } # api-<id>
  sync:
    run: docker run --rm -p 3000:3000 electricsql/electric
    ports:
      electric: { port: 3000, health: /v1/health, preview: false }
```

A port is listed under the process that listens on it, with its health path, so the health check
and the preview wait for the same thing (owner, 2026-12-04): a preview opens once its own port is
up, not once the whole app is, and a recipe that names the wrong port fails its health check
instead of leaving the preview waiting. `preview: false` keeps a port that is only checked out of
the previews.

Only the ports the recipe names are served (owner, 2026-12-02). Previews are public by default, so
serving any port would put every HTTP service in the VM within reach of whoever holds a link: a
debugger's WebSocket (Node's on 9229 runs code), a database's admin page, a framework's dev
endpoints, and a server bound to 127.0.0.1 doesn't escape it, since providers reach loopback
ports too. Each port has one address, so an app's OAuth callbacks, CORS origins and cookies have
one host to name. Who may open the previews isn't in the recipe: once the recipe is read from each
branch's `.sbx/`, a branch could otherwise make its own previews public, so it is a repository
setting in sbx (below).

- `<id>` is the sandbox id without `sandbox_`: 26 lowercase base32 characters. A host label has at
  most 63 characters, so `checkRecipe` limits a preview's name to 36.
- Previews are separate origins: a page on `web-<id>` that calls `api-<id>` needs CORS for it
  (`SBX_PREVIEW_URL_WEB` names the origin), and on a private repository each host signs in on its
  own, which a page's `fetch` can't do. A frontend whose dev server proxies `/api` to the API
  inside the VM needs neither.
- The address stays the same through pause, resume, restart and a replaced VM, and ends with the
  sandbox. `GET /api/sandboxes` answers each sandbox's previews (`previews: [{ name, url }]`), and
  the web app links them on the sandbox's row.
- The preview domain shouldn't be under the web app's domain: an app in a preview could set a
  cookie for the parent domain, which the web app would then receive. (Better Auth's cookie is
  host-only, so a preview can't read it either way.)

### Who may open one

A repository's `preview_access` decides for all its sandboxes: `public`, the default (anyone with
the link), or `organization` (members of the sandbox's organization, signed in). It is changed on
the repository's page and with `PUT /api/repositories/:repositoryId/preview-access`. Each preview
host gets its own cookie, so a person signed in to sbx in that browser never types a password:

```
 GET https://<label>.<preview domain>/path               no preview cookie
   └─302─▶ <web origin>/api/previews/sign-in?host=<label>&path=/path
             signed out ─▶ /sign-in?redirect=… and back here
             signed in ─▶ a one-time token of Better Auth's (one-time-token plugin): stored
                          hashed, for one minute, standing for the person's session
   └─302─▶ https://<label>.<preview domain>/.sbx/sign-in?token=…&path=/path
             the token, redeemed once (verifyOneTimeToken) ─▶ the person
             not a member of the sandbox's organization ─▶ "You don't have access" (403)
             a member ─▶ Set-Cookie __Host-sbx_preview: this host only, HttpOnly, Secure,
                         SameSite=Lax, Path=/;
                         sealed by Auth.seal (Better Auth's encrypted JWT, as for its own
                         cookie cache), naming the person and the sandbox, for 24 hours
   └─302─▶ /path
```

- The web app's origin only learns who the person is and hands out the token; the preview's host,
  which knows the sandbox, decides whether they may open it.
- A token stands for the person's whole session, so only sbx's server makes and redeems them:
  Better Auth's `/one-time-token/*` paths are disabled over HTTP (`disabledPaths`), and `auth.api`
  calls them directly. The token only ever goes to a preview's own host, which sbx serves.

- A script or an agent sends a personal API key in `x-api-key` instead (Better Auth's API key
  header, `enableSessionForAPIKeys`), so the app's own `Authorization` header reaches the app.
- The cookie's person is checked against the organization's members on every request (cached for
  a minute, through `Auth`), so someone removed from it loses access within a minute and gets a
  403 instead of being sent to sign in again.
- sbx removes its own cookie and `x-api-key` before forwarding, on public previews too, and drops
  an app's `Set-Cookie` for that name.
- The cookie is `__Host-sbx_preview` over HTTPS. Previews share one domain that isn't on the Public
  Suffix List, so one preview's script could set `sbx_preview` with `Domain=<preview domain>` for
  every other preview: that opens nothing (the cookie is sealed and names one sandbox), but it
  shadows the real one and loops the person through sign-in. A browser refuses a `__Host-` cookie
  with a `Domain`. It takes the prefix only on a `Secure` cookie, so plain HTTP (local development)
  keeps `sbx_preview`.

### What a request does

```
 request on <label>.<preview domain>      workerHttp.ts sends a preview host's requests to its own
   │                                      router, PreviewRoutes, by Host: the app's router matches
   │                                      paths, and every path here is the previewed app's
   ├─ GET /.sbx/sign-in ─▶ the token redeemed (the sign-in above), open to everyone
   ├─ every other path ─▶ PreviewAuthentication, a route middleware, as Authentication is for
   │    /api: public, or a valid preview cookie or x-api-key of a member, else the sign-in
   │    above, a 401 or a 403; it provides PreviewVisitor (who the request wakes the sandbox as)
   ├─ Preview, the proxy: PreviewRoute: label ─▶ sandbox and port; its state, external id,
   │                connection, preview access, recipe and tunnel, in one query
   │                (SandboxStore.previewRouteOf), shared with the access check and kept in the
   │                data center's cache for 30 s while the app serves (PreviewRouteCache); read
   │                again before any call that could wake the VM, and dropped by a request that
   │                can't reach the port or names a preview the recipe doesn't
   ├─ state:
   │    running                           ─▶ forward
   │    paused                            ─▶ resume (as the person, or as sbx for an anonymous
   │                                         visitor) ─▶ retrying page
   │    creating, resuming, restarting,
   │    updating, pausing                 ─▶ retrying page
   │    failed                            ─▶ failed page (502)
   │    deleting, or no such sandbox      ─▶ not found page (404)
   └─ forward: a port with a health path, until GET <health path> succeeded ─▶ retrying page
                 (remembered in the data center for 5 minutes, or until a request finds the port
                 closed, which also drops the route)
               the use recorded before forwarding, once a minute per data center; through the
                 tunnel, the provider told after the answer (ProviderClient.extendLifetime)
               the port's endpoint (cached in the isolate) ─▶ the tunnel's hostname, or the
                 provider's private address for the port
                 the provider's answer for a port nothing listens on ─▶ retrying page
                 any other answer (the app's 401, its own error) ─▶ the client, as it is
```

- **Read once per data center.** A Worker's requests spread over many isolates, so an isolate's own
  cache was seldom warm (measured on staging, 2026-12-19: 40 requests 100 ms apart, none answered
  from it), and each request paid four sequential queries, about 100 ms each from a European data
  center to the database in `us-east-1`. The route, the port's readiness and a person's
  membership are kept in Cloudflare's Cache API (`cache/EdgeCache.ts`), which the data center's
  isolates share, and so is when the sandbox's use was last written: a serving sandbox's preview
  through its tunnel asks the database and the provider about once a minute per data center. Only
  what holds no credential is kept there: a provider's endpoint stays in the isolate. A change of
  preview access, or of the previews the recipe names, is seen within 30 s (a newly named one at
  once), a removed member within a minute.
- **A kept route never wakes a VM.** At some providers resolving a port's endpoint resumes a paused
  VM (E2B's connect), so it reads the sandbox past the cache first and gives up when it no longer
  runs on that VM; keeping a VM up through the tunnel sets its timeout, which never resumes one.
- **Every client gets the retrying page** while the sandbox or the app isn't there yet, so a browser
  shows it and a script still sees its status. It shows the way to the preview in three steps: the
  sandbox (creating, restarting, updating, waking), the app (setup and processes starting), then
  the preview's port: its health path answering with a success status, as the recipe lists it
  under the port's process, or any answer of the app's without one. The page waits for that port
  only, so a preview opens while other processes are still starting, and a dev server isn't shown
  while it answers with its own errors before it is up. On the way it answers 503 with
  `Retry-After: 2`; a failure stops at its step (the sandbox failed, the app failed to start or
  stopped) and answers 502 with a link to the sandboxes in sbx, never the failure's output. The
  page polls `/.sbx/status` (the state, the step, and whether the port is up; a poll never wakes
  a sandbox), backing off to every five seconds, and loads the exact URL again (path, query and
  hash) once the step changes, once the port answers, or once the sandbox is paused, so that load
  wakes it. A WebSocket upgrade can't show a page: it gets the 503, and the app's own client
  reconnects, as Vite's hot reload does.
- `resume` while `resuming` or `running` changes nothing (the machine's "already done"), so a burst
  of requests to a paused sandbox starts one resume.
- The pages are the server's own small HTML, light or dark as the browser prefers. They name the
  sandbox's repository and state, never a failure's output, which only the web app shows, to members.
- Streaming bodies pass both ways unbuffered, and WebSockets are carried end to end, text frames as
  text and with the subprotocol the client asked for (Vite's `vite-hmr`): HTTP through Effect's
  `HttpClient`, a WebSocket accepted as a Worker's `WebSocketPair` and opened to the provider
  through `fetch`'s upgrade, which takes headers (`http/webSockets.ts`).

### Reaching a port at the provider

sbx reaches a preview's port through the provider: each provider has a private address for a port
of a running VM, which answers only requests that carry its token. sbx's server opens no SSH
connection of its own; SSH is the CLI's and the relay's ("Getting into a sandbox").

`ProviderClient` has `portEndpoint({ externalId, port })`: the provider's origin for the port and
the headers and cookies that let sbx in (`Redacted`); `isPortClosed(answer)`: whether an answer
(its status and, for a 502, its body) is the provider's own for a port nothing listens on; and
`reservedPorts`, the provider's own services in every VM, which sbx never forwards, since the
endpoint's token can open them too and a preview can be public.

```
 Preview ─ the sandbox's route (PreviewRouteCache) ─ the port's endpoint, cached five minutes by
   │         connection, external id, revision and port: a new VM or a state change asks again
   │           Connection.clientFor ─▶ ProviderClient.portEndpoint ─▶ { origin, headers, cookies }
   ▼
 PreviewProxy ─ HTTP: Effect's HttpClient (fetch) ─────────▶ <provider origin><path>
              ─ WebSocket: fetch with Upgrade (Workers) ───▶ ws(s)://<provider origin><path>
                 the client's headers and cookies, minus sbx's ─┐
                 the endpoint's headers and cookies ────────────┴─▶ provider's proxy ─▶ the app's port
   ◀─ the answer: a 502 read whole, for isPortClosed
        closed ─▶ the endpoint forgotten ─▶ retrying page
        anything else ─▶ the client, without the endpoint's headers and cookies
```

| Provider  | Address                                                                                                                                                                 | How sbx gets in                                                                                                             | Nothing listens                              | Reserved ports                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------- |
| E2B       | `https://<port>-<external id>.<domain>`, any port; created with `network.allowPublicTraffic: false`, so the port answers 403 without the token                          | `e2b-traffic-access-token`, from `connectSandbox` on a running VM                                                           | 502, "port is not open" or "Port closed"     | envd's 49983 (its own token guards it) |
| Boat      | `hostPort` for each port (idempotent), with Boat's loopback relay (`localhost`) only for a server that listens on loopback alone, read from `/proc/net/tcp*`            | the port's token in Boat's `_port_auth` cookie (the `_token` its URL carries)                                               | 502, "upstream unavailable"                  | 22, 6080, 8090, 8911, 47984–48010      |
| Daytona   | `getPortPreviewUrl`, any port; sandboxes are created private                                                                                                            | `x-daytona-preview-token`, and `x-daytona-skip-preview-warning` for its interstitial                                        | 502 (not checked against a live sandbox)     | 22222, 2280 (its toolbox), 33333       |
| Modal     | `sandboxCreateConnectToken` for each port                                                                                                                               | the connect token in Modal's `_modal_connect_token` cookie, so `Authorization` stays the app's                              | 502 (not checked against a live sandbox)     | none                                   |
| Vercel    | a public route of the sandbox (`updateSandbox`'s `ports`, at most 15), added the first time a preview asks; one at a time per client, since an update replaces the list | none: the route is public                                                                                                   | 502, `SANDBOX_NOT_LISTENING`                 | none                                   |
| boxd      | a proxy per port (`p<port>`) with boxd's sign-in turned on                                                                                                              | `authorization: Bearer <key>`, a member key: boxd's proxy refuses an org key, and it replaces the app's own `Authorization` | 502                                          | none                                   |
| Sailboxes | a public listener per port                                                                                                                                              | none: the listener is public                                                                                                | 502, "connection refused", after 120 s       | 22, 10000, 10001, 15001, 15002         |
| Beam      | `expose` with `protected: true` for each port, once; its URL is in the VM's `urls`                                                                                      | `x-beam-vm-token`, from `access-token`                                                                                      | 502, "Backend route unavailable", after 10 s | 2222, 7681                             |

- sbx forgets an endpoint whose port answers closed, or that the provider couldn't reach: how the
  port listens decides Boat's relay, so a server that binds later gets an endpoint of its own. On
  Boat, resolving an endpoint runs one command in the VM (it reads the kernel's socket tables and
  holds only the port), so it runs when an endpoint is resolved, not on each request.
- E2B hands out a VM's traffic token only when the VM is created or connected, so the E2B client
  asks `connectSandbox`, with the sandbox's full lifetime so it doesn't shorten it; the token stays
  in the server's memory, never in Postgres or a journal.
- A server bound only to 127.0.0.1 is reached on E2B (its agent forwards loopback ports) and on Boat
  (through Boat's relay); Daytona's proxy doesn't reach one and Modal's is unchecked. The app sees the
  provider's host in `Host`, since each provider routes by it, and the preview's in
  `X-Forwarded-Host` and `X-Forwarded-Proto`. A dev server that checks `Host` (Vite) must allow the
  provider's.
- A request from the preview's own pages (its `Origin` is the preview's, or `Sec-Fetch-Site` is
  `same-origin`) goes without `Origin` and the `Sec-Fetch-*` headers: Boat's proxy refuses a write
  or a WebSocket with a browser's `Origin` that isn't its own host, and one with any
  `Sec-Fetch-Site`, `same-origin` included (403 "cross-origin request denied", 2026-12-19), and a
  non-browser client sends neither. `Referer` stays the preview's URL, which Better Auth checks when
  there is no `Origin`, against its `baseURL`: the preview's address, from the recipe's `env`.
  Another site's `Origin` and fetch metadata stay, so the provider or the app refuses it.
- A `Location` to the provider's address comes back as the preview's. A path never chooses the
  host: one starting with `//` stays a path at the provider's origin. The app's own addresses come in
  its env, `SBX_PREVIEW_URL_<NAME>` for each preview the recipe names, for its allowed origins and
  callbacks, or wherever the recipe's `env` names `${previews.<name>.url}` or `.host`.
- The app's `Set-Cookie` for sbx's cookie or the endpoint's is dropped, and so is a response header
  named like one of the endpoint's. Every other cookie loses its `Domain` and stays on the
  preview's own host: until the preview domain is on the Public Suffix List, browsers treat every
  preview as one site, and a `Domain` cookie would reach the others. A cookie the page's own script
  sets through `document.cookie` never passes sbx; only the list keeps that one apart.

### No relay in the VM (2026-12-19)

From 2026-12-15 to 2026-12-19 every VM ran a relay of sbx's (Caddy on 29024, `StartPreviewRelay`)
that asked the app for each preview request as `localhost:<port>`, so a server bound to loopback or
one that checks `Host` answered with no change in the recipe. It traded one per-app setting for
three exceptions of sbx's: the relay rewrote `Origin` to `http://localhost:<port>`, so sbx had to
set `BETTER_AUTH_TRUSTED_ORIGINS` in every app's env, and the Worker had to rewrite `Origin` again
for the provider, which Boat's origin check refused (every sign-in through a preview failed,
2026-12-18). Previews of a coding agent's own (Amp's portals) never pass through it either. The
owner removed it (2026-12-19): the request goes straight to the provider's address for the port, as
before 2026-12-15, and the recipe guide's "Previews: what the app sees" tells the agent writing the
recipe what the app gets and what it may need: listen on `0.0.0.0`, accept any `Host`, take its own
address from `${previews.<name>.url}`. A change the app needs for it is made on a branch, behind a
setting the recipe's `env` sets, and checked in a sandbox on that branch.

```
 browser ─▶ Preview (Worker) ─▶ provider's proxy for the port ─▶ the app on 0.0.0.0:<port>
            Host: the provider's address for the port
            X-Forwarded-Host, -Proto: the preview's address, https
            Origin, Sec-Fetch-*: dropped from the preview's own pages; another site's kept
            Referer: as the browser sent it
            the endpoint's credentials added; sbx's cookie and API key removed
          ◀─ Location at the provider's address ─▶ the preview's; Set-Cookie without Domain
```

A VM still running the relay keeps it until its next boot; nothing sends it requests, and 29024 is
no longer sbx's.

From 2026-12-08 to 2026-12-14 previews went over SSH instead, a channel to the port on one SSH
connection per VM; measured then on E2B, from Germany through a local server, 2026-12-07:

| A keep-alive app (HTTP/1.1)      | the provider's address | over SSH     |
| -------------------------------- | ---------------------- | ------------ |
| one request, p50 / p95           | 197–203 / 603–622 ms   | 236 / 248 ms |
| 100 × 4 KB, 6 at a time          | 3.6–4.3 s              | 4.1–4.4 s    |
| 100 × 4 KB, 50 at a time         | 1.3–1.6 s              | 0.5–0.76 s   |
| 20 MB                            | 4.3 MB/s               | 4.1–4.5 MB/s |
| a WebSocket echo, round trip p50 |                        | 236 ms       |

The provider's address is back because it needs no SSH client in sbx's server and no connection
held per VM; the SSH path's single answer for a closed port and its reach to loopback servers on
every provider went with it.

### The guard token, for providers whose ports are public (2026-12-22)

Vercel and Sailboxes publish every port of a sandbox at a public URL, sbx's own included: websocat
(SSH's relay) and process-compose's API. Their previews are public, which the owner accepted; the two
ports that run commands are guarded by a token instead, on every provider alike, so a provider with
private ports keeps a second lock.

The token is `SandboxCredential.guardTokenOf(sandboxId)`: an HMAC of the sandbox id under a key
derived from the server's `BETTER_AUTH_SECRET` (HKDF), so sbx recomputes it and stores none. The operation's `StartSsh`
step passes it as `SBX_GUARD_TOKEN` (a `Redacted` env value, never an argument); `start-ssh.sh`
writes it to `~/.sbx/guard-token` (mode 600) and starts websocat with `--restrict-uri "/<token>"`,
and every script that starts or asks process-compose sets `PC_API_TOKEN_PATH` to that file.

```
 SshRelay ─ wss://<port endpoint>/<token> ────────▶ websocat --restrict-uri "/<token>" ─▶ sshd, 127.0.0.1
                                                     any other path: refused (400)
 Processes ─ http(s)://<port endpoint>/…  ─────────▶ process-compose API (PC_API_TOKEN_PATH)
             X-PC-Token-Key: <token>                  no or wrong header: 401
              (websocatRequestOf adds it)
 the token: guardTokenOf(sandboxId) = HMAC(HKDF(BETTER_AUTH_SECRET), sandbox id), recomputed, never stored
```

The token is fixed for the sandbox's life, so it must not leave the VM: `start-processes.sh` unsets
it before process-compose starts the app, which inherits its environment, and the server's errors
never carry the URL it is in. Inside the VM it is no secret from the login user, who already holds a
shell; websocat's arguments show it to the VM's other users too, since websocat 1.x takes the path
only as an argument. Both scripts write the file whole and move it into place: process-compose reads
it once as it starts and runs unguarded on an empty one, so `start-processes.sh` checks it first.

Both read the token only as they start, and a resume that kept memory finds them still running, so
each records a hash of the token it started with (`~/.sbx/websocat-guard`,
`~/.sbx/process-compose-guard`). When the hash differs from the current token (sbx's secret
rotated, two stacks with different secrets on one database, or a VM started before the guard),
`start-ssh.sh` replaces websocat, ending its connections, and `start-processes.sh` stops
process-compose with TERM, which stops its processes, and starts it again. Without that, the old
listener refuses every request: SSH gets 400, and a refused process-compose reads as not running,
so a second one would start beside it. `stop-processes.sh` stops one that refuses its token the
same way.

### A tunnel per sandbox (2026-12-19)

The provider's proxy is slow for a dev server's many small requests: a sign-in page's 73 module
files took 6.7 s through it, 0.25 s inside the VM. So each running sandbox gets a Cloudflare Tunnel
its VM dials out to, and previews reach the app's ports through it; the provider's proxy stays as the
way when a sandbox has none.

```
 browser ─▶ Preview (Worker, on the preview zone's route) ─▶ Tunnel.endpointOf(route's tunnel, port)
              connected ─▶ fetch https://t-<label>-<port>.<preview domain>   (same zone: no Worker
                             route; never cached) ─▶ Cloudflare's edge ─▶ cloudflared in the VM
                             (dialled out, QUIC 7844) ─▶ http://localhost:<port>, Host: localhost:<port>
                           and ProviderClient.extendLifetime (E2B: its timeout set), once a minute
              none ─▶ the provider's proxy, as above

 StartTunnel (first in the SandboxApplication job, after a create, restart or resume; no operation
   waits on it; each call and the command tried 3 more times when retryable)
   Tunnel.open: no preview ports, or no room under the cap ─▶ close it; none
     ─▶ reserve: the row's ports, not connected, under a lock that counts every row's ports
     ─▶ the tunnel, found by name or created (again, when Cloudflare lost it)
     ─▶ its ingress, a hostname per preview port ─▶ a proxied CNAME per hostname
     ─▶ the connector's token ─▶ start-tunnel.sh, the token only in its env
   registered ─▶ connected: previews use it      didn't ─▶ closed; previews stay on the provider
 CloseTunnel (a delete, once its VMs are gone) and TunnelClose (its own queue, tunnel:<id>)
   ─▶ not connected ─▶ the tunnel's connections, the tunnel, the hostnames, the row
 TunnelIdleClose (hourly) ─▶ a TunnelClose for each paused sandbox nobody used for 12 hours, which
   checks again that it is idle and the same tunnel ─▶ removes this stage's tunnels no row names
```

- **Who reaches a tunnel.** Only the Worker. Cloudflare doesn't run a zone's Worker routes for a
  Worker's own request to the same zone, so the Worker's fetch goes to the tunnel; any request from
  elsewhere (a browser, another zone) meets the preview route, which answers 404 for a hostname that
  isn't a preview. The hostname's label is random, and the zone's wildcard certificate keeps it out
  of certificate logs, so nobody can find a sandbox's tunnel even were the route gone. No Access
  application stands in front of it (measured, 2026-12-19: a same-zone fetch reached Vite, a
  `workers.dev` Worker's and a browser's got the route's 404). The Worker's fetches ask Cloudflare
  not to cache (`cacheTtlByStatus`), since the hostname is in its own zone, whose cache would keep a
  dev server's files.
- **Only when it's up.** `connected` is set once the connector registered, and cleared when the
  tunnel is opened again or closing: a route read after that sends a tunnel that half opened, or
  is being closed, no preview, and a route kept from before is dropped by the first request that
  finds its connector gone (Cloudflare's 530). A pid file names the connector with the boot it started in, so a VM
  that booted again starts a new one.
- **What the app sees.** `Host: localhost:<port>` (tunnel's `httpHostHeader`), which every dev
  server's host check lets in, and the preview's address in `X-Forwarded-Host` and
  `X-Forwarded-Proto`, as through the provider. A redirect the app builds to `localhost:<port>` (or
  `127.0.0.1`) comes back as the preview's address. Cloudflare's own 502 page (cloudflared can't
  reach the port) and its 530 (no connector) read as closed; the app's own 502 reaches the browser.
- **Closing.** Only a paused sandbox's tunnel is closed for idleness: a running VM's connector would
  reconnect and keep the tunnel from being deleted. A delete closes it once the VMs are gone. The
  tunnel goes before its hostnames, so a close that fails leaves no tunnel at removed hostnames, and
  the idle probe leaves cloudflared out, as it does sshd and websocat.
- **Limits.** A tunnel is one per sandbox with previews, its hostnames one per previewed port, each
  a DNS record in the preview zone. A Free zone created after 2024-09-01 holds 200 records (Pro,
  3,500), so `SBX_TUNNEL_HOSTNAME_LIMIT` (default 150) caps the hostnames tunnels hold at once; past
  it a sandbox gets no tunnel, a warning is logged, and its previews use the provider. An account
  holds 1,000 tunnels free, shared by the stages; more cost $4.50 a month each. A tunnel closed after
  12 idle hours frees both; a paused sandbox keeps its tunnel until then, and a resume reconnects it.
- **Credentials.** `SBX_TUNNEL_API_TOKEN` may edit DNS in its stage's preview zone and tunnels in
  the account (tunnels can't be narrowed to a zone); `bun scripts/tunnel-token.ts <stage>` mints it
  straight into the stage's Infisical environment with the account and zone ids, and
  `--revoke-previous`, after the next deploy, deletes the older ones. Without the three variables
  there are no tunnels (locally, where the preview route would answer them anyway); a stage with only
  some of them logs a warning.
- **Measured** (staging, Boat, 2026-12-19): the 73 files at once in 0.79 s through Worker and tunnel
  (2.5 s on the first, cold round), one request about 90 ms, Vite's HMR WebSocket open in 165 ms.

### Pausing an unused sandbox (its TTL)

sbx pauses a running sandbox itself once it has gone unused for its TTL (owner, 2026-12-03), instead
of leaving that to each provider's timer, which every provider runs differently:

- Each sandbox has a TTL, `idle_timeout_minutes` (5 to 1440, 60 by default), set when it is created
  (`POST /api/sandboxes` takes `idleTimeoutMinutes`) and changed with
  `PUT /api/sandboxes/:sandboxId/idle-timeout`.
- Use moves it: starting to run (a create, restart or resume that succeeds), every forwarded
  preview request (`last_active_at`, written before it is forwarded, at most once a minute per
  sandbox in each data center) and opening a WebSocket, as hot reload does. The API answers `pausesAt`, its last use
  plus its TTL while it runs, and the web app shows it on the sandbox's row.
- Every minute a job (`SandboxIdlePause`) sends `pause`, as sbx, to each running sandbox whose
  `pausesAt` has passed, the same command a person sends; one that changed since it was read is
  left alone. Its next preview request wakes it. It asks the VM first, and one that something works
  in is marked used instead ("Coding agents", "Staying up while an agent works").
- The providers' own timers are a backstop sbx's pause comes before: Boat's `ttlSeconds` and
  Daytona's auto-stop are a day. E2B refuses a timeout longer than a plan allows ("Timeout cannot be
  greater than 1 hours" on the account sbx was tried with), so its timer stays at an hour from each
  start or resume, and a sandbox in use there longer is paused by E2B and wakes on its next request.
  Modal ends a sandbox after a day; one unused for its TTL is paused, which on Modal is a memory
  snapshot, long before that, so its work survives.

### Where the code goes

```
packages/contract/src/
  sandbox/SandboxApi.ts           SandboxPreview: a sandbox's previews, by name, at their addresses
  repository/fields.ts            PreviewAccess; RepositoryApi.ts: changePreviewAccess
apps/server/src/preview/
  previewAddress.ts               a label to a sandbox and port, and back; the ports the recipe's
                                  processes open as previews; env
  PreviewRoutes.ts                the preview hosts' router: /.sbx/sign-in, and every other path
                                  through PreviewAuthentication to Preview; workerHttp.ts splits by Host
  PreviewAuthentication.ts        the access check, a route middleware; provides PreviewVisitor
  Preview.ts                      the proxy: waking a host's sandbox as the visitor, the pages,
                                  forwarding, recording use
  PreviewRouteCache.ts            a sandbox's route, one query (SandboxStore.previewRouteOf),
                                  kept in the data center while its app serves
  PreviewProxy.ts                 forwarding: HTTP, streams, WebSockets, to the provider's private
                                  address for the port; sbx's credentials removed,
                                  the endpoint's added and kept from the client
  previewPages.ts                 the retrying, failed, not found and sign-in pages; /.sbx/ paths
  PreviewSignIn.ts, PreviewHandlers.ts   who may open a preview (admit, for the middleware) and
                                  the sign-in: Better Auth's one-time token, the preview's cookie,
                                  API keys; membership through Auth
apps/server/src/auth/Auth.ts      isMember, oneTimeTokenFor, userOfOneTimeToken, seal, unseal
apps/server/src/connection/provider/<id>/   portEndpoint, isPortClosed, reservedPorts
packages/contract/src/sandbox/vm.ts             SBX_PORTS
apps/server/src/sandbox/worker/SandboxJobs.ts   pauseUnusedSandboxes, every minute, after the activity probe
apps/web/src/sandboxes/sandbox-row.tsx          the preview links on each sandbox's row
apps/web/src/repositories/previews-card.tsx     who may open the previews
```

The server runs on Bun for now.

### In what order

1. This design.
2. **Public previews:** the addresses, `portEndpoint`, `isPortClosed` and `reservedPorts` for the four
   providers (E2B and Daytona closed to the public), the proxy with streams and WebSockets, the
   pages and waking, and the links in the API and the web app.
3. **Private previews:** `preview_access`, the sign-in, its cookie and `x-api-key`.
4. **Pausing an unused sandbox:** each sandbox's TTL, and the job that pauses it.

5. **Previews over SSH** ("Getting into a sandbox", step 5): a channel instead of each provider's
   address for the port.
6. **Previews through private provider ports** (2026-12-14): `portEndpoint` and `isPortClosed` for
   the preview's own port again, WebSockets through Bun's client, and sbx's SSH client gone.

### Not checked yet

- Previews through the provider's ports against live sandboxes since 2026-12-14, on every provider.
- Daytona's and Modal's answers for a port nothing listens on: both are taken as any 502, which
  also catches an app's own 502.
- Whether Modal reaches a server bound only to 127.0.0.1.

## GitHub (designed 2026-12-04)

Today sbx clones a repository by its public URL and nothing else: no private repositories, no
`git push` or `gh` inside a sandbox, no sandboxes for pull requests, and templates that only move
when a person presses Refresh. This section connects sbx to GitHub the way Vercel does (owner,
2026-12-04): **one GitHub App per sbx installation**, installed on GitHub accounts; **each person
signs in with GitHub**, which is also how their sandboxes act as them; and **an organization's
repositories**, each added by a member who can reach it through the App. The words are in
[ontology.md](ontology.md), "GitHub".

```
 on GitHub                              in sbx
 sbx's GitHub App, one per sbx          a person ── signs in with GitHub ─▶ linked GitHub account
 installation, installed on GitHub                                          (user token, 8 h)
 accounts (all or some repositories)    an organization (a team, or the person's own)
   ▲                                      └─ repositories, each added by a member who can push to
   └── "Missing a repository?" ───────────────  it, recording the installation that reaches it

   installation tokens (1 h) ─▶ template builds, clones, pull request sandboxes: as the App
                             ─▶ git and gh in a sandbox: as the App, for the person who created it
   user tokens               ─▶ only in sbx's server: what a person reaches and may push to
   webhooks                  ─▶ POST /api/github/events: push, pull_request, installation, repository
```

Three pieces, one of them per person (owner, 2026-12-04):

| Piece                      | How many                                                                            | Who sets it up                                      | Where         |
| -------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------- | ------------- |
| the GitHub App             | one for the whole sbx installation (the managed sbx's is public)                    | sbx's operator                                      | server config |
| an installation of the App | one per GitHub account or organization that uses sbx, with all or some repositories | an owner of that GitHub account, on GitHub          | GitHub        |
| a linked GitHub account    | one per person                                                                      | the person, by signing in with GitHub or linking it | sbx           |

An organization in sbx, a team or someone's personal one, holds **repositories**, and each remembers
the installation that reaches it; it has no GitHub connection of its own. For a team at Acme:

1. Ada clicks Continue with GitHub: her user, her personal organization and her linked GitHub
   account, in one step. This authorizes the App for her GitHub user; it installs nothing, and her
   token reaches only repositories the App is installed on.
2. She creates the team Acme and opens Add repository. `acme/web` isn't listed: the App isn't
   installed on the `acme` GitHub organization. "Missing a repository?" opens GitHub, she installs
   it there with the repositories it may reach (GitHub asks the organization's owners if she isn't
   one), and GitHub sends her back to the search, where she adds `acme/web` to the team.
3. She invites Grace, who creates sandboxes from `acme/web` whether or not she has GitHub access of
   her own. In Grace's sandbox, `git push` and `gh pr create` act as Grace, through her linked
   GitHub account; without one, it clones and can't push.
4. Template builds, clones and pull request sandboxes act as the App. A second team using the `acme`
   GitHub organization adds its repositories through the same installation, and Ada leaving the
   team changes nothing for Grace.

Signing in and installing stay two steps, as on Vercel (sign in with GitHub, then install on the
first import). GitHub can ask for the person's authorization right after an installation
(`request_oauth_on_install`), but it then sends them to the callback without the `state` Better Auth
checks there, so sbx doesn't use it; instead, someone with no installation they can reach sees
"Install sbx on GitHub" first in the repository search.

How it maps onto Vercel's, from its docs (2026-12-04):

| Vercel                                                                                                         | sbx                                                                                                  |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| sign up with email or a Git provider; GitHub becomes a "login connection"                                      | sign up with email or GitHub; GitHub becomes the person's linked GitHub account                      |
| a personal Hobby team for every account, teams to work together                                                | a personal organization for every person, teams to work together                                     |
| the Vercel GitHub App, installed on GitHub accounts with all or selected repositories                          | sbx's GitHub App, the same                                                                           |
| importing lists one GitHub account's repositories at a time, those the person may write to                     | adding lists the repositories the person can push to through the App, and public ones                |
| a project is linked to its repository, with nothing team-wide to connect (inferred: its docs don't say)        | no organization-wide GitHub connection: a repository remembers the installation that reaches it      |
| a private repository's commits deploy only when their author is on the team, matched through login connections | a pull request's head runs only when a member pushed or labelled it, matched through linked accounts |
| comments, checks and deployments as the Vercel bot                                                             | comments and deployments as the App; a person's sandbox acts as them, in its repository only         |

Other tools that connect to GitHub, from their docs (2026-12-04), split the same two ways:

- **Coolify** and **Dokploy**, self-hosted PaaS: a team registers its own GitHub App (Coolify with
  GitHub's manifest flow) and everything acts as it; Coolify can make one "system wide", for every
  team on the instance, which is sbx's one App per installation. Neither has a person's GitHub
  identity. Coolify's previews take a setting, "Repository members only" or fork pull requests
  too.
- **Coder**, cloud dev environments: each person links GitHub ("external auth", apart from signing
  in), configured once by the deployment's admin; the workspace's git asks Coder for the person's
  token on each operation through a `GIT_ASKPASS` helper, and `coder external-auth access-token`
  hands it to other tools. That is sbx's `sbx-github`. A template can put a "link GitHub" button on
  the workspace's create page.
- **DevPod** forwards the credentials of the person's own laptop; **Daytona** takes a personal
  access token on each call.

sbx takes Vercel's split (one App, members add repositories, signing in with GitHub is the link)
and Coder's sandbox side (git and `gh` ask sbx for a token on each call; sbx's is the person's, scoped
to the one repository).

### The App

- **One per sbx installation** (owner, 2026-12-04). The managed sbx registers a public App that
  customers install on their GitHub accounts and repositories, as Vercel's is. A self-hosted
  installation registers its own with `bun run github:app`: GitHub's manifest flow (a local page
  posts the manifest to `github.com/[organizations/<owner>/]settings/apps/new` with a `state`,
  GitHub redirects back with a code, `POST /app-manifests/{code}/conversions` answers the App's id,
  slug, client id and secret, webhook secret and private key within the hour) writes the App into
  `apps/server/.env`, as `infra:up` does for Infisical.
- **It is server config, not a row:** `SBX_GITHUB_APP_ID`, `SBX_GITHUB_APP_SLUG`,
  `SBX_GITHUB_CLIENT_ID`, and the redacted `SBX_GITHUB_CLIENT_SECRET`, `SBX_GITHUB_PRIVATE_KEY` and
  `SBX_GITHUB_WEBHOOK_SECRET`, read at start like `BETTER_AUTH_SECRET` (Better Auth needs the client
  id and secret when it is built). Without them GitHub is off: repositories are public ones, cloned
  anonymously and read-only, as today.
- **Permissions: what sbx's tokens use** (2026-12-16; from 2026-12-07 without `workflows`,
  `actions`, `checks` and `statuses`). On repositories: `contents`, `deployments`, `issues`,
  `pull_requests` and `workflows` to write, `metadata`, `actions`, `checks` and `statuses` to read
  (an agent in a sandbox reads CI's runs and logs to fix them, and changes workflows as its
  creator); on organizations, `members` to read; on the account, `email_addresses` to read (signing
  in reads the person's address with it). Only a sandbox's token, its creator's narrowed to its
  repository, uses `workflows`; the App's own installation tokens never ask for it. Not `actions` or
  `checks` to write, `administration`, `secrets` or `environments`: nothing in a sandbox runs CI,
  changes a repository's settings or reads its Actions secrets through the API. An installation
  that hasn't accepted the new permissions yet still gets a sandbox token, without them. A
  permission the App lacks is one no token can have, so adding one later is a change every
  installation accepts again on GitHub.
- **Events:** `push`, `pull_request` and `repository`; `installation`, `installation_repositories`
  and `github_app_authorization` reach every App without subscribing.
- **Its URLs** point at this sbx installation, fixed in the App: the webhook at
  `<SBX_API_URL>/api/github/events`, the OAuth callback at Better Auth's
  `<BETTER_AUTH_URL>/api/auth/callback/github`, and the setup URL (where GitHub sends a person after
  installing or changing an installation, `setup_on_update`) at the web app's repositories page. A
  self-hosted installation that moves to another domain edits them on GitHub.
- User tokens expire (GitHub's default for a new App, kept): eight hours, renewed with a refresh
  token that lasts six months.
- GitHub's REST API is reached through distilled's `@distilled.cloud/github`, imported only in
  `github/` (`vite.config.ts`). Each call acts with the token it is given (a person's, the App's or
  an installation's) and goes through `externalCalls` (a deadline, one circuit per endpoint).
- The App authenticates as itself with a JWT (RS256, `iss` the client id, `iat` a minute back, `exp`
  nine minutes on), signed by the SDK's `App.appJwt` with WebCrypto, so it runs on Bun and on
  Workers; it takes the PKCS#1 key GitHub issues as it is.

### Signing in with GitHub

```
 /sign-in, /sign-up: Continue with GitHub ─▶ authClient.signIn.social({ provider: "github" })
 Settings → Account: Link GitHub (someone who signed up with email) ─▶ authClient.linkSocial(…)
   └─ Better Auth's GitHub provider, with the App's client id and secret (a GitHub App's OAuth is
      GitHub's web flow) ─▶ GitHub asks the person ─▶ /api/auth/callback/github
        ├─ someone new ─▶ users row with GitHub's primary address, verified by GitHub ─▶ their
        │                 personal organization, made as for any sign-up
        └─ accounts row: provider_id github, account_id GitHub's user id, the user token and its
           refresh token, encrypted (account.encryptOAuthTokens)
 sbx needs a person's token ─▶ Auth.githubTokenFor(userId) ─▶ auth.api.getAccessToken, which
   refreshes an expired one; one refresh at a time per person
```

- **It comes first** (owner, 2026-12-04): signing in with GitHub is the person's link, and adding a
  private repository and acting as them in a sandbox both need it. Email and password stay.
- **Someone who signs up through GitHub** gets a personal organization from the hook every sign-up
  runs (`databaseHooks.user.create.after`), as Vercel gives every account a Hobby team. GitHub's
  primary address counts as verified; sbx reads it with the App's `email_addresses` permission, since
  a GitHub App gets no OAuth scopes.
- **One person is one user** (owner, 2026-12-04), however they sign in:
  - A GitHub account is linked to at most one person, and a person links at most one GitHub
    account: unique indexes on Better Auth's `accounts`, (`provider_id`, `account_id`) and
    (`user_id`, `provider_id`), so neither can be written twice (Better Auth refuses the first in
    code already). A person's sandboxes then have one GitHub identity.
  - Continue with GitHub finds the person by their GitHub account first, then by GitHub's verified
    addresses: Better Auth reads only the profile's address or the primary one, so the provider's
    `getUserInfo` picks, among the addresses GitHub has verified, one a person in sbx has. Someone
    whose GitHub primary address isn't their sbx one still lands on their own account and links it
    (Better Auth's implicit linking). Only when no verified address matches anyone is a new person
    made, with their personal organization.
  - A match with a person whose sbx address isn't confirmed yet is refused (Better Auth's
    `requireLocalEmailVerified`), since whoever registered that address unconfirmed may not be them:
    they confirm it, or sign in with their password and link GitHub from Settings → Account, which
    allows a GitHub address other than their sbx one (`accountLinking.allowDifferentEmails`).
  - Signing up with email for an address someone already has is refused, as it is today.
  - Once linked, Continue with GitHub signs the person into that same user, whatever address GitHub
    has: Better Auth looks the GitHub account up (`findAccountOwnerByKey`) before any address.
- **Invitations:** the invitation page offers GitHub too; joining still needs the invited address
  to be the person's, as it does today.
- **The tokens stay in Better Auth's `accounts`,** encrypted with a key from `BETTER_AUTH_SECRET`,
  where Better Auth refreshes them. This bends "no secret value in Postgres" for a table a library
  owns (it holds password hashes and sessions already), against putting them in the secret store,
  which would mean taking the refresh over from Better Auth. Open for review.
- **A refresh replaces both tokens** ("that refresh token and the old user access token will no
  longer work"), so two at once would lose the link: refreshes for one person run one at a time,
  under a Postgres advisory lock taken only for a token about to expire, and a token handed out is
  used as it is, never refreshed elsewhere. A lock in the isolate's memory can't do this: workerd
  cancels a request without running its finalizers, so the lock would stay taken.
- **A link can break,** and sbx finds out when it asks for the token rather than storing it: a
  refresh token past its six months, a refused refresh, or GitHub refusing the token (the person
  revoked sbx on GitHub) is `GitHubLinkBroken`, and the web app asks them to link GitHub again.
  Better Auth reports every failed refresh the same way, so a GitHub outage during one reads as
  broken until the next try. The `github_app_authorization` event can mark it ahead of time once
  sbx takes GitHub's webhooks. Unlinking is in Settings → Account, except for someone's only way to
  sign in (Better Auth refuses that).
- **Tokens never reach the browser:** Better Auth's `/get-access-token`, `/refresh-token` and
  `/account-info` are switched off (`disabledPaths`). The web app asks `GET /api/github/account`
  for the linked account's login, name and avatar (`GitHubNotLinked`, 404, or `GitHubLinkBroken`,
  409), and `GET /api/github/app`, which needs no session, for the App's slug, or null when GitHub
  is off and the sign-in pages offer only email.
- A user token reaches only what both the App and the person can reach, in accounts where the App
  is installed: GitHub's own bound, which sbx doesn't narrow further.

### Adding a repository

One search field, as Vercel's import is (owner, 2026-12-04), answered by
`GET /api/github/repositories?query=`:

```
 Add repository dialog ── query (typing settles for 300 ms) ─▶ GET /api/github/repositories
   GitHub.searchRepositories(person, query)
     ├─ no linked account (or no App) ─▶ owner/name or a URL only: GET /repos/{owner}/{name}, no token
     └─ linked ─▶ what they reach: GET /user/installations, then each one's repositories
                  (cached a minute per person; an empty query reads it anew)
                  ├─ owner/name or a URL ─▶ GET /repos/{owner}/{name} with their token
                  ├─ the reachable ones whose owner/name contains the query, newest push first
                  └─ two letters or more ─▶ GET /search/repositories?q=<query> in:name
 Add ─▶ POST /api/repositories { owner, name, connectionId }
   GitHub.repositoryToAdd ─▶ GET /repos/{owner}/{name} (their token, or none)
     ├─ none ─▶ GitHubRepositoryNotFound
     ├─ private, no installation reaches it ─▶ GitHubAppNotInstalled
     ├─ private, they can't push ─▶ PushAccessRequired
     └─ repositories row: GitHub's owner, name and default branch, github_id,
        github_installation_id
```

- **What the person can reach through the App:** `GET /user/installations` and
  `GET /user/installations/{id}/repositories` with their user token answer the repositories that
  both the App's installations and the person reach, with the person's permissions on each (cached
  for a minute per person), matched by name as they type. Opening the search (an empty query)
  reads them anew, so an installation made on GitHub a moment ago shows at once.
- **Public repositories anywhere:** GitHub's repository search with the same token; `owner/name` or
  a GitHub URL pasted is looked up directly, for a public one also without a linked account, and
  without a GitHub App at all (GitHub answers sixty such calls an hour per address).
- **Adding names the repository, not its details:** `POST /api/repositories` takes `owner` and
  `name` and reads the rest from GitHub, so the default branch, the names' capitals and the ids are
  GitHub's, whoever calls it (the web app, `sbx`, an agent).
- **Adding a private repository needs push access to it,** as Vercel's import needs write access:
  whoever adds it lets the organization's members build and run sandboxes from it, so it takes
  someone who could share its code anyway. Anyone can add a public one, but only one added by
  someone who could push to it gets the App's installation (below).
- **Each result says how sbx reaches it:** through an installation (clone, push, `gh`, pull request
  sandboxes) or, for a public repository no installation covers, anonymously: sandboxes clone it
  and can't push, and it gets no pull request sandboxes.
- **"Missing a repository?"** links to the App's installation page on GitHub
  (`github.com/apps/<slug>/installations/new`), where a person installs it on another account or
  gives it more repositories. The link carries the page it came from as GitHub's `state`, which
  GitHub hands back to the setup URL (`/repositories`, with its `setup_action`); that page sends
  them there, back into the search. Someone who saves an installation on GitHub itself comes back
  with no `state` and gets the repositories list. On a GitHub
  organization they don't own, GitHub sends the request to its owners, as it does for Vercel.
- **No organization-wide GitHub connection:** an organization reaches GitHub through its
  repositories. `repositories` gets `github_id` (GitHub's repository id, which survives renames and
  transfers) and `github_installation_id` (GitHub's id for the installation that reaches it, or
  none), and `added_with_push_access`. The member who added it leaving changes nothing, and one
  GitHub repository can be in several organizations.
- **Only a repository added with push access gets the installation** (2026-12-07). GitHub's events
  name a repository, not an organization, so sbx records them on every organization's copy. Before
  this, a stranger who added someone's public repository got its installation that way. If it then
  turned private, their builds and sandboxes read it with the App's token, under a recipe they
  control, and they could turn on pull request sandboxes that write the App's comment on it. Now
  `github_installation_id` stays none on a copy whose adder couldn't push: it clones a public
  repository anonymously, and stops reaching it once it turns private. The setting refuses pull
  request sandboxes there, and someone who can push gives it the installation by removing it and
  adding it again.
  The migration marks private repositories as added with push access, since adding one always
  took it. It clears the installation of public ones: who added those, and with what access, isn't
  known.
- `repository` events update its owner, name and default branch. An installation that loses it
  (uninstalled, suspended, the repository deselected) sets `github_installation_id` to none, and its
  builds then fail with GitHub's refusal until someone adds it again through another.

### Tokens

| Who asks                                           | Token                   | What it can do                                                   |
| -------------------------------------------------- | ----------------------- | ---------------------------------------------------------------- |
| a template build, a clone or fetch in a VM         | installation token      | read contents, of that one repository; revoked once it is done   |
| git and `gh` in a sandbox whose creator can push   | installation token      | write contents, pull requests and issues, of that one repository |
| git in any other sandbox (unlinked, pull requests) | installation token      | read contents, of that one repository                            |
| the repository search                              | the person's user token | list what they reach, search public repositories                 |
| a pull request sandbox's comment and deployment    | installation token      | write pull requests and deployments, of that one repository      |

- An installation token is minted with `POST /app/installations/{id}/access_tokens`, naming the
  repository (`repository_ids`) and the permissions, and cached until ten minutes before its hour
  ends, by installation, repository and permissions. One for a build is minted for that build alone
  and revoked when it ends (`DELETE /installation/token`).
- Installation tokens live in the server's memory only; user tokens in Better Auth's `accounts`,
  encrypted (above). Neither is ever in a workflow's journal or a log.

### Cloning (built 2026-12-04)

```
 GitHubApp (github/GitHubApp.ts), sbx's App acting as itself
   JWT: App.appJwt (the SDK's), iss = client id, key from SBX_GITHUB_PRIVATE_KEY
     (signed once at start; a key that isn't one stops the server)
   POST /app/installations/{id}/access_tokens { repository_ids: [github_id], contents: read }

 ImageOperation, step BuildImage              SandboxOperation, steps RunRepositorySteps, FetchBranch
   withBuildAccess: a token for this build      gitAccess: a token cached by installation and
   alone, DELETE /installation/token after      repository until ten minutes before its hour ends
   │                                            │
   ▼                                            ▼
   git -c 'http.<clone URL>.extraheader=…'      exec env: GIT_CONFIG_COUNT=1,
     clone / fetch, in the step's command         GIT_CONFIG_KEY_0=http.<clone URL>.extraheader,
   the build's log and failure masked             GIT_CONFIG_VALUE_0=AUTHORIZATION: basic …
   built_fingerprint without it
 no installation, or GitHub refuses ─▶ git reads anonymously; GitHub's refusal is logged first
```

- **The token is minted inside the step that uses it,** so no workflow journals it: a retried step
  mints another. `TargetImage` and `SandboxSetup`, which are journaled, carry only the repository's
  `github_id` and `github_installation_id` (optional, so an operation journaled before them replays
  and clones anonymously).
- **In a template build,** the clone and a refresh's fetch name the token in their command, with a
  header git doesn't store in the checkout. Providers keep a build's steps (E2B's template,
  Daytona's and Modal's Dockerfile lines), so that token reads one repository's contents, is minted
  for the build and revoked when it ends; what the build prints and a failure's message (recorded on
  the image) have its credentials masked, and `built_fingerprint` is computed from the steps without
  it, so a template built before this is still the recipe's.
- **In a VM** (a sandbox started from the base image runs the clone; one from a template fetches its
  branch), the header comes through the command's env, in the script `exec` hands the VM on stdin or
  in a file it deletes, never in the command or a provider's arguments, and redacted from what the
  command prints. The repository's steps get it, `mise install` and `prepare` included.
- **The header is scoped to the repository's clone URL** (`http.https://github.com/<owner>/<name>.git.extraheader`),
  so a recipe that clones another repository from GitHub, or installs a git dependency, still does
  so anonymously instead of sending a token GitHub would refuse there.
- **A public repository without an installation clones with no header,** as before. When the App
  should reach a repository and GitHub gives no token (the installation is gone, or no longer covers
  it), git still tries anonymously, which works for a public one, and GitHub's refusal goes first in
  the build's log or the sandbox's failure, with what to do: add the repository again through an
  installation that reaches it.

### git and gh in a sandbox (built 2026-12-04)

```
 SandboxOperation, step WriteGitHubAccess, each time an operation starts the app in a VM
   ~/.config/sbx/github (mode 600): SBX_API_URL and the sandbox credential
   /usr/local/bin/sbx-github (sbx's copy, written each time), and /usr/local/bin/gh linking to it
   credential.https://github.com.helper '!/usr/local/bin/sbx-github credential', in git's system
     config and the user's
   git's user.name and user.email: the creator's GitHub account, unless git names someone already

 the VM
   git push / fetch ─▶ sbx-github credential get ─┐
   gh pr create ────▶ sbx-github, run as gh ──────┤ GH_TOKEN for the real gh (/usr/bin/gh, in
                                                  │ sbx's base image), unless GH_TOKEN is set
                                                  │ already; `gh auth git-credential` answers too
                                                  └▶ POST <SBX_API_URL>/api/sandboxes/github-token
                                                       Authorization: Bearer <sandbox credential>
 sbx: the credential ─▶ its sandbox, not deleting ─▶ its creator's linked GitHub account
        linked, can push to it   ─▶ { token: the creator's token, scoped to the repository
                                      (contents, pull requests, issues, workflows: write;
                                      actions, checks, statuses: read), person: login, name,
                                      email }; when GitHub won't scope it, the App's installation
                                      token for the repository, without workflows
        can't push, not linked,  ─▶ { token: an installation token (contents: read), note }
        link broken
        no App, or no token      ─▶ { token: null, note }: git goes on anonymously
        forged, or no sandbox    ─▶ 401 SandboxCredentialRefused
```

- **A sandbox acts as the person who created it, in its repository only** (owner, 2026-12-16; as
  the App from 2026-12-07, with their whole user token from 2026-12-04). The VM gets the creator's
  token scoped to its repository (`POST /applications/{client_id}/token/scoped`, with the App's
  client id and secret), minted only while they are linked and GitHub says they can push to it
  (asked with their token, kept ten minutes): pushes, pull requests and comments show as them, and
  it changes workflows, which the App's token can't, so an agent's pull request to CI works. Any
  member can change the recipe that runs in someone's sandbox, so whatever the VM holds, another
  member can read; scoping keeps that to this one repository, for a few hours, and a member with
  sbx access to the repository is trusted that far (later, admin roles decide who changes a
  recipe). The App's whole-installation reach and the person's other repositories stay out of the
  VM. A scoped token is kept ten minutes at most, since refreshing the person's own token may end
  it. When GitHub won't scope it (an App without the permissions yet), the sandbox pushes with the
  App's installation token for the repository, as before. A sandbox created through an API key acts
  for that key's person.
- **A creator who hasn't linked GitHub gets a read-only sandbox** (proposed; the owner called this
  "the big question", 2026-12-04): clone and fetch work as the App, while a push or a `gh` write is
  refused by GitHub, and the helper prints the answer's `note` on stderr: pushing needs their
  GitHub account linked, at Settings → Account, with its address. Once they link, the next try
  works, without restarting anything. Every push is then for a person who could make it, and names
  them; with signing in through GitHub, few people are unlinked. Someone linked who can't push to
  the repository on GitHub gets the same read-only sandbox, with a note that says so. The New sandbox menu of someone unlinked, or whose link
  broke, offers Link GitHub below the repositories, as Coder's create page does, without
  requiring it.
- **The sandbox credential** (`sandbox/SandboxCredential.ts`) is the sandbox id, the operation that
  started its VM and an HMAC of both under a key derived from the auth secret (HKDF), for this
  purpose only, with nothing stored. Every create, resume and restart writes a new one, and the API
  takes it only while that start is the sandbox's latest and the sandbox isn't paused, failed or
  being deleted: a copy read out of the VM stops working at the next pause, resume or restart. Once
  its creator leaves the team, it gets the App's read-only access. The step writes it, and nothing
  in an image holds it; it goes through the command's env as a secret value, never in a provider's
  arguments, and no workflow journals it, as it is computed in the step.
- **The helper asks on every git credential request and `gh` run** (one small request; sbx keeps
  installation tokens for fifty minutes and the person for ten, and Better Auth refreshes user
  tokens), so a refreshed token reaches the VM without sbx writing to it, and a link made
  meanwhile counts at once. The endpoint is in the sandboxes group, outside its session
  middleware: the credential is its authentication.
- **Commits name the person:** at start, and in the helper for someone who links later, git's
  global `user.name` and `user.email` are set from the creator's account when git names no one
  (the email is GitHub's noreply address, `<id>+<login>@users.noreply.github.com`), so commits link
  to their GitHub profile; an identity set in the VM is kept.
- **A provider's own GitHub wiring doesn't win** (found on Boat, 2026-12-04): Boat's agent sets
  `GITHUB_TOKEN` to a token of its own GitHub App, which doesn't reach the repository, and points
  the user's git at `gh auth git-credential`, which drops the system helper. So the step names
  sbx-github in the user's git config too, gh's git credential helper answers as sbx-github does,
  and only `GH_TOKEN` overrides sbx's token (gh prefers it to `GITHUB_TOKEN`); while sbx has no
  token, the provider's is used.
- The VM reaches sbx at `SBX_API_URL`, which must be public where the VM runs at a cloud provider,
  as it already is for webhooks (a tunnel locally; see "Making it public is the operator's job").
  When sbx doesn't answer, the helper says so and git goes on without a token.
- **gh is part of sbx's base image** (pinned, from GitHub's release). A template's fingerprint
  covers the base image's steps, so every template built before it is out of date: its sandboxes
  start from the base image and run the recipe, as after a recipe change, until it is built again.
  A base image built before gh is rebuilt the next night ("Base images that follow sbx's steps"). The helper itself is written at every start, so changing it
  needs no build.

### The App's webhook (built 2026-12-04)

```
 GitHub ── POST /api/github/events ──▶ api/GitHubEvents.receiveEvent  no session
             X-Hub-Signature-256: HMAC-SHA256 of the raw body with the App's webhook secret,
             compared in constant time; unsigned, forged, or no secret configured ─▶ 401
           translated into one GitHubEvent, stored as a GitHubApply job, keyed by X-GitHub-Delivery,
           in the queue of what it is about; answered 204 (a body sbx can't read: 500)
   installation: created, unsuspend, …             ─▶ InstallationChanged   ┐ installation:<id>
   installation_repositories: added, removed       ─▶ InstallationChanged   │
   installation: deleted                           ─▶ InstallationDeleted   ┘
   repository: renamed, transferred, edited,       ─▶ RepositoryChanged     ┐ repository:<id>
     privatized, publicized, archived, …              (its facts)           │
   repository: deleted                             ─▶ RepositoryDeleted     │
   push: to refs/heads/<default branch>,           ─▶ DefaultBranchPushed   │
     not a deletion                                   (branch, head)        │
   pull_request: opened, reopened, synchronize,    ─▶ PullRequestChanged    ┘
     labeled, unlabeled, closed                       (the pull request, who added `preview`)
   github_app_authorization: revoked               ─▶ AuthorizationRevoked    user:<id>
   installation: suspend; ping, anything else      ─▶ nothing stored

 GitHubApply (GitHubJobs.applyEvent, one step), one job at a time per installation, repository
 or person
   InstallationChanged  ─▶ GitHubJobs.syncInstallation: what it reaches now, read from GitHub
                           (below), not the event's lists
   InstallationDeleted  ─▶ RepositorySync.detach: every repository that named it names none
   RepositoryChanged    ─▶ RepositorySync.record: owner, name, default branch, private, on every
                           organization's repository with that github_id; its installation only
                           on those added with push access
   RepositoryDeleted    ─▶ RepositorySync.detach: that repository names no installation
   AuthorizationRevoked ─▶ Auth.breakGitHubLink: that person's tokens dropped, the link reads broken
   DefaultBranchPushed  ─▶ RepositorySync.recordPushedHead: default_branch_head, in every
                           organization's repository with that github_id whose default branch it is
   PullRequestChanged   ─▶ its sandbox (Pull request sandboxes, below)
   MemberLeft           ─▶ applyPushAccess: the organization's repositories added with push access
   GitHubLinked         ─▶ applyPushAccess: the repositories marked lost in the person's
                           organizations (Auth queues it to person:<id> when GitHub is linked)
   a failure is retried (five attempts), then logged and dropped; the reconcile reads it all again

 every hour, at half past (Maintenance's GitHubReconcile)
   worker/GitHubJobs.reconcile
     applyPushAccess, first: every repository added with push access
     each installation sbx's repositories name, and each that reaches a repository no
     installation reaches now (GET /repos/:owner/:name/installation)
       ─▶ InstallationChanged to its queue, keyed by the run ─▶ syncInstallation:
            GET /app/installations/:id (the App's JWT)
            gone (404) ─▶ detach: no repository names it
            there ─▶ a token for metadata only ─▶ GET /installation/repositories ─▶ revoked
                  ─▶ RepositorySync.syncInstallation: record what it lists; what still names it
                     and isn't listed, it lost (only when GitHub listed all of it)
```

```
 applyPushAccess(repositories), for each one, with GitHub.teamPushAccess (each member's token)
   nobody can push       ─▶ push_access_lost_at = now, github_installation_id = none
   someone can, marked   ─▶ GET /repos/:owner/:name/installation
                            ─▶ push_access_lost_at = none ─▶ syncInstallation(it)
   GitHub didn't answer  ─▶ nothing decided (the mark stays for the next check)
```

- **A repository nobody in its team can push to loses the installation,** as one added without
  push access never gets it, until someone can again. Linking GitHub checks the person's teams'
  marked repositories at once, so the App comes back without waiting for the hourly reconcile.

- **Store, then apply,** as a provider's webhook does: the request checks the signature and stores
  a job, and GitHub's ten-second timeout never waits on GitHub's own API. The job's queue is
  named after what the event is about (`installation:<id>`, `repository:<id>`, `user:<id>`), so
  one installation's events, and the reconcile's, are applied one at a time and in order, a
  repository's rename before the push that follows it, and two installations' at once.
- **No `webhooks` row:** the App's webhook belongs to sbx, not to an organization. It is configured
  when the App is registered (`bun run github:app`), before deployment, with its secret in
  `SBX_GITHUB_WEBHOOK_SECRET`, and GitHub keeps its delivery log. A delivery is routed by the
  installation it names, which is how it reaches each organization's repositories.
- **An installation's events say which installation changed, not what it reaches:** switching one
  from all repositories to some sends `installation_repositories: added` with the ones picked and
  names none of those it dropped. So sbx reads the installation from GitHub, as the reconcile does.
- One delivery can concern several organizations: every repository with that `github_id` (its
  installation only where it was added with push access), found by
  an index on it (and on `github_installation_id`).
- A delivery sent twice, or again from GitHub's log, is one message (`X-GitHub-Delivery` is its
  key, kept a day), and every write is a change to what GitHub says now, made only where something
  differs. A delivery that arrives late can undo a newer one until the next reconcile.
- GitHub doesn't send a failed delivery again by itself, and an App registered without an https
  `SBX_API_URL` gets none, so the hourly reconcile reads it all again. It reads only what sbx's
  repositories name, not every installation of a public App.
- A rename to a name the organization already has (`Acme/Web` and `acme/web` are one) keeps the old
  name and logs a warning; GitHub's id still finds it.
- A suspended installation is left as it is: its tokens are refused with GitHub's reason, which a
  build's log then shows.
- `repositories.private` is what GitHub last said; none until sbx has read it (the migration sets
  it false for repositories added without an installation, which sbx only allows for public ones).
  A private repository that no installation reaches can't be cloned, so the repositories list marks
  it "App can't reach it" and its page says why, with a link to give the App access on GitHub.

### Templates that follow the default branch (built 2026-12-04)

A push to the default branch records its head (`repositories.default_branch_head`), and a template
built from an older commit (`images.built_commit`) is **behind**; the repository page says so. A
nightly job refreshes templates that are behind, and Refresh on the page does it now, as before.
Not on every push: a busy repository would build all day, and a sandbox checks out its branch's
newest commit when it is created (below), so a template only has to be close for `prepare`'s work
to be mostly done.

```
 GitHub ── push to the default branch ──▶ DefaultBranchPushed, in the repository's GitHub queue
   (The App's webhook, above) ─▶ RepositorySync.recordPushedHead: default_branch_head

 a template build (ImageOperation, a full build or a refresh)
   ReadDefaultBranchHead ─▶ GET /repos/:owner/:name/branches/:branch, with the installation's
                            token, or anonymously for a public repository
                         ─▶ RepositorySync.recordReadHead: the repository's head is that one
   BuildImage            ─▶ clones or fetches the branch: that commit or a newer one
   RecordImageBuilt      ─▶ images.built_commit: the commit ReadDefaultBranchHead read

 behind: built_commit and default_branch_head both known, and different

 every night at 03:00 UTC (Maintenance's TemplateRefresh)
   Template.refreshBehindTemplates ─▶ each template on the connection its repository runs on that
     is built, behind, and still the recipe's ─▶ Template.buildTemplate as a refresh (Refresh)
```

- **The head is read before the build checks out,** so the template has `built_commit` or a newer
  commit, never an older one: a push during the build reads as behind and the next refresh catches
  up, but a template is never shown current when it isn't.
- **The build records what it read as the repository's head too.** Otherwise a push GitHub didn't
  deliver would leave an older head, and a template built since would read as behind, and be
  refreshed, every night.
- **A repository no installation reaches** gets no pushes: its head is what its last build read, so
  it is never behind. Refresh still fetches its newest commit.
- **A template whose recipe changed** isn't refreshed at night: it builds in full, which the new
  recipe may fail, so a person rebuilds it.
- **A new default branch** (`repository: edited`) clears the head, since the old branch's commit
  says nothing about the new one; the next push or build records it.
- A push delivered late can set an older head until the next push or build, as with the App's
  other events.

### Base images that follow sbx's steps (built 2026-12-15)

A deploy that changes the base image's steps (`BASE_IMAGE`, each coding agent's
`AgentRunner.installCommands` included) used to leave every connection on the image it had, so no
new sandbox got the change until someone pressed Rebuild. A base image now records the fingerprint
of its steps in `images.built_fingerprint`, as a template does (`baseImageBuild.fingerprint` in
`repository/templateBuild.ts`: `fingerprintOf` over the same `from`, steps and size the build
runs). One built from other steps, or before base images recorded theirs (none), is **behind**: the
connection's row says Image out of date, its form says so next to Rebuild, `sbx connection list`
says "out of date", and a nightly job builds it again.

```
 ImageOperation for a base image
   RecordImageBuilt ─▶ images.built_fingerprint = baseImageBuild.fingerprint

 Connection.list / get ─▶ baseImageBehind: built, and built_fingerprint differs from the code's
   ─▶ Settings → Connections: "Image out of date" (Updating image while it builds), Rebuild
   ─▶ sbx connection list: "built …, out of date"; sbx connection build-image <connection>

 every night at 02:00 UTC (Maintenance's BaseImageRebuild)
   Connection.rebuildBehindBaseImages ─▶ each connection with an accepted key whose base image is
     built and behind ─▶ Image.startBuild (the same transaction and outbox job as Rebuild)
```

- **Once per change.** `Image.startBuild` locks the image's row and refuses while a build runs, and
  a build that finishes records the new fingerprint, so a job that runs twice, or a person's Rebuild
  at the same time, starts one build.
- **A failed rebuild waits for a person,** as a template whose recipe changed does: the image keeps
  its previous `reference`, sandboxes go on starting from it, and the form shows why it failed. A
  connection whose key isn't accepted is skipped; replacing the key builds it.
- **A sandbox keeps the VM it has.** Only a new VM (a create, or a restart that replaces one) starts
  from the new image.
- **Templates don't wait for it.** A template is built from `ubuntu:24.04` with the base image's
  steps and the recipe's, not on the connection's base image, so the two builds don't depend on each
  other and their order doesn't matter. A template's fingerprint covers the base image's steps, so
  the same deploy makes every template out of date; its sandboxes then start from the base image
  and run the recipe (`SandboxStore.readSetup`), which is why the base image has to catch up. The
  nightly `TemplateRefresh` doesn't build an out-of-date template in full (its recipe may have
  changed too, and the two can't be told apart from one fingerprint), so the repository page's
  Rebuild does, as before.

### Sandboxes on a branch (built 2026-12-04)

A sandbox has a `branch` (`sandboxes.branch`), its repository's default branch unless
`POST /api/sandboxes` names one. The web app's New sandbox menu has "On a branch…", which suggests
the repository's branches as GitHub lists them (`GET /api/repositories/:id/branches`) and takes any
other name. A branch GitHub doesn't have yet starts from the default branch's newest commit, for an
agent's new work, and its first `git push` creates it.

```
 New sandbox ▸ On a branch… ─▶ GET /api/repositories/:id/branches ─▶ Repository.listBranches
                               ─▶ GitHubApp.branches: GET /repos/:owner/:name/branches, a page of
                                  100 at a time up to 500, as the installation or anonymously
                               ◀─ the default branch first, then the others by name
                            ─▶ POST /api/sandboxes { repositoryId, branch } ─▶ sandboxes.branch

 SandboxOperation (create; readSetup puts the branch and the default branch in checkout)
   from the template:   FetchBranch          checkoutBranchCommandOf(branch, default branch)
   from the base image: RunRepositorySteps   clone the default branch, then the same command

 checkoutBranchCommandOf, in the checkout
   the default branch      git fetch --depth 1 origin <b> && git reset --hard FETCH_HEAD  (as before;
                           only git reset --hard when HEAD is what ReadNewestCommit read)
   git ls-remote --exit-code --heads origin refs/heads/<b>
     0 (GitHub has it)     git remote set-branches --add origin <b>; fetch it into origin/<b>;
                           git checkout -f -B <b> origin/<b>        (tracks origin/<b>)
     2 (it doesn't)        fetch the default branch into origin/<default>;
                           git checkout -f --no-track -B <b> origin/<default>;
                           git config push.autoSetupRemote true     (the first push creates it)
     anything else         the step fails with ls-remote's output
```

- **The template stays one per repository.** It is built on the default branch, and a sandbox on
  another branch moves its checkout before `mise install` and `prepare`, whose ignored files (such as
  `node_modules/`) stay and only catch up. The branch step is left out on the default branch, so a
  template's steps and fingerprint are what they were.
- **A restart or resume leaves the checkout as it is,** since it holds the person's work. A VM that
  is replaced checks the branch out again: what was pushed comes back, the rest is gone with the VM.
- **The shallow clone fetches only the default branch,** so a branch GitHub has is added to the
  remote's fetch list: `git pull` and `git fetch` in the sandbox then follow it. A new branch is
  added only by its first push, since fetching a branch GitHub doesn't have fails.
- **The list stops at 500 branches,** read by name; past that, the dialog says a name it doesn't
  list may still be on GitHub, and the command checks it out if it is.
- An operation journaled before `checkout.defaultBranch` existed replays with the branch as its own
  default, which is what it checked out.

### Pull request sandboxes (built 2026-12-04)

Each repository chooses which of its pull requests get a sandbox (owner, 2026-12-04),
`repositories.pull_request_sandboxes`: `off` (the default), `all` (every open pull request, as
Vercel does), or `labelled` (pull requests with the `preview` label, as the old sbx did). The setting
needs the App's installation, which is how sbx hears of pull requests (`GitHubAppNotInstalled`
otherwise); the repository page's Pull requests card sets it. A pull request's sandbox is on its
branch at its head (`pull_request_number`, `pull_request_head`), has no creator, and reads the
repository as the App.

```
 GitHub ── pull_request ──▶ PullRequestChanged, in the repository's GitHub queue (The App's webhook)
   ─▶ RepositorySync.pullRequestRepositories(github id): each organization's copy of the repository
      whose setting isn't off and that an installation reaches
   ─▶ PullRequestSandbox.applyPullRequest, for each
        wanted: open, its head in the repository itself (not a fork), and the setting is `all`, or
        `labelled` and it has the `preview` label
        not wanted, has a sandbox    ─▶ delete (as a job)
        wanted, has one on this head ─▶ nothing
        a member vouches for the head: whoever just added `preview`, or who pushed it (the
          synchronize event's sender, else GET /repos/:owner/:name/activity for the branch), is a
          member (Auth.memberOfGitHubUser: their linked GitHub account, among its members)
        wanted, has one, vouched     ─▶ pull_request_head recorded; running or failed ─▶ restart;
                                        paused ─▶ moves on its next resume; in an operation ─▶
                                        FollowPullRequestHead restarts it when that one ends
        wanted, has one, not vouched ─▶ it stays on its head; the comment says why, with its previews
        wanted, none, vouched        ─▶ SandboxStore.insertSandbox: on head.ref, no creator, its
                                        number and head; one per pull request (unique index)
        wanted, none, not vouched    ─▶ the comment says a member vouches by pushing or adding
                                        `preview`

 SandboxOperation, for a sandbox with a pull request (SandboxSetup.pullRequest: number, head)
   create, restart, resume: ReportPullRequestStarted ─▶ the operation ─▶ ReportPullRequestDone
                            ─▶ FollowPullRequestHead (a newer head recorded meanwhile: restart)
     after the checkout: ReadCheckoutHead; another commit ─▶ CheckOutPullRequestHead:
       git fetch --depth 1 origin <head> && git checkout -f -B <branch> <head>
     a resume that moved it stops the processes, runs setup again and starts them
   pause ─▶ ReportPullRequestDone      a failure ─▶ ReportPullRequestFailed
   delete: ReadPullRequest ─▶ the VM and resources go ─▶ ReportPullRequestDeleted

 PullRequestReport, best effort (GitHub refusing is logged), as the installation with
 pull_requests and deployments write, for that one repository
   ─▶ sbx's comment: the App's comment carrying <!-- sbx: pull request sandbox -->, edited, or added
      starting · runs <commit> with its previews · the app didn't start · paused · couldn't start ·
      deleted
   ─▶ the head's deployment to "sbx pull request #<n>" (transient, not production), found by sha and
      environment or made, then a status: in_progress · success, with the first preview's address
      (GitHub's "View deployment") · failure · inactive

 every hour (GitHubJobs.reconcile, after the installations), and when the setting changes
   PullRequestSandbox.reconcileRepository
     off ─▶ delete every pull request sandbox of the repository
     else GET /repos/:owner/:name/pulls?state=open (up to 1000) ─▶ applyPullRequest each, without
       comments; a sandbox whose pull request isn't among them ─▶ delete, only when GitHub listed
       them all
```

- **A member vouches with the label** (a change from this design, 2026-12-04): a pull request whose
  head a member didn't push gets its sandbox once a member adds the `preview` label, matched like the
  pusher through the GitHub account they linked. The design had the comment
  link to sbx for a member to start it there; the label does the same from GitHub, in both settings,
  and GitHub's timeline records who added it. Pull requests from forks get none, labelled or not.
- **A member vouches for each head, not the pull request** (2026-12-07): its author vouched for it
  until then, and a label for every push after it, so anyone who could push to the repository, not
  only members (an open source project's collaborators), could run code with its services and env
  on a pull request a member had started. A head runs when its pusher is a member, or a member adds
  `preview` while it is the head; a push by anyone else leaves the sandbox on the head it has, and
  the comment says so. The pusher is the `synchronize` event's sender, or for the reconcile and
  other events GitHub's activity for the branch (the push whose `after` is the head; none among the
  last hundred vouches for nothing).
- **A push moves it:** `synchronize` records a vouched head, and the sandbox's checkout is reset to that
  commit, fetched by its id, since the branch may have moved past it. A paused sandbox only records
  it, so pushes don't wake it; its next resume moves the checkout and sets up again. A push that
  comes while an operation runs is picked up by that operation if it hadn't read its setup yet, and
  by the restart `FollowPullRequestHead` starts once it is done otherwise.
- **It acts as the App:** git and `gh` get the installation's read-only token, since the sandbox has
  no creator to act as, and commits in it name no one.
- **One comment per pull request,** found by its marker among the App's own comments (anyone can
  paste the marker, and the App can't edit their comment), and edited at each start and end. The
  hourly reconcile doesn't comment, so it doesn't edit them every hour.
- **Each pull request has its own environment,** `sbx pull request #<n>`, so one pull request's newest
  deployment doesn't mark another's inactive.
- **Deleting one by hand** doesn't stop it: while the pull request still qualifies, its next push or
  the reconcile gives it a new one. A pull request reopened while its old sandbox is still being
  deleted gets its new one from the reconcile, since the old row still holds its number.
- Previews follow the repository's `preview_access`, and a pull request sandbox pauses when unused
  like any other.
- **Deploying:** the migration adds the columns, makes `created_by_user_id` nullable with a check that
  only a pull request's sandbox lacks one, and adds the unique index. `SandboxSetup` gains an
  optional `pullRequest` and a nullable `createdByUserId`, and the new steps run only for pull
  request sandboxes, so operations journaled before replay as they were. Restart and resume now read
  their setup first; steps are journaled by name, so that changes nothing for one in flight.

### Where the code goes

```
packages/contract/src/github/
  GitHubApi.ts                  repositories (search)
  errors.ts                     GitHubNotLinked, RepositoryNotReachable, …
packages/contract/src/sandbox/SandboxApi.ts   getSandboxGitHubAccess (its own authentication:
                                the sandbox credential), SandboxCredentialRefused
apps/server/src/github/
  GitHubRest.ts                 GitHub's REST API, on distilled's `@distilled.cloud/github`
  GitHubApp.ts                  the App: its JWT, installation tokens (cached, revoked), its
                                installations and what each reaches; user tokens through Auth
  GitHub.ts                     the search, and sandboxAccess: what a sandbox acts with on GitHub
  gitAccess.ts                  the clone's header, from an installation token or none
  messages.ts                   GitHubApply (its job, GitHubApplyJob), GitHubEvent, githubKeyOf
  api/GitHubHandlers.ts         the endpoints
  api/GitHubEvents.ts           the webhook: the signature, then the event stored in its queue
  worker/GitHubJobs.ts          applyEvent, syncInstallation, and the hourly reconcile, its pull
                                request sandboxes included
apps/server/src/auth/Auth.ts    the GitHub provider, githubTokenFor (refreshes one at a time),
                                breakGitHubLink, memberOfGitHubUser
apps/server/src/repository/     github_id, github_installation_id, private, default_branch_head,
                                pull_request_sandboxes; RepositorySync.ts, what GitHub says of them;
                                Template.ts's nightly refresh of templates behind
apps/server/src/image/          built_commit, read by the build's ReadDefaultBranchHead
apps/server/src/repository/templateBuild.ts   checkoutBranchCommandOf, the branch step after the clone;
                                checkoutCommitCommandOf, a pull request's head
apps/server/src/sandbox/        branch, pull_request_number, pull_request_head; SandboxCredential.ts;
                                the step WriteGitHubAccess, with operation/scripts/sbx-github.sh
                                and write-github-access.sh; PullRequestReport.ts, the comment and
                                deployment; PullRequestSandbox.ts, each pull request's sandbox;
                                the steps CheckOutPullRequestHead, FollowPullRequestHead and
                                ReportPullRequest…
apps/server/src/connection/provider/image.ts   gh in the base image
apps/web/src/account/           Continue with GitHub on sign-in and sign-up; Link GitHub
apps/web/src/sandboxes/         Link GitHub in the New sandbox menu of someone unlinked; On a branch…
                                (new-sandbox-on-branch-dialog.tsx); each row's branch, and its
                                pull request
packages/ui/src/components/autocomplete.tsx   Base UI's Autocomplete in shadcn's combobox look
apps/web/src/repositories/      the repository search field; "App can't reach it" and its alert;
                                a template behind its branch; the Pull requests card
scripts/github-app.ts           bun run github:app: the manifest flow for a self-hosted installation
```

### In what order

1. This design.
2. **Sign in with GitHub:** the App's config and `bun run github:app`, Better Auth's GitHub provider
   with Continue with GitHub on the sign-in and sign-up pages, Link GitHub in Settings → Account,
   one user per person (the unique indexes, matching GitHub's verified addresses), and
   `Auth.githubTokenFor`.
3. **Repositories from GitHub:** `GitHubApp` (JWT, installation tokens), the search field,
   `github_id` and `github_installation_id`, and private clones in builds and VMs.
4. **git and gh in a sandbox:** the sandbox credential, the token endpoint, gh in the base image,
   `sbx-github` written at each start, commit identity.
5. **Webhooks:** the events endpoint, installation and repository changes, a revoked
   authorization, the hourly reconcile, and what the web app shows of a repository the App can't
   reach.
6. **Templates that follow the default branch:** a push making a template behind, the nightly
   refresh.
7. **Sandboxes on a branch.**
8. **Pull request sandboxes:** the setting, create, move and delete, members only, the comment and
   deployment, the reconcile (built 2026-12-04).

Later: the recipe read from each branch's `.sbx/` and recipe pull requests (`recipe_pull_requests`),
which the old sbx opened as a draft from the operator's copy; and, as Vercel's Protected Git Scopes
(Enterprise) do, a team claiming a GitHub organization so that its private repositories can only be
added to that team, not to a member's personal organization.

### Open for review

- A creator who hasn't linked GitHub gets a read-only sandbox, rather than one that writes as the
  App's bot.
- User tokens stay in Better Auth's `accounts`, encrypted, rather than in the secret store.
- A pull request from someone who isn't a member waits for a member to add the `preview` label,
  which starts its sandbox, and one from a fork gets none.

## Getting into a sandbox (designed 2026-12-07)

A person, a script or an agent gets into a sandbox over SSH: a shell, any of its ports, its files,
an editor, or an agent app that works on another machine. Every editor and agent app that reaches
another machine does it over SSH (Claude's desktop app, Codex, Zed, VS Code and Cursor, T3 Code), so
SSH is the base and the rest is built on it (owner, 2026-12-07):

- **Through sbx, always.** sbx checks who connects, wakes a paused sandbox and counts the use, as it
  does for previews. Nothing reaches a VM's SSH past sbx.
- **OpenSSH in the VM, and nothing of sbx's.** OpenSSH and websocat are packages of the base image,
  like process-compose, and an operation step starts them.
- **SSH multiplexes.** Shells, forwarded ports, file copies and an editor's channels are channels
  of one encrypted SSH connection, which sbx passes on without reading. sbx has no protocol of its
  own.
- **SSH is people's only.** sbx's server opens no SSH connection: previews go through the provider's
  private port addresses ("Reaching a port at the provider") and sbx's own commands through the
  provider's command API ("The operation's commands through the provider").

### How others do it

|                     | Path to the machine                                                   | In the machine                 | Who gets in                                                  | Several ports                       | Connecting wakes it |
| ------------------- | --------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------ | ----------------------------------- | ------------------- |
| Coder               | WireGuard, the peers' keys handed out by Coder's server after a check | its agent, its own SSH server  | anyone who reaches it: the server checked them first         | flows in one WireGuard tunnel, `-L` | yes                 |
| DevPod              | SSH inside SSH, over the provider's own pipe                          | its binary, its own SSH server | anyone who reaches it                                        | SSH channels                        | no                  |
| Codespaces          | SSH over GitHub's WebSocket relay, the person's SSH inside it         | an agent and OpenSSH           | a key sent through the relay; the relay's token is the check | SSH channels on one connection      | yes                 |
| Ona                 | its HTTPS gateway                                                     | its supervisor                 | keys per environment                                         | SSH channels                        | yes                 |
| Fly                 | WireGuard over WebSockets                                             | its own SSH server             | hour-long certificates from the organization's CA            | flows in WireGuard                  | no                  |
| Railway             | an SSH relay                                                          | unknown                        | keys on the account                                          | SSH channels                        | unknown             |
| Daytona             | an SSH gateway, a token as the user name                              | its daemon                     | the token, an hour by default                                | SSH channels                        | no                  |
| E2B, Modal, Sprites | websocat on a port URL; a public TCP tunnel; a WebSocket TCP proxy    | OpenSSH the user installs      | whatever that sshd allows                                    | SSH channels                        | Sprites             |

- All but Modal go through a relay or gateway of their own, which is where waking, access and
  activity live.
- Several ports are SSH channels on one connection, or flows in one WireGuard tunnel: nobody wrote a
  multiplexing protocol of their own.
- Host pickers (VS Code, Zed, Codex, T3 Code) list only concrete `Host` entries, never patterns, and
  Zed doesn't follow `Include`; DevPod and Codespaces write one `Host` per machine, and Coder added
  `--no-wildcard` for VS Code's list.
- T3 Code and OpenCode pass `ConnectTimeout=10` to `ssh`, which overrides the config and covers the
  SSH handshake as well as the connection; Claude's desktop app waits 30 seconds, then 90 on a second
  try, and Zed 60.

### The path

```
 laptop                       sbx's server                                provider     the VM
 ssh maple-fix-billing.sbx   (or an editor, an agent app, scp, rsync)
   └─ ProxyCommand: sbx ssh --stdio <sandbox id>
        ├─ GET /api/sandboxes/:sandboxId/ssh, x-api-key: would a connection open now?
        │    SshRelay: signed in?                                   no ─▶ 401
        │              no such sandbox, or deleting                    ─▶ 404
        │              a member of the sandbox's organization?      no ─▶ 403
        │              created by another member?                  yes ─▶ 403
        │              its state: failed ─▶ 409
        │                         paused ─▶ resume as the person ─▶ 503, Retry-After 3
        │                         creating, resuming, restarting, updating, pausing ─▶ 503
        │                         running ─▶ 204
        │    503: prints its message to stderr ("The sandbox is starting: machine (copying files,
        │    62%)"), asks again every 3 seconds, for up to 110 seconds
        └─ the same GET as a WebSocket, x-api-key
             SshRelay: the same checks
             └─ WebSocket to the port endpoint of 29023 ──────────────────▶ port URL ─▶ websocat :29023
                  none yet ─▶ 503, and the CLI asks again                              └─ 127.0.0.1:29022
                  then accepts the laptop's (a WebSocketPair, the request answered 101 at once,
                  the relay running on in that request): binary frames both ways, never read └─ sshd
                  every minute: more frames from the laptop than keepalives ─▶ last_active_at
                  every 30 seconds: still let in, still running on that VM?  no ─▶ closes it, with why
                       the check itself failed ─▶ stays open; four in a row ─▶ closes it, with why
```

- The relay is a route beside the API (`http/routes.ts`), as Better Auth's handler is, since an
  HttpApi endpoint takes no WebSocket upgrade. It authenticates as `/api` does: the session cookie
  or `x-api-key`.
- A refused WebSocket carries no message a client can read (a browser's none at all), so the CLI
  first asks the same URL without an upgrade, which answers 204 or why not, in JSON, and opens the
  WebSocket only on a 204.
- It opens the WebSocket at the provider first and only then accepts the client's, as the preview
  proxy does, so a VM whose websocat isn't up yet answers 503 and the CLI tries again.
- `sbx ssh --stdio` passes stdin and stdout through the WebSocket and says what it waits for on
  stderr, with the step a start is at, which `ssh` shows. The entries sbx writes set
  `ConnectTimeout 120`, after which `ssh` only says that the banner exchange timed out, so it gives
  up ten seconds sooner and says where the start is. `sbx ssh`, `sbx logs` and `sbx forward` wait
  for the relay before they run `ssh`, for up to five minutes. A failed sandbox is refused with why.
- The CLI's keepalives keep the laptop's WebSocket busy (workerd sends no pings of its own), and
  websocat (`--ping-interval 30`) pings the provider's, so no proxy on the way drops an idle one; the entries set `ServerAliveInterval 30` for the same
  reason from end to end.
- sbx closes a connection with why, which `sbx ssh --stdio` prints and `ssh` shows: "You no longer
  have access to this sandbox." or "The sandbox stopped running; connect again to wake it." A pause
  ends the provider's WebSocket first; its close isn't passed on, since it can't say why.
- `ssh` itself only says "Broken pipe" when its ProxyCommand ends, so the CLI says why whenever the
  other side ends a connection, also when no reason came with it (a new version of the Worker cuts
  its open connections). A failed read of the database never ends one: the check and the count of its
  use are tried again.
- Every byte goes through sbx's server: that is what waking and counting use cost, and an `rsync`
  of a large tree goes through it too.
- On Workers the relay pairs the client's WebSocket with a `fetch` of the provider's, as the preview
  proxy will.

### Who gets in

- Members of the sandbox's organization, checked when the connection opens and every 30 seconds
  after with the key or cookie it opened with, so someone removed, or a revoked key, loses its
  connections within a minute. Never anyone else, whatever the repository's preview access says.
- A member gets into the sandboxes they created and into pull requests', never another member's
  ("Coding agents", "Creator-only sandboxes"): every member logs in as the same user, so what someone
  signs in to there is usable by everyone who gets in.
- sshd lets in whoever reaches it, as Coder's and DevPod's SSH servers do. It listens on 127.0.0.1
  only, and only the relay reaches it, through the provider's port endpoint, which takes only sbx's
  token; the check is sbx's, at the relay. sshd still asks for a key, so its `AuthorizedKeysCommand`
  prints back the key offered; the CLI makes one the first time `sbx ssh` or `sbx ssh-config` needs it
  (`~/.config/sbx/id_ed25519`).
- No host key to trust either: the relay picks the VM by the sandbox's id, over TLS to sbx, so the
  entries set `StrictHostKeyChecking no` and `UserKnownHostsFile /dev/null`, as Coder's and
  Codespaces' do.

### In the VM

- The base image gets `openssh-server` and websocat (a release pinned by version and checksum).
  Neither runs as a system service; on Boat, whose own sshd answers on port 22 for Boat, that one is
  left alone.
- `StartSsh` is the first step of setting the application up (create, restart, resume), before
  `WriteGitHubAccess`; a new sandbox from a template fetches its branch at the same time. `start-ssh.sh` makes the VM's own host key under `/etc/sbx/ssh` when it is
  missing, and starts sshd (`sshd -f /etc/sbx/ssh/sshd_config`, as root: through `sudo`, or as it is
  where a provider runs commands as root) and websocat (`ws-l:0.0.0.0:29023` to
  `tcp:127.0.0.1:29022`) unless they run, as `start-processes.sh` does for process-compose; a resume
  that kept memory finds them running, and sshd reads its config again when the script changed it
  (a `HUP`, which restarts sshd and refuses connections meanwhile). It comes before the app's setup,
  so a sandbox whose app failed to start can still be got into. A failure is the application's
  failure, with why.
- sbx's ports in the VM (sshd 29022, websocat 29023) are below Linux's
  ephemeral range (32768–60999). They were 39022–39024, where an outgoing connection made at boot
  could hold one and make the bind fail. A VM started before the move listens on the old ports until
  its next start or resume: its previews reach the app's ports directly, and SSH to it fails until
  then.
- sshd's config: `ListenAddress 127.0.0.1`, `Port 29022`, `AllowUsers` the provider's login user
  (`LOGIN_USERS`, in the contract: `user`, or `root` on Modal, which blocks `sudo`), root login only
  there, `SetEnv HOME=/home/user SBX_SSH_SESSION=1` (one line, since sshd reads only the first
  `SetEnv`: `HOME` so root's sessions find the recipe's tools and the checkout, `SBX_SSH_SESSION`
  for the hook below), no passwords, the `AuthorizedKeysCommand` above, local and remote forwarding,
  and the SFTP subsystem (`internal-sftp`), which Claude's desktop app needs. Each sandbox's answer
  names its login user (`sshUser`), which `sbx ssh` passes as `-l` and `sbx ssh-config` writes as
  each entry's `User`.
- **A session gets the environment of sbx's own commands.** A shell (`sbx ssh <sandbox>`, an
  editor's terminal) is a login shell, and so is a command (`sbx ssh <sandbox> -- <command>`,
  `ssh <host>.sbx <command>`, an editor or agent running one), as `bash -lc` is for sbx's own: it
  reads `/etc/profile.d/`, with mise's shims on `PATH` (`mise.sh`), the recipe's `ENV`
  (`sbx-env.sh`) and the app's env (`sbx-sandbox-env.sh`, "The app's env in the VM"), then
  `~/.profile`. sshd alone runs a command in a non-login `bash -c`, which
  reads only `/etc/bash.bashrc` and `~/.bashrc` (Ubuntu builds bash to read them for sshd), and
  both return early when not interactive; on Boat, `bin/rails` then ran Boat's own Ruby 4.0.1
  instead of the recipe's 3.4.4. So `start-ssh.sh` writes `/etc/sbx/ssh/login-shell.bash` and
  sources it on the first line of `/etc/bash.bashrc`: in a session of sbx's sshd
  (`SBX_SSH_SESSION`, which it unsets) that runs a command, it runs the command again with
  `exec bash -lc "$BASH_EXECUTION_STRING"`, which keeps its stdin, exit code and `SHLVL`.
  - It is in the VM, so every client gets it, not only the CLI; and in `/etc/bash.bashrc`, which
    bash reads whatever the home, so it holds for root on Modal and a recipe's dotfiles can't drop
    it. `BASH_ENV` can't do it (bash run by sshd reads the two files instead), nor `ForceCommand`
    without taking SFTP out of sshd.
  - Another sshd's sessions, such as Boat's own on port 22, are left alone, and so are SFTP and
    forwarding, which run no shell.
  - It is written at every start, so a sandbox gets it at its next create, restart or resume; the
    base image is unchanged, so no image is rebuilt.
  - sbx's own commands go through the provider's command API, not sshd, and ask for `bash -lc`
    themselves.
  - The recipe's `ENV` is in `/etc/profile.d/` where steps are replayed in a VM (Boat, Daytona's
    templates) and in E2B's builds. An image Modal builds, and Daytona's base image, keep it only in
    the image's config, which sshd doesn't hand to its sessions, so commands over SSH there don't get
    it yet.
- websocat listens on every address, since Daytona's proxy doesn't reach a server bound to loopback.
  Both ports are sbx's own: `checkRecipe` refuses them for a process, as it refuses a provider's
  reserved ports.

### The CLI

`apps/cli` is the `sbx` binary: Effect's CLI module (`effect/cli`) over the typed client of `Api`,
compiled by `bun build --compile` for macOS, Linux and Windows on x64 and arm64, and attached to
each release. Its commands follow the API's groups, so each later command is one endpoint's
parameters as options and its answer as a table, or JSON with `--json`:

```
sbx login [<server URL>] | logout | whoami
sbx sandbox list | create | restart | ssh | forward | logs | open  built in this stack
            pause | resume | delete                               one per endpoint, later
sbx recipe prompt | schema | check | save | template               a recipe written by your own agent
sbx service list, sbx connection list                              what a recipe can use, and where it runs
sbx repository …, sbx connection add …, sbx service add … later
sbx ssh-config
sbx ssh, sbx forward, sbx logs, sbx open                           short for sbx sandbox …
sbx update                                                         the newest release, in this binary's place
sbx feedback "<note>" | - [-f key=value]                           a note to sbx's team, below
```

- `sbx login` signs in with Better Auth's device authorization (RFC 8628), so it works from a
  terminal without a browser, over SSH or in an agent: it prints a code and opens
  `<web origin>/device`, where the person, signed in, approves it. With the session it gets (Better
  Auth's bearer plugin) it creates an API key named after the machine, keeps it in
  `~/.config/sbx/config.json` (mode 600) with the server's URL, and signs the session out.
  `sbx logout` deletes the key; Settings → Account lists a person's keys, each with Revoke.
  On a server its key still works on, `sbx login` only says who is signed in, since agents run it
  on every setup; signing in as someone else there takes `sbx logout` first. A key the server refuses,
  or another server, signs in again and deletes the key the machine held.

```
 terminal: sbx login <url>           sbx (Better Auth)                    browser, signed in
 ─────────────────────────           ─────────────────                    ──────────────────
 POST /api/auth/device/code ───────▶ device_codes row: pending
   ◀── device code, ABCD-EFGH,
       <url>/device?user_code=…
 prints the code, opens the link ─────────────────────────────────────▶  /device?user_code=…
                                     GET /device: claims it for them ◀── reads the code
 POST /device/token, every 5 s       approve or deny            ◀────── Approve
   ◀── authorization_pending … then a session token
 with it as a bearer token:
   POST /api-key/create {name: <machine>} ──▶ api_keys row
   POST /sign-out                    the session ends; only the key stays
 ~/.config/sbx/config.json (600): url, key id, key
 every later call: x-api-key ──────▶ Auth.session: the key's person, in the organization they used
                                     last; a revoked key ──▶ 401
```

- A code the person types, on `/device` or in the setup's Sign in row, is approved by the button
  under it (`DeviceCodeForm`): copying it from their own terminal is the check. A link with the code
  in it always asks for Approve or Deny, since someone else may have sent it.
- `SBX_URL` and `SBX_API_KEY` take the config file's place, for agents and CI; `sbx logout` then
  refuses, since the key isn't the CLI's to delete.
- A key acts in the organization its person used last in the web app (a key's session has no
  active organization), and isn't metered: Better Auth's default of ten requests a day per key is
  switched off. A revoked or unknown key is answered 401, and the CLI says to sign in again.
- A sandbox on the command line is its id, its SSH host, or a prefix of either that names one. A
  repository is `owner/name` as on GitHub, its id, or a name only one of the organization's has.
  `sbx sandbox create` without one lists the organization's to pick from, in a terminal; without a
  terminal it fails, so a script never waits on a prompt.
- `--wait` on `sbx sandbox create` and `restart` ends when the app is up, when the sandbox settles
  without it, or when it stays at one step for longer than any start takes (`patienceMinutesOf`),
  so an agent never waits on a stuck start for good. It fails with the error and what to do
  (`nextStepsOf`): fix the recipe when the app failed, try again once when sbx or the provider did,
  stop when the same error comes back. The sandbox's page shows the same (`SandboxTrouble`), with
  Restart, Start over for one that never came up, and a prompt for the person's agent
  (`sandboxFixPromptOf`). All of them are in the contract's `sandbox/problems.ts`.
- `sbx --completions <shell>` prints Effect's completion script, in which a tab after a repository or
  sandbox argument runs `sbx completion-names repositories` or `sandboxes` (hidden from `--help`) for
  the names as they are then. It answers nothing when signed out, offline or after three seconds.
  PowerShell's script completes commands and flags only.
- Nobody edits a file for it. `install.sh` and `sbx update` run `sbx completion-setup` (hidden too),
  and a release run in a terminal does the same on its first use, which reaches those who updated
  from a release without it. It writes the script to `~/.config/sbx/completion.<shell>` for the shell
  in `SHELL`, so a new terminal doesn't wait for `sbx`, and once adds the lines that read it to the
  end of `~/.bashrc` (`~/.bash_profile` on macOS, where there is one) or `~/.zshrc`, or to fish's
  completions folder. A file that already mentions sbx's completion is left as it is, and lines the
  person took out stay out, as a release then only brings the script up to date.

### Installing it

`curl -fsSL https://<app>/install.sh | sh` installs the CLI on macOS and Linux. The script is a
static file of the web app (`apps/web/public/install.sh`), so every sbx, self-hosted ones too,
serves it at its own origin. It reads GitHub's API without signing in, since the releases
repository is public, so it needs no `gh`:

```
 install.sh                               api.github.com, github.com (no token)
 ──────────                               ─────────────────────────────────────
 uname ──▶ sbx-<darwin|linux>-<x64|arm64>  (arm64 under Rosetta)
 GET /repos/<repository>/releases ───────▶ newest cli-v* that isn't a prerelease
 GET /releases/tags/<tag> ───────────────▶ the asset's sha256 digest
 download the asset, check its sha256 ───▶ $SBX_INSTALL_DIR/sbx, else ~/.local/bin/sbx
```

- The whole script is one function called on its last line, so a pipe cut short installs nothing.
- It parses GitHub's indented JSON with `awk`, as a machine without `jq` has to.
- Windows has no `sh` to pipe it into, so the script points to the `.exe` on the releases page.

### Feedback

People and their agents tell sbx's team what went wrong the way Vercel's and Neon's CLIs do: one
command, `sbx feedback "<note>"` (or `-`, the note on stdin), with `-f key=value` fields for what it
is about (`type`, `repository`, `model`, `expected`, `actual`). Inside a sandbox, `sbx-app feedback
"<note>"` does the same with no sign-in: it sends the sandbox's credential, as `git` and `gh` there
do, and the note goes out as the person who created the sandbox (a pull request's has no person, so
nobody is named to reply to). The sandbox's brief tells the agent about it, so an agent that sbx
gets in the way of offers to send it once the person agrees.

The web app has a round feedback bubble in the bottom-right corner of every signed-in page, which
grows into a box for the same note; the setup guide sits left of it. The web app adds what helps
find what the person saw: the page, the browser, the window, language, time zone, theme, the last
ten errors (uncaught, unhandled rejections, `console.error`, failed queries and mutations), and the
PostHog replay of the visit where one is recording (production, with consent; password and
`data-secret` inputs, process logs and links that sign someone in are masked, and requests' headers
and bodies are never recorded). Every path mails the note to the support inbox with the person's
address as its reply-to, so the team answers by replying. No table and no dashboard: the inbox is
where support already happens. The recipe prompt has the agent note each hiccup sbx gives it in
`.sbx/hiccups.md` and, after its report, offer them as feedback.

```
 sbx feedback - -f type=recipe       the feedback bubble          sbx-app feedback "<note>"
   + source=cli, version, os           + page, browser, errors,     (in a sandbox)
                                         replay                       + application state
        └──────── POST /api/feedback ────────┘                     POST /api/feedback/sandbox
                  Authentication: the person                       the sandbox's credential
                  Feedback.sendFeedback                            Feedback.sendSandboxFeedback
                         │                                           SandboxStore.credentialSandbox
                         │                                           + sandbox, repository, branch
                         └──────────────── feedbackEmail ─ Mailer ─▶ support inbox
                                           reply-to: the person, when there is one
```

### Which sbx this is, and updating it

Every compiled `sbx` carries what it was built from, stamped in by `bun build --define`: a release
(`.github/workflows/release-cli.yml`, run by pushing a `cli-v*` tag, which publishes the
release with its binaries) its tag and commit, a checkout's build
(`bun run --filter @sbx/cli build`) its commit. `sbx --version` prints `sbx v0.1.0 (8655c78)` for a
release, `(8655c78, local build)` for a checkout's and `(dev)` when Bun runs the source, so two builds
of one `package.json` version no longer look alike.

`sbx update` replaces a release binary with the newest `cli-v*` release:

```
 sbx update                              api.github.com, github.com (no token)
 ──────────                              ─────────────────────────────────────
 refuse: run from source, saying how to update it instead
 GET /repos/<repository>/releases ─────▶ newest cli-v* that isn't a prerelease
 GET /releases/tags/<tag> ─────────────▶ sbx-<os>-<arch>[.exe], its sha256 and URL
 refuse: a link, or a checkout's build, printing the curl line that puts the release there
 sha256 of this binary is that one? ──▶ "already the latest", done
 download the asset ──────────────────▶ <binary>.update, next to it
 its sha256 is the release's, it runs (--version)
 rename <binary>.update ──▶ <binary>     one file system, so the swap is atomic
                                         (Windows: the running one is renamed to .old first)
```

- It downloads from GitHub's public API and release URLs, as `install.sh` does, not through sbx's
  server, which would carry each ~90 MB binary through the Worker. It sends no token, so a person
  who installed with `curl` needs nothing else to update; an unsigned client gets 60 API requests
  an hour, and an update makes two.
- "Current" is the binary's own sha256 against the asset's digest GitHub lists, not the version
  number, so it also catches a release whose version didn't change, and a binary built before
  builds were stamped.
- A link is left alone: what it points to (a checkout's `dist/sbx`, a package manager's file) is
  updated where it came from, and the refusal prints the commands that put the release in the
  link's place.

### Sandboxes in the host pickers

`sbx ssh-config` keeps one `Host` per sandbox the person can open, in a block of `~/.ssh/config`
between `# sbx: start` and `# sbx: end`. The block is replaced whole, under a lock, by writing a
temporary file and renaming it, and nothing else in the file changes. One entry per sandbox, not a
pattern, since the pickers list only those; in the file itself, since Zed doesn't follow `Include`.

```
Host maple-fix-billing.sbx
  HostName sandbox_01kbx…7k2q
  User user
  ProxyCommand "/usr/local/bin/sbx" ssh --stdio %h
  IdentityFile ~/.config/sbx/id_ed25519
  IdentitiesOnly yes
  StrictHostKeyChecking no
  UserKnownHostsFile /dev/null
  LogLevel ERROR
  ConnectTimeout 120
  ServerAliveInterval 30
```

- A picker shows the host and little else, so a sandbox's **SSH host** is `<repository>-<name>.sbx`:
  lowercase, every other character a `-`, at most 63 characters, the repository's name cut first.
  The name is what the person typed (`sbx sandbox create --name`, Name in the web app), or its branch
  and when it started, `main-dec30-1810`, on the clock of the time zone the create names (UTC for an
  agent's session, which names none); a pull request's is `pr-12`. A host its organization already
  has gets a number (`fix-billing-2`), found while the create holds the organization's row
  (`sandbox/sandboxNames.ts`). Both are stored (`sandboxes.name`, `sandboxes.ssh_host`) and never
  change, since saved SSH environments hold on to the host. The API answers them with each sandbox,
  so the web app and the CLI name it alike.
- The block goes first in the file, since `ssh` takes the first value it finds for each option, and
  ends with `Host *`, so what follows it applies to every host again. A config that is a link (into a
  dotfiles repository) stays one: the file it points to is rewritten, keeping its mode.
- `sbx sandbox list`, `sbx sandbox delete` and `sbx ssh` bring the block up to date, once the person
  added it, so one deleted in the web app stays until the next of them; the
  menu-bar app will on its own. `sbx ssh-config --remove` takes it out.
- `sbx ssh <sandbox> [<command>]` needs no block: it passes the same options on `ssh`'s command
  line.
- On Windows the OpenSSH client runs the `ProxyCommand`; Claude's desktop app's own client runs one
  only when `sh` is on the `PATH`.

### Ports, files, logs and the apps

- `sbx forward <sandbox> 5173 15432:5432` is `ssh -N` with one `-L` per port on one connection
  (`ExitOnForwardFailure yes`), and prints each local address first. A port is the sandbox's, served
  on the same one here, or the port here, then the sandbox's, as `ssh -L` and `kubectl port-forward`
  write it. A taken port here fails with `ssh`'s reason. A port the recipe names as a preview is
  better opened as its preview, which a phone or a colleague can open too.
- Files are scp, sftp and `rsync -e ssh` with the SSH host; nothing of sbx's.
- `sbx logs <sandbox> [<process>] [--follow] [--tail <n>]` runs a script of the CLI's over SSH
  (`bash -c`, nothing installed in the VM), which asks process-compose on its socket in `~/.sbx`:
  without a process, the processes and their states; with one, its lines. sbx's own probe process
  stays hidden, and a name the recipe doesn't have is refused with the ones it has. `--follow` asks
  for a terminal at the far end when there is one here, so Ctrl-C ends the reader in the VM too.
  Before the processes start it prints setup's output, which `setup.sh` keeps in
  `~/.sbx/setup.log`, and with `--follow` goes on to the process; it first says on stderr which step
  the start is at, or which one failed.
- `sbx open <sandbox> --in code|cursor|zed|claude|ssh` (a shell, without `--in`) writes the SSH
  hosts, since the app reads them from `~/.ssh/config`, wakes the sandbox and waits until the relay
  would let SSH in (the CLI's preflight, without a WebSocket), then opens the app on the checkout,
  `checkoutPath` in the API, as the system opens a link:
  `vscode://vscode-remote/ssh-remote+<host><path>` (Cursor's the same under `cursor://`),
  `zed://ssh/<host><path>`, `claude://code/new?ssh_host=<host>&ssh_folder=<path>`, or a shell in the
  checkout. Waking first also lets in the apps with a ten-second limit (T3 Code, OpenCode), which
  take the host from the config themselves. A link no app takes fails with the link, to open by hand.
- A sandbox's row in the web app gets Connect, a dialog of the commands above for it, each with a
  copy button: signing the CLI in and `sbx ssh-config` once on each machine, then `sbx open` with an
  app picked, `sbx forward` with the ports its recipe names, and `sbx logs`. Installing the CLI isn't
  in it yet: the binaries are attached to the repository's releases, which have no public address.
- Agents whose vendor runs them on machines of ours (Amp's orbs, Claude's self-hosted runners) are
  in "Coding agents".

### Processes and their logs in the web app

The sandbox page lists the recipe's processes and streams a process's log. The server reads them
from process-compose's own API, which listens on a Unix socket in `~/.sbx`: `start-ssh.sh` starts a
second websocat on `PROCESS_API_PORT` (29024) that passes bytes to that socket, and the server
reaches it through the provider's endpoint for the port, as the SSH relay reaches its websocat.

```
 GET /api/sandboxes/:id/processes ─────▶ Processes.list ─▶ portEndpoint(29024)
   (HttpApi, ProcessApi)                    ─▶ GET /processes ─▶ websocat ─▶ process-compose.sock
                                            ◀─ name, status, restarts, exit code, start (sbx_health hidden)
 GET /api/sandboxes/:id/processes/:name/logs?tail=200   (WebSocket, ProcessRoutes, beside the API)
   ─▶ Processes.streamLog ─▶ ws /process/logs/ws?name=…&offset=…&follow=true
   ◀─ one ProcessLogMessage per frame: the last lines, then each new one
   every 30 s: still a member, still let in, still the same running VM? else closed (1001)
```

- **Who reads them.** Whom `letsIn` lets in: the creator, or every member for a pull request's
  sandbox. A log shows what its creator signed in to, the same reason SSH is creator-only.
- **Nobody's use.** Reading wakes nothing and moves no `last_active_at`: a paused sandbox answers
  `ProcessesUnavailable`, and an open log tab doesn't keep a sandbox up.
- **A sandbox started before this** has no websocat on 29024 until its next start (a restart or a
  resume that doesn't keep memory), and answers `ProcessesUnavailable` meanwhile.
- 29024 joins `SBX_PORTS`, so a recipe can't take it.

### Use, and pausing an unused sandbox

A sandbox has one clock, `last_active_at`, and one TTL. If an open connection counted as use, an
editor or a terminal left open would keep its sandbox up forever: SSH sends keepalives, editors
their own heartbeats, and a preview tab its hot-reload WebSocket. So only what someone sends counts:

- Opening a connection is use, as a preview request or opening a preview's WebSocket is.
- While a connection is open, only what the laptop sends counts; a build's log streaming back never
  keeps a sandbox up on its own.
- Keepalives don't count. sbx can't read SSH, so it goes by rhythm: a keepalive is one small frame
  at a fixed interval, and typing and an editor's requests are more frames than that. More than two
  frames from the laptop in a minute (`ssh`'s keepalive every 30 seconds) is use, fewer isn't; the
  line is still to be measured against VS Code, Zed and Claude's desktop app.
- A preview's WebSocket counts once, when it opens; hot reload in a tab left open keeps nothing up.
  A person watching a long build without typing gets the sandbox paused at its TTL, as on a
  preview nobody visits.
- A pause closes the sandbox's connections; editors reconnect on their own, which wakes it.
- Work in the VM that nobody is connected to (an agent's run, a build): before pausing, the job asks
  the VM through the provider (`ProviderClient.exec`, `probe-activity.sh`); see "Coding agents",
  "Staying up while an agent works".

### One way into the VM, tried and undone

Once people's SSH worked, sbx used the same path itself: its server kept one SSH connection to each
running sandbox, and the previews were channels on it from 2026-12-08, the operation's commands from
2026-12-07. Both went back to the provider on 2026-12-14: the commands to its command API ("The
operation's commands through the provider"), the previews to its private port addresses
("Previews", "Reaching a port at the provider"). sbx's server holds no SSH client: SSH goes from
the CLI through the relay to websocat in the VM, and nowhere else.

| Through the provider (today)                                                                                                                                   | Over SSH (2026-12-08 to 2026-12-14)                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `portEndpoint` for each preview's port, with each provider's way in: E2B's token from `connectSandbox`, Boat's cookie, Daytona's header, Modal's connect token | one port endpoint, websocat's; a preview is a channel to `127.0.0.1:<port>` in the VM |
| `isPortClosed`, read from each provider's 502 page (Daytona's and Modal's never checked against a live sandbox)                                                | a refused channel, the same everywhere                                                |
| a server bound to loopback: Boat's relay, unreachable on Daytona, unchecked on Modal                                                                           | reached on every provider                                                             |
| `Host` the provider's; the preview's own `Origin` dropped, `Location` rewritten for the preview                                                                | `Host: localhost:<port>` and the preview's `X-Forwarded-Host`, which Vite takes as is |
| no connection held by sbx's server                                                                                                                             | one SSH connection per running VM, an SSH library in the server                       |

A provider client creates, reads, pauses, resumes and destroys VMs, builds images, reads webhooks,
hands out a port's private endpoint (a preview's, or websocat's for the relay), and runs every
command sbx runs in a VM (`exec`).

- Previews stay separate origins: what the app sees in `Host` doesn't change what the browser checks,
  so a page on `web-<id>` that calls `api-<id>` still needs CORS.

### The operation's commands through the provider (built 2026-12-14)

Every command sbx runs in a sandbox goes through the provider's command API, `ProviderClient.exec`:
the operation's steps (`StartSsh`, `WriteGitHubAccess`, the recipe's steps, `setup`, starting and
stopping the processes, `CheckHealth`, `StopRunner`), starting an agent's runner (`AgentDispatch`)
and the idle probe (`SandboxJobs.pauseUnusedSandboxes`). SSH is for the CLI, through the relay. No secret
is in a command's arguments: providers list them (envd's process list), keep them (Boat's and
Daytona's command history) or echo them in errors.

```
 SandboxOperationSteps, AgentDispatch.startRunner, SandboxJobs' idle probe
   │ exec({ externalId, command, cwd, env, secrets?, timeout })
   │   env: plain strings, or Redacted for a secret (the sandbox credential, the App's git header,
   │        an agent's token); secrets: ones inside other values (service outputs in a URL or in
   │        process-compose's config)
   ▼
 makeProviderClient: the provider's client, its outputTail redacted on the way back
   │ commandScript (shell.ts): exec 2>&1, export each env value, cd, the command
   ▼
 ┌─ E2B, Modal: stdin ──────────────────────────────────────────────────────────────────────┐
 │  argv: timeout <deadline + 30 s> bash -lc 'read exactly <bytes> bytes; eval them </dev/null'│
 │  E2B:   process.Start(tag, stdin) ─▶ on Start, sendInput(script) ─▶ output streamed         │
 │         interrupted ─▶ SIGTERM by its tag                                                    │
 │  Modal: execContainer ─▶ containerExecPutInput(script, eof) ─▶ output read in 50 s holds    │
 └──────────────────────────────────────────────────────────────────────────────────────────┘
 ┌─ Boat, Daytona: a file ──────────────────────────────────────────────────────────────────┐
 │  upload the script to /tmp/sbx-command-<uuid>                                               │
 │  argv: bash -c '<remove /tmp/sbx-command-* older than 10 min>;                              │
 │                 chmod 600 "$1" && exec 3<"$1" && rm -f "$1";                                │
 │                 exec timeout … bash -lc "read exactly <bytes> bytes; eval" <&3' _ <path>    │
 │  Boat:    executeSandboxCommand, waited ≤ 5 min; else detached ─▶ polled,                   │
 │           interrupted ─▶ stopCommand                                                        │
 │  Daytona: toolbox session `sbx`, async, through tail ─▶ polled ─▶ its logs                  │
 └──────────────────────────────────────────────────────────────────────────────────────────┘
   ▼
 { exitCode, outputTail with each secret value ─▶ [redacted] } ─▶ the step's journal, a failure's message
```

- **Only the script's length or its path is an argument.** The script holds every env value, so it
  reaches the VM on stdin (E2B, Modal) or in a file (Boat and Daytona have no stdin for a command).
  The shell reads exactly the script's bytes, so a script cut short runs nothing (exit 125).
- **A file lives only until the command starts.** Neither provider's upload sets a mode, so the
  command first makes it `600`, opens it, deletes it, and runs what it opened. A server that dies
  between the upload and the command leaves a file, which the next command on that VM removes after
  ten minutes.
- **A deadline in the VM.** `timeout` ends the command and its process group 30 seconds after the
  caller's deadline, so a command whose server went away doesn't run forever; the caller's deadline
  normally comes first and fails the call as a retryable `timeout`, as before. A runner started
  detached (`setsid`) and process-compose keep running, as they should.
- **Failures keep their output, without secrets.** `outputTail` stays in a failed command's
  message and in the journaled step results, so a failed recipe step or `setup` says why. Before it
  leaves the provider client, every `Redacted` env value and every one of `secrets` that appears in
  it becomes `[redacted]`, and so does the end of one that a cut-off tail starts with. The secrets
  passed: the sandbox credential (`WriteGitHubAccess`), the App's git header (`RunRepositorySteps`,
  `FetchBranch`, `CheckOutPullRequestHead`), every secret service output the recipe's env names
  (every command of the operation, since `setup` and the processes get them, also inside
  `SBX_PROCESS_COMPOSE_CONFIG`), and an agent's token (`ORB_TOKEN`, `AgentDispatch`). A value
  that went through a transformation (base64, URL encoding) isn't recognized.
- **The same steps, the same journal.** Every step keeps its name and its `CommandResult` schema,
  so an operation in flight replays across the deploy. `OpenSshAhead` was never a journaled step
  and is gone.
- **As the provider's login user.** `LOGIN_USERS` (in the contract) is the sandbox user, or root on
  Modal, which blocks `sudo`, so a recipe's root steps work. People log in over SSH as the same user,
  so what the operation made in the checkout is theirs to change.

Measured 2026-12-07 on E2B: a restart to a healthy app took 8.9–10.0 s
with E2B's `exec` and 10.7–11.9 s over SSH, opened ahead; a resume 8.8–8.9 s and 10.1–11.3 s. The
commands over SSH paid for opening a connection (E2B's port endpoint, a WebSocket through E2B's
proxy, SSH's handshake) and a round trip more per command.

### Where the code goes

```
packages/contract/src/sandbox/SandboxApi.ts      name and sshHost on each sandbox
packages/contract/src/sandbox/ssh.ts             SSH's ports, the apps `sbx open` opens
packages/contract/src/sandbox/vm.ts              the sandbox user, its home, the checkout, the probe process
packages/contract/src/account/cli.ts   the CLI's client id and the user code's shape
apps/cli/src/
  main.ts                         the commands, grouped like the API
  SbxClient.ts                    the typed client of Api with the saved API key
  errors.ts                       what a command fails with, each with the message it prints
  login/Login.ts                  device authorization, the API key, deleting it
  login/Credentials.ts            the config file, or SBX_URL and SBX_API_KEY
  login/commands.ts               login, logout, whoami
  openCommandOf.ts                opening a link in the app the system has for it
  sandbox/commands.ts             list, create (--branch, --wait), restart (--wait), and ssh, forward, logs and open under sbx sandbox
  sandbox/sandboxNamed.ts         a sandbox on the command line
  ssh/commands.ts                 ssh (and --stdio), forward, logs, open, ssh-config
  ssh/Relay.ts                    waiting while a sandbox wakes; ssh's ProxyCommand over the relay
  ssh/SshConfig.ts                the block in ~/.ssh/config, and the CLI's key
  ssh/scripts/process-logs.sh     sbx logs, in the VM
.github/workflows/release-cli.yml the binaries, attached to each release
apps/server/src/ssh/
  SshRoutes.ts                    the relay's route, beside the API
  SshRelay.ts                     who connects, waking, the provider's WebSocket, use; closing on a pause
  websocatRequestOf.ts            the WebSocket to websocat, through the provider's endpoint
apps/server/src/http/webSockets.ts                       frames between two WebSockets: the relay, previews
apps/server/src/sandbox/operation/scripts/start-ssh.sh   StartSsh
apps/server/src/connection/provider/image.ts             openssh-server and websocat in the base image
apps/server/src/connection/provider/shell.ts             a command's script, on stdin or in a file; redacting
apps/server/src/connection/provider/makeProviderClient.ts  every exec's output redacted of its secrets
tools/shell-checks/command-delivery.test.ts              both deliveries and the redaction, run on bash
apps/server/src/auth/Auth.ts      the device authorization and bearer plugins; their device codes
                                  get a table, exempt from organization_id like sessions
apps/web/src/routes/device.tsx    /device: a code typed in, or the one in the link
apps/web/src/account/enter-device-code.tsx, approve-device.tsx   approving a CLI's sign-in
apps/web/src/account/device-code-form.tsx                        a typed code, there and in the setup
apps/web/src/account/api-keys.tsx                                the API keys in Settings → Account
apps/web/src/sandboxes/connect-dialog.tsx                Connect
```

### In what order

1. This design.
2. **The CLI and signing in:** `apps/cli`, `sbx login` and `logout`, approving on `/device`, API
   keys in Settings → Account, `sbx sandbox list`, the release builds.
3. **SSH into a sandbox:** OpenSSH and websocat in the base image, `StartSsh`, the relay, `sbx ssh`,
   `sbx ssh-config`, use and its limit.
4. **Ports, logs and the apps:** `sbx forward`, `sbx logs`, `sbx open`, Connect in the web app.
5. **Previews over SSH:** an SSH connection per VM in sbx's server, the proxy through it, one answer
   for a closed port instead of each provider's, and Boat's loopback relay gone; measured first.
   Undone on 2026-12-14: previews go through the provider's private port addresses again
   ("Reaching a port at the provider"), and sbx's server has no SSH client.
6. **The operation's commands over SSH:** the server's SSH connection for every step's command but
   `StartSsh`, one login user per provider (`LOGIN_USERS`), and `writeFile` gone. Undone on
   2026-12-14: every command goes through the provider again, with no secret in its arguments.

Later: the rest of the CLI's commands; a menu-bar app on the CLI (list, create, wake, open in); the
coding agents (C10, "Coding agents"); and the CLI finishing the SSH handshake itself, so an app with
a ten-second limit waits on its session instead of failing.

### Not checked yet

- That each provider's port URL carries an SSH connection's WebSocket for hours, binary frames and
  all, and how long each lets one sit idle. E2B's did for minutes; Boat, Daytona and Modal aren't
  checked.
- How often VS Code, Zed and Claude's desktop app send something over an idle connection.
- An editor that reconnects on its own after a pause wakes the sandbox, and the new connection
  counts as use: an editor left open with nobody at it wakes its sandbox after every pause.
- On E2B, sshd's port also answers on the VM's own address, which E2B forwards; only E2B's proxy,
  with the sandbox's token, reaches it.
- `sbx ssh` and the ProxyCommand on Windows.
- An SSH client library on Bun over a WebSocket, and in a Durable Object.

### Open for review

- sshd trusts the relay instead of checking a key of the person's. The alternative is Codespaces':
  the CLI sends its key with each connection and sbx writes it into the VM before relaying, one
  `exec` the first time a laptop meets a VM.
- A member gets into only the sandboxes they created and pull requests'; one whose creator left the
  organization lets no one in.
- Every byte goes through sbx's server.
- An app with a ten-second limit fails the first connection to a sandbox that takes longer to wake,
  unless `sbx open` woke it.
- Once previews move onto SSH, an app that builds absolute URLs from `Host` gets `localhost` unless
  it reads `X-Forwarded-Host`.

## Coding agents (designed 2026-12-08)

A coding agent works in a sandbox in one of two ways (owner, 2026-12-08):

- **Over SSH, any harness.** An agent app on a laptop (Claude's desktop app, Codex, T3 Code,
  OpenCode, VS Code, Cursor, Zed) works on a sandbox through what "Getting into a sandbox" built.
  There are too many harnesses to know each one, so sbx knows none of them: the recipe installs a
  harness, the harness signs in its own way, and sbx keeps a sandbox up while something in it works.
  This is the general way.
- **Through a vendor's self-hosted runner.** The vendor runs the agent and its UI, and hands each
  session to a machine sbx gives it. One adapter per vendor, all of the same shape: Amp's orbs first
  (owner, 2026-12-08), then Devin's outposts and Cursor's self-hosted workers, then Claude Code's
  self-hosted environments and Warp's workers, which only Team and Enterprise plans can use. Every
  other agent gets in over SSH.
- **sbx holds no one's login.** A runner's machine gets a token the vendor issues for that one
  session. Over SSH, the app brings its own sign-in, or the person signs in inside the VM. Anthropic
  and OpenAI keep a person's subscription out of a hosted service's hands ("What the vendors allow",
  below), so neither a store of logins nor a proxy that adds one to an agent's requests is sbx's.

### How others do it

Vendors that hand their agents' sessions to machines someone else runs (2026-12):

| Vendor              | Hands out work through                                                                               | Tells the machine                                                     | Available                    |
| ------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------- |
| Claude Code         | `claude self-hosted-runner orchestrator`, a spawn hook per session                                   | the account's email, repository and revision, a single-use work order | public beta, Team/Enterprise |
| Amp                 | `amp orb provider`, a dispatch program per job (spawn, pause, delete)                                | the orb's id and type, a short-lived token                            | all plans                    |
| Cursor / Grok Build | `cursor-agent worker controller --spawn`, a hook per task                                            | Cursor's user id, the repository, a token per claim                   | GA; pools on Enterprise      |
| OpenAI Agents API   | `codex exec-server --remote`, one per session                                                        | the session's environment id                                          | alpha                        |
| Devin               | Outposts' fleet API (list and watch the queue, claim a session), then `devin worker start --session` | the session's id, the outpost and its token                           | Pro, Max, Teams              |
| Warp                | `oz-agent-worker`'s Command backend, a dispatch and a cancel program per task (JSON on stdin)        | the run's id and its task credentials                                 | Enterprise                   |
| GitHub Copilot      | a GitHub Actions job on a self-hosted runner                                                         | the repository; Copilot clones it itself                              | since 2025-10                |

- Each controller connects out to its vendor; none needs an address of sbx's.
- Only Devin documents an API that does the controller's job (list, watch, claim); the others take
  work only through the vendor's binary. Claude's orchestrator and Amp's provider are one process
  per environment key or provider token. E2B, Daytona, Modal and Cloudflare already serve Devin's
  outposts from their sandboxes.
- Others pair one long-lived machine instead, which runs a daemon of theirs and takes every session
  of its owner, in a worktree each: Capy (`capy dock`), Factory (`droid computer register`, Bring
  Your Own Machine), GitHub Copilot's custom environments (`copilot --environment-host`) and one
  Devin worker (`devin worker start`, a personal outpost). The vendor can't start or wake that
  machine (GitHub wakes only a codespace), so in sbx it is a creator-only sandbox the person pairs
  over SSH, kept up by the probe while a session works: the SSH way, not a runner.
- Amp, Devin, Cursor, Capy and Claude Code's runner keep the agent's loop and its model calls at the
  vendor, and the machine runs only its tools; Warp's Claude Code and Codex run on the machine and
  call their providers from there.
- Coder's Agent Relay (private preview) already makes a workspace per Claude Code or Cursor session.

Agent apps that work on another machine over SSH:

| App                  | The agent runs                                | Its sign-in                        | Puts in the VM                              | With the laptop gone |
| -------------------- | --------------------------------------------- | ---------------------------------- | ------------------------------------------- | -------------------- |
| Claude's desktop app | in the VM                                     | the app's, renewed while connected | its engine in `~/.claude/remote`, over SFTP | keeps working        |
| Codex app            | in the VM (`codex app-server`)                | signed in inside the VM            | nothing: `codex` on the login shell's PATH  | not documented       |
| T3 Code              | in the VM (its server runs `codex`, `claude`) | signed in inside the VM            | `~/.t3/runtime`                             | not documented       |
| OpenCode             | in the VM (`opencode serve`)                  | the server's                       | `opencode`                                  | while it runs        |
| VS Code, Cursor      | the model in the vendor's cloud, tools in VM  | the laptop's                       | their servers                               | VS Code's agent host |
| Zed                  | on the laptop, tools in the VM                | the laptop's                       | `~/.zed_server`                             | stops                |

- Tools for one person put that person's login in their machine: signed in there (t3boat runs
  the vendor's CLI login on the machine, its callback port forwarded to the laptop) or copied in
  (Terragon, Coder's user secrets, Boat's connected Claude account, which Boat writes into the
  sandbox's login shells on every resume).
- Tools for teams share one organization credential, or warn that a shared machine's stored logins
  are readable by everyone who connects (Coder's shared workspaces), which is sbx's case: every member
  logs into a VM as the same user.

### Over SSH, any harness

- **Installing.** A harness goes in through the recipe's Dockerfile, as any tool does
  (`RUN npm install -g @openai/codex`). Apps that bring their own part put it there on connect
  (Claude's desktop app, the editors). sbx's base image carries only what sbx itself starts (Amp's
  CLI, for its orbs) and what agents expect of any machine: Node with npm, and a headless Chrome
  ("A browser and Node in every sandbox", below).
- **Signing in.** The app brings its sign-in, or the person signs in inside the VM and the harness
  keeps it in the home directory. sbx stores none.
- **What the vendors allow** (their docs, read 2026-12-08):
  - Anthropic (Claude Code's "Legal and compliance"): a person may sign in to the unmodified Claude
    Code with their own subscription, also where a platform hosts it; a third party may not collect,
    store or intermediate Claude.ai credentials or session tokens, and a sign-in completes through
    Anthropic's own flow. Running or preinstalling Claude Code in a hosted product takes Anthropic's
    Commercial Terms and an unmodified binary.
  - OpenAI (Codex's "Authentication", Sign in with ChatGPT): Codex's docs sign a remote machine in
    with a device code or a forwarded callback port, or copy the person's `~/.codex/auth.json` to it
    over SSH. An app that spends ChatGPT plans itself is open to open-source and locally run apps; a
    hosted or paid one applies to OpenAI first.
  - So sbx's server holds no subscription: no account-wide sign-in written into every sandbox and no
    proxy that adds one (Boat's Agents & Proxying does both), unless Anthropic or OpenAI agree to it.
    Amp needs neither: it is one of OpenAI's plan partners, and its orbs get only a session's token.
- **Creator-only, never shared** (owner, 2026-12-08; no sharing, owner, 2026-12-09). A sign-in made
  inside a sandbox is usable by everyone who gets in, since every member logs in as the same user.
  Anthropic's and OpenAI's terms let a person use their own subscription, not make it available to
  others, and a harness's plugins keep logins of their own. sbx can't tell which sandboxes hold one,
  so a sandbox a person creates is **creator-only**, and nobody can share it: the relay lets a member
  in only when they created it, or when it has no creator (a pull request's, which is the
  organization's). That follows from `created_by_user_id`, so it needs no column, and sandboxes made
  before the change are their creators' too. Every member still sees the sandbox, acts on it and
  opens its previews, which keep their repository's preview access; a colleague who wants to work on
  the branch starts a sandbox of their own on it. Previews, through the provider's port addresses,
  and sbx's commands, through its command API, are unchanged. `sbx ssh-config` writes entries only for the sandboxes the person can get
  into. Built: "Creator-only sandboxes", below.
- **Staying up while an agent works** (built 2026-12-08, "Staying up while an agent works" below).
  Claude's desktop app's engine, VS Code's agent host and a CLI in tmux keep working with nobody
  connected, so the relay sees no use. Before `pauseUnusedSandboxes` pauses a sandbox past its TTL,
  it asks the VM whether something works: its processes used more than 0.5% of one CPU since the
  last probe, or `~/.sbx/busy-until` holds it. One that works is marked used instead of paused.

- **Slow wakes.** `sbx ssh-config` writes `ConnectTimeout 120`, as Claude's desktop app asks of a
  ProxyCommand that wakes a machine. Apps with a shorter limit (T3 Code's ten seconds, Cursor's
  about a minute) are opened with `sbx open`, which wakes the sandbox first.
- **Later: signing in once.** A token made to be copied (Claude's `setup-token`, an Amp access
  token, a Codex API key) stays in the laptop's keychain, and the CLI writes it into the person's
  own sandbox's memory over its own SSH connection on each connect, so sbx's server never sees it. A
  ChatGPT sign-in can't be copied (each renewal invalidates the copies) and stays per sandbox. Ask
  Anthropic before carrying a `setup-token`: a CLI that carries one may count as intermediating it.

### Creator-only sandboxes (built 2026-12-09)

```
 a member                                     sbx's server
 sbx ssh | forward | logs | open <sandbox> ── the sandboxes and account.me ─▶ letsIn? no ─▶ refused, no ssh run
 sbx ssh-config, sbx sandbox list, sbx ssh ── the same ─▶ ~/.ssh/config: an entry for each it lets in
 ssh's ProxyCommand ── GET /api/sandboxes/:sandboxId/ssh ─▶ SshRelay: a member? letsIn? no ─▶ 403, with why
                                                             every 30 s: the same, no ─▶ closes the connection
 Connect in the web app ── letsIn? no ─▶ only its creator can connect; New sandbox on <its branch>

 letsIn(sandbox, userId): created_by_user_id is none (a pull request's sandbox) or is userId
```

- **No column.** Who gets in follows from `created_by_user_id`: its creator, or every member when it
  has none (a pull request's). Nothing records or changes it, so nobody shares a sandbox, and
  sandboxes made before the change are their creators' too.
- **One rule.** `letsIn(sandbox, userId)` (the contract's `sandbox/letsIn.ts`); the relay, the CLI
  and the web app all ask it.
- **Only getting in is the creator's.** Every member still lists, pauses, resumes, restarts and
  deletes the sandbox; its previews keep their repository's preview access, since they go through
  the provider's port addresses, not the relay. A colleague who wants to work on the branch
  starts a sandbox of their own on it.
- **The relay** answers 403 ("Only its creator gets into this sandbox; start one of your own on its
  branch") before it would wake the sandbox, and asks the same rule in its 30-second check.
- **The CLI** asks for the sandboxes and who it is signed in as (`account.me`) together. `sbx ssh`,
  `forward`, `logs` and `open` refuse a sandbox it doesn't let in before running `ssh`; `sbx
  ssh-config`, and `sbx sandbox list` and `sbx ssh` when they refresh the block, write entries only
  for the sandboxes it lets in.
- **The web app.** A creator-only sandbox's row shows a lock with "Only you" or "Only" and its
  creator's name. Connect tells a member it doesn't let in that only its creator can connect and
  that its previews still open for them, and offers New sandbox on its branch, a sandbox of their
  own (`POST /api/sandboxes` with its repository and branch). A personal organization shows none of
  it: nobody else is in it.
- **Open.** A sandbox whose creator left the organization lets no one in; any member can still
  delete it.

### Staying up while an agent works (built 2026-12-08)

```
SandboxIdlePause, every minute
  SandboxStore.unusedPastTtl: running, its last use plus its TTL passed
  each one, 16 at a time:
    ProviderClient.exec, 45 s ─────────────────▶ probe-activity.sh, in the VM
      SBX_UNUSED_SECONDS: since its last use       reads /proc/*/stat and ~/.sbx/busy-until,
                                                    compares ~/.sbx/activity-reading, writes it anew
                                             ◀── { cpuSeconds, windowSeconds, heldForSeconds }
    held, or cpuSeconds ≥ 0.5% × windowSeconds ──▶ markActive: last_active_at = now, stays up
    neither, or no answer within 45 seconds ────▶ pause, as sbx, at the revision it read
```

- **What it counts.** Each process's CPU ticks from `/proc/<pid>/stat`, its own and those of the
  children it waited for, so a build's short-lived commands count through the shell or agent that
  ran them. Left out: everything that already ran when sbx's sshd started (`/run/sbx-sshd.pid`),
  which is the VM's own (the provider's agent, systemd, a desktop) and the same rule on every
  provider; sshd and websocat themselves, though a person's shell under sshd counts; process-compose
  and everything under it (the app); and the probe, with the deadline it runs under. E2B's agent, `envd`, alone idles at 0.8% of a
  CPU, more than the threshold.
- **Where the last reading is.** In the VM, `~/.sbx/activity-reading`: each process by its pid and
  start time (a pid is reused), its parent and its ticks. The server keeps no state, and a VM that
  resumes with its memory keeps its reading. A process that ended since, which its parent waited
  for, is in its parent's ticks now, so its reading is taken off; one reaped further up counts
  again, which errs toward keeping a sandbox up one TTL more. The first probe of a VM counts each
  process from its start.
- **The window.** The seconds since that reading, but never more than since the sandbox's last use
  as the server counts it (`SBX_UNUSED_SECONDS`), so a pause in between doesn't thin out the work
  since. Work between the reading and that use still counts in it once, which errs the same way. The
  CPU is a share of the window, since TTLs run from 5 minutes to a day.
- **`busy-until`.** A Unix time anything can write to hold the sandbox
  (`date -d '+30 min' +%s > ~/.sbx/busy-until`), such as a harness's hook when a turn starts; the
  probe reads it with the VM's clock.
- **When it doesn't answer.** A VM that answers nothing in 45 seconds, fails, or prints what the
  server can't read is paused as before, with a warning in the log. Every probe is logged with its
  numbers, to tune the threshold.
- **The plan's limit.** A sandbox the probe keeps up still counts toward its plan's running
  sandboxes ("Billing"), so a member who needs the place pauses it; pausing never checks a limit.

Measured on E2B (4 vCPUs) on 2026-12-08, over two minutes each, beside the app's vite and
http-server (left out). The CLIs are unmodified (Claude Code 2.1.337, Codex 0.174.0) and talk to a
stand-in for the model in the VM, with a fake key: one that holds the request and sends nothing, and
one that streams thinking (Anthropic's Messages) or a reasoning summary (OpenAI's Responses) at
about 60 tokens a second. The stand-in's own CPU is left out of the numbers.

| In the VM, besides the app                                        | Share of one CPU |
| ----------------------------------------------------------------- | ---------------- |
| Nothing, or a shell in tmux                                       | 0.00%            |
| Codex `exec`, its model sending nothing                           | 0.07%            |
| Codex's TUI at its prompt                                         | 0.13%            |
| Claude Code's TUI at its prompt                                   | 0.29%            |
| Claude Code headless (`claude -p`), its model sending nothing     | 0.38%            |
| Codex `exec`, reading a streamed answer                           | 0.92%            |
| Claude Code headless, reading a streamed answer                   | 1.05%            |
| Claude Code's TUI, its model sending nothing (the spinner)        | 3.1%             |
| Claude Code's TUI, reading a streamed answer                      | 4.4%             |
| Codex's TUI, reading a streamed answer                            | 28%              |
| A build: Hono's `bun install` and `tsc` (12 CPU seconds in 7.5 s) | 160%             |

- 0.5% sits above everything that waits on its person and below every agent reading its model's
  answer. Over a TTL of an agent at work its tool calls add to that.
- CPU alone can't tell a headless agent whose model sends nothing yet (the time to a first token, a
  long tool on the vendor's side) from an idle one: both are under 0.4%. That is what `busy-until`
  is for.
- A harness left running at its prompt stays under the line, so a forgotten session doesn't keep
  its sandbox up.

### Self-hosted runners (Amp's orbs built 2026-12-08)

```
 Amp                         controllers container                 sbx's server                         the VM
  ▲                           supervisor ── GET /api/agent-runners ─▶ account ids and vendors
  │ one connection per token     ├─ on launch: POST /api/agent-runners/:agentAccountId/credentials
  │                              │          ◀── vendor token and account-specific dispatch key
  │                              └───────── POST /api/agent-runners/reports ─▶ each controller's
  │                                         connected, refused or failing,     state, as its
  │                                         when it changes and every minute   account's key status
  └──── amp orb provider (one agent account's token)
          └─ a job: sbx-dispatch ──── POST /api/agent-runners/:agentAccountId/jobs ─▶ AgentDispatch
               asks again every 2 s    { operation, sessionId, sessionType, token, vendorUrl,
               until the job's end       repeated }
                                         spawn ─▶ agent_sessions row and its sandbox, created in one
                                                  transaction; or resumed (an operation, as a person's)
                                                  once it runs: ProviderClient.exec start-runner.sh ▶ amp orb bootstrap,
                                                  the token a Redacted env value                      detached, its group in
                                                                                                      ~/.sbx/runner.pid
                                         pause ─▶ the sandbox's pause: its StopRunner step ────────▶ stop-runner.sh, then
                                                                                                      the provider's pause
                                         delete ─▶ the sandbox deleted, the row with it
                                       ◀── { state, message } at once; done when state is the job's
                                           end (running, paused, deleted), within Amp's five minutes
```

- **No sign-in per machine.** The agent's loop and its model calls run at the vendor, as the person
  signed in there; the machine only runs its tools, with a token the vendor issues for that one
  session (Amp's `ORB_TOKEN`, Claude Code's work order). So an orb needs no login of anyone's.
- **An agent account** (`agent_accounts`, `agent/`): one member's account at a vendor whose runner
  hands sbx work: the vendor, its member (`user_id`), and its key in the secret store, named after
  the account id. The supervisor requests the key only on launch or restart.
  Settings → Coding agents lists a person's own; `/api/agent-accounts`; `sbx agents`.
- **Whose sandbox.** An Amp personal provider's token is a member's account, so its orbs' sandboxes
  are that member's: created as them, creator-only, and git pushes as them (`sbx-github`). Workspace
  providers come later (owner, 2026-12-08): Amp doesn't say whose thread a job is for, so their
  sandboxes would have no creator and push nothing until sbx asks Amp's API for the thread's author.
- **Which repository.** Amp passes no repository, branch or person. Each repository's orb type is
  its name, `<owner>-<repository>` (`AgentRunner.sessionTypeOf`); the account lists them
  (`sessionTypes`, under Settings → Coding agents and in `sbx agents list`), to add as the
  provider's orb types in Amp. An orb's sandbox starts on the default branch, and the agent makes
  its own. A type two repositories share is refused (`AgentSessionTypeUnknown`, 422).
- **A repository sbx doesn't know gets a plain sandbox** (owner, 2026-12-22): a session with no
  type, or one no repository has, a Claude chat with no repository picked or one not in sbx. No
  repository is added. The sandbox (`repository_id` and `branch` null) runs the base image on the
  organization's default connection, picked under Settings → General (`connections.is_default`,
  at most one), else the first connected. Its operation starts the VM and SSH and records the
  application `unverified` at once (`RecordPlainReady`): no checkout, recipe, app, previews,
  services or GitHub access of sbx's. The vendor clones: Claude's runner without
  `--repository-folder`, through Anthropic's git service with the GitHub the person connected on
  claude.ai (`--use-anthropic-git-proxy`); Amp only where its orb provider has Repository Setup on.

```
 spawn ─▶ repositoryOfType ─▶ known ──▶ Sandbox.create (repository, template, app)
                          └─▶ none ──▶ Sandbox.createPlain (default connection, base image)
                                         └─▶ VM ─▶ StartSsh ─▶ RecordPlainReady ─▶ runner clones
```

- **Shared lifecycle.** Every job and poll checks membership, even while the controller still holds a dispatch key.
  SSH, previews and existing agent sessions ask the sandbox module for the next step.
  An SSH or preview request can wake a paused sandbox. Only a fresh spawn asks to retry a failed one.
  Explicit API commands still report an invalid action to their caller.

```
    job or poll ─▶ AgentAccount.activeAccount ─▶ AgentDispatch
                       no session + spawn ─▶ Sandbox.create and session insert together
                       existing session ──────┐
    SSH and preview requests after access ────┴─▶ SandboxStore.ensure
                                                     └─ SandboxMachine.nextStep
                                                          ├─ ready, wait or failed
                                                          └─ action at observed revision ─┐
    explicit API action ──────────────────────────────────────────────────────────────────┴─▶ applyAction
```

- **One sandbox per orb** (`agent_sessions`: the account, the vendor's id for the session, `ORB_ID`,
  and its sandbox; one row per account and id, and per sandbox). A spawn of an orb with no row
  creates the sandbox and the row in one transaction (`Outbox.withTransaction`, so the
  sandbox's `SandboxRun` is enqueued only if both are written); with a paused sandbox, resumes it; with a
  running one, starts its runner; with one being deleted, waits and then makes a new one. A spawn
  that can't (no connection, no base image, or the plan's running sandboxes all in use, which a
  resume meets too) is refused (`AgentSessionNotStarted`, 409) with why.
- **Answering within five minutes, by asking again.** A job's request is answered at once with
  `{ state, message }`; `sbx-dispatch` prints each new message (a spawn's go to the thread's setup
  log) and asks again every 2 seconds until the state is the job's end (`AGENT_JOB_ENDS`), giving up
  after four and a half minutes. No request is held open while a sandbox is created, and each one
  only reads the row and acts, so asking again is the same job, as Amp asks of every job. A
  repeated spawn (`repeated`) that finds the sandbox failed reports it instead of restarting it
  again; the first one restarts it.
- **The token stays out of the journal.** The sandbox runs its usual operation; once it runs, the
  dispatch itself starts the runner through the provider (`ProviderClient.exec`, as the login
  user): `start-runner.sh` (`agent/scripts/`) gets the token as a `Redacted` env variable, which
  `exec` writes into the script it hands the VM on stdin or in a file it deletes, never into a
  provider's arguments, and redacts from the output; it stops the runner started before, prepares the checkout and starts
  `amp orb bootstrap` with `setsid`, detached, logging to `~/.sbx/runner.log`, its process group
  and the boot's id in `~/.sbx/runner.pid`. It counts as started once it has run 15 seconds (a
  refused token ends it in about four, and its last lines, the token redacted, are the refusal's
  reason). The token reaches no workflow's journal, no table and no log line.
- **Every pause stops the runner first.** The sandbox operation's pause, whoever asked for it (Amp,
  the TTL, a person), runs `StopRunner` before the provider's pause when the sandbox belongs to an
  agent session (`SandboxStore.hasRunner`): `stop-runner.sh` sends the group TERM, then KILL after
  10 seconds, so a resume never brings back a runner whose token expired; the next spawn starts it
  with a new one. A VM sbx can't reach is paused anyway. A pause the provider makes on its own (Boat
  archiving at its TTL) can't stop it first, so `start-runner.sh` stops the old group itself, and a
  pid file from before a reboot names no group (the boot's id differs).
- **Claude Code's self-hosted environments (built 2026-12-21; refusals tested with a real key).** An
  environment key (claude.ai → Admin settings → Cloud environments) runs one
  `claude self-hosted-runner orchestrator`, whose `spawn-runner` hook is `sbx-dispatch` (a link in the
  image). Each session queued with no runner runs the hook once, with the session in
  `CLAUDE_RUNNER_*` and a single-use work order in a file: `ClaudeController` reads the repository
  from its GitHub URL (as `owner/name`, `ClaudeRunner.sessionTypeOf`, so nothing is added at the
  vendor), the branch, and the starter's email, and the work order is the job's token. The hook may
  run 285 seconds (`--hook-timeout`, under a 600-second lease), so the work order stays in its memory
  until the sandbox runs, as Amp's token does. The sandbox is the member's whose verified email
  started the session (`AgentJob.requesterEmail`), or who linked that email (below); none is
  refused for who it is, since every member of the Claude organization can send sessions to the
  environment. Every later spawn of the session asks again,
  and only that member, while still a member, gets the sandbox back: the account has no member of
  its own whose leaving would stop it. In the VM, `claude self-hosted-runner
  --capacity 1` registers with the work order and uses sbx's checkout as its clone
  (`--repository-folder`). Claude sends no pause or delete: an idle session is released after 30
  minutes, its runner exits, sbx's TTL pauses the VM, the next message spawns it again under the same
  session id, and three days paused deletes it. Claude shows its person nothing a spawn hook prints
  (only the admins' Activity tab does), but it shows what a runner's checkout hook prints under the
  session's View details. So when sbx refuses a session (`AgentSessionNotStarted`, 2) or can't
  start it yet (`AgentSessionNotStartedYet`, timeouts, 1), the hook exits 0 and starts a message
  runner (`start-message-runner.sh`) with the work order, whose checkout hook prints sbx's message
  and fails with that code. Claude retries a failed session up to three times, 20 to 60 seconds
  apart, whatever the code (tested with claude 2.1.353). When the message runner doesn't start,
  the hook itself exits with the code and a `user-message:` line, which only admins see.

  A Claude email no member has verified is linked from an email (`AgentLink`). The link lives in
  Better Auth's `verifications`, through `RequestAuth.verifications`: `agent-link:<SHA-256 of the
  secret>` holds the account and address for 24 hours, and `agent-link-sent:<account>:<address>` is
  reserved for a day, so an address gets at most one email a day even when spawns race. Opening the
  link signed in, as a member of the account's organization, consumes it (Better Auth makes that
  atomic, so it links once) and writes `agent_links`, one row per account and email with the member
  who linked it. That email's later sessions run as them while they stay a member. A verified
  member's own email always wins over a link. Better Auth v1 has one email per user, so it has no
  place for this mapping itself.

  ```
  spawn, requester ana@acme.com ─▶ creatorOf: verified member? ─ yes ─▶ that member
                                        │ no
                                        ▼
                                   agent_links: linked to a member still here? ─ yes ─▶ that member
                                        │ no
                                        ▼
                                   offer: reserve agent-link-sent:… (taken within a day: stop)
                                        ─▶ verifications: agent-link:<hash> = {account, address}
                                        ─▶ Mailer: "Link ana@acme.com to sbx" ─▶ ana@acme.com
                                        ─▶ AgentSessionNotStarted ─▶ message runner tells her
  /agent-links/<secret>, signed in ─▶ POST /api/agent-accounts/links {token}
                                        ─▶ consume agent-link:<hash> ─▶ agent_links row = member
  ```

  ```
  claude.ai ── session queued on the environment ──► Anthropic
                                                        ▲ polls (environment key)
  controllers container: claude self-hosted-runner orchestrator   (one per team's Claude account)
       │ spawn-runner hook = sbx-dispatch, work order in memory
       ▼
  POST /api/agent-runners/:agentAccountId/jobs ──► AgentDispatch
       │ requester's email → member (verified), every spawn
       │ create or resume the sandbox as that member
       ▼
  VM: claude self-hosted-runner --capacity 1 (work order in env) ──► Anthropic
  ```

- **Paused or failed three days, deleted.** Claude Code never sends a delete, and Amp's may never
  come, so the hourly `AgentSessionCleanup` (`AgentDispatch.deletePausedSessions`) deletes an agent
  session's sandbox once it has been paused or failed for three days (owner, 2026-12-21), as sbx
  (`Actor.Job`), at the revision it read. Such a row changes only when something acts on it, so its
  `updated_at` is when it got there. The row goes with the sandbox, and the vendor's next spawn of
  that session gets a new one. A person's own sandboxes are kept.
- **Removing an account keeps its sessions.** `agent_sessions.agent_account_id` becomes null, so
  the sandboxes stay agent sandboxes: a pause still stops their runner, and the same three days
  delete them. A member deletes one sooner from its page.
- **The checkout.** With Repository Setup off in Amp, an orb expects its checkout at
  `/home/user/workspace/repo` with `origin/HEAD` set; `start-runner.sh` links it to the sandbox's
  checkout and sets `origin/HEAD` to the default branch, so the agent edits what the app runs. A
  real directory there means Repository Setup is on, and the spawn is refused saying to turn it off.
  Amp still runs the repository's `.agents/setup` and `.agents/resume`, after the recipe's `setup`.
- **Pausing.** Amp pauses an orb when its thread goes quiet. The sandbox's TTL and the probe apply
  too, so an orb nobody uses is paused either way, and Amp's next spawn resumes it in about ten
  seconds, inside the two minutes Amp waits for an orb.
- **Amp's CLI in the base image**, pinned (the version and checksums the controllers image uses), at
  `/usr/local/bin/amp` as Amp requires: each vendor's `AgentRunner.installCommands` are steps of the
  base image, so no recipe has to install it.
- **The Terminal and Desktop tabs.** The Terminal needs tmux, which `ubuntu:24.04` lacks, and Amp
  downloads ripgrep into an orb without it, so the base image installs both. `amp orb desktop ensure`
  refuses an image without Amp's Wayland stack, so the
  base image has it as Amp's docs list it ("Bring Your Own Image"): the packages Amp's own image
  installs, and `/opt/amp-wayland` (labwc and the waymote stream) unpacked from the layer of Amp's
  orb image that holds it, pinned by its digest. That labwc was built on Debian 13 and asks for a
  newer libinput and libwacom than Ubuntu 24.04 has, so Debian 13's go into `/opt/amp-wayland/lib`,
  which Amp's desktop puts first on the library path. A systemd drop-in gives `amp-desktop.service`
  its session's own `PULSE_SERVER`: Boat's machine points PulseAudio clients at its own server in
  `~/.config/pulse/client.conf`, where Amp's desktop can't find its sink and ends its session.

### Cursor's pools and Devin's outposts (not yet run against either vendor)

Both keep the agent's loop and its model calls at the vendor, on the person's own plan there, as
Amp and Claude do: the sandbox gets a token for one session and runs only the agent's tools.

```
 Cursor (Enterprise)            controllers container                         the VM
  ▲ pending runs on pool "sbx"   cursor-agent worker controller --session-token --identity-audience sbx
  │ claim ─▶ session token,        (one per team's service account key)
  │          identity token        └─ spawn-worker hook, killed at 60 s:
  │                                   setsid -f sbx-dispatch ─▶ POST …/jobs (spawn) ─▶ AgentDispatch
  │                                   (its own session; the        the requester's email from the
  │                                    supervisor still waits      identity token; once the VM runs:
  │                                    for it in /proc)            cursor-agent worker start, the
  │ ◀── POST /v0/private-workers/claims/:id/fail                   token in a 0600 file ──────────▶
  │     with sbx's message when sbx refuses
  └──────────────────────────── worker connects with CURSOR_AGENT_WORKER_ID ◀──────────────────────

 Devin (Pro, Max, Teams)        controllers container
  ▲ GET /opbeta/outposts,        sbx-devin-outposts (one per member's service user token), every 5 s:
  │ GET …/devins (the queue)       pending on one of its outposts ─▶ claim ─▶ sbx-dispatch spawn
  │ POST …/devins/:id/claim          (GET …/:agentAccountId/session-types)     ─▶ devin-remote serve,
  │   ─▶ connect token, gateway                                                   connect token in env
  │ POST …/devins/:id/release      claimed by us, suspended  ─▶ sbx-dispatch pause, then release
  │ POST …/:id/operator-message    claimed by us, terminated ─▶ sbx-dispatch delete, then release
  │ POST …/devins/:id/claim        held, every minute        ─▶ renews the claim (it lapses in ~5 min)
  │ GET …/devins/:id               gone from the queue       ─▶ terminated: delete; row gone: pause
  └── sbx's refusal shown in the
      session's banner
```

- **Cursor's account is the team's** (`AGENT_ACCOUNT_OWNERS`), like Claude's: an admin adds a
  service account key, and each run starts as the member whose verified email the claim's identity
  token names (`owner_email`, with its nonce, agent id and worker id checked against the claim). A
  wake (`CURSOR_WAKE=1`) carries no identity token, so the job says `resumed`, and `AgentDispatch`
  resumes the session's sandbox while its creator is still a member, without asking who sent it; a
  wake with no sandbox is refused. Cursor sends wakes only when the pool has a worker-ready window
  (`workerReadyTimeoutSeconds` above 0), which an admin sets through Cursor's API; sbx registers
  the pool without one.
- **Cursor's hook has 60 seconds**, then its process group is killed, and its exit code is only
  logged: Cursor holds the claim either way, and the run fails when its worker doesn't connect in
  time. So the hook (`controller/cursor/spawn-worker.sh`) starts `sbx-dispatch` in a session of its
  own and returns, marking each line it writes (`sbx-dispatch: `), since its output reaches the
  supervisor with the controller's, which is read for the key's refusal. A refusal fails the claim through Cursor's API with sbx's message, which Cursor
  shows the person; for that the controller passes its key to the hook as `SBX_CURSOR_API_KEY`,
  since `--session-token` keeps `CURSOR_API_KEY` from it.
- **Devin's account is a member's.** A queue entry names its outpost and nothing else, no person and
  no repository, so the session runs as the member whose token claimed it, and each repository is
  an outpost named after it (`<owner>-<repository>`, which the person adds in Devin). Devin shares
  outposts across its account, so the poller claims only on outposts named after the organization's
  repositories (`GET /api/agent-runners/:agentAccountId/session-types`) and leaves other workers'
  alone; when two members' tokens see the same outposts, whichever claims a session first runs it,
  and a later claim by the other's account is turned away (`AgentSessionNotStartedYet`), so its
  resume reaches the sandbox it has. Anyone the outpost is shared with in Devin, and Devin's
  automations, can start a session on it, and it runs as that member, with their GitHub access:
  that is how Devin's shared outposts work (owner, 2026-12-24), so sbx doesn't refuse it. A session sbx
  refuses gets Devin's operator banner with sbx's message, its claim is released, and sbx leaves it
  alone for ten minutes, so the claim doesn't bounce; one that may start later is released and tried
  again after 30 seconds. A session that asks for the container image Devin built for its outpost
  is never claimed: sbx runs it in its own sandbox, and says so in the banner. Nor is one whose
  network policy is on (`spec.network_policy`), which Devin leaves the outpost to enforce and sbx's
  sandboxes can't.
- **Devin has no controller CLI**, only its Fleet API, so `controller/devin/outposts.ts` is sbx's
  own, built into the image as `sbx-devin-outposts`. It runs at most 8 `sbx-dispatch` at once, each
  for at most 5 minutes, gives every Devin call 30 seconds, releases a claim when anything after it
  fails, and backs off a session whose claim or settle failed. It polls the queue every 5 seconds (as
  `devin worker start` does) instead of watching it, asks sbx for the session types at most once a
  minute, and remembers what it claimed only in memory: after a restart it finds its claims again by
  `acceptor_id` (`sbx-<agent account id>`) and starts again any claim Devin holds for it whose
  runner hadn't connected (a restart, or a lost claim answer or release), but a session that ended
  while it was down leaves its sandbox to sbx's own pause and delete timers. A claim lapses about 5
  minutes after it was made or renewed and the session goes back to the queue while its runner
  works, so sbx renews each claim it holds every minute, and claims a lapsed one back without
  starting its runner again. A session it held that leaves the queue is deleted only when the whole
  queue was read and Devin answers that it terminated; when its row is gone, which Devin also does
  to sessions that only sleep, its sandbox is paused, and sbx's own timer deletes it later. Only one
  may run per account: a second with the same acceptor id renews the first one's claims and starts
  their runners again.
- **Not handled yet:** a running session whose runner stopped (its sandbox paused for being idle,
  or restarted by a person) keeps its claim and isn't started again, so the person sees it stall
  until they stop it.
- **`devin-remote`** is pinned in the base image; a session that pins another release
  (`spec.remote_binary_sha`, passed as `runnerVersion`) gets it downloaded next to it, checked
  against the `.sha256` Devin publishes with it. A sandbox whose template was built before
  `devin-remote` joined the base image gets the pinned release downloaded the same way, checked
  against the checksum pinned in code. It runs in `~/.sbx/devin/sessions/<id>`, with the
  sandbox's checkout linked into `repos/`, where Devin looks for it.
- **Not checked yet:** neither vendor has run a session on sbx. Which variable marks Cursor's and
  Devin's agent commands (`CURSOR_CONVERSATION_ID` and `DEVIN_TOOLS_PORT`) comes from their
  binaries, not their docs, and `devin-remote` may set its own `BASH_ENV` in the agent's shells,
  which would skip sbx's app env and notice there.

### The workspace first, the app behind it (designed 2026-12-16, built 2026-12-17)

An agent needs a VM it can get into, a checkout and git. It doesn't need the app: services,
`setup`, the processes and the health check only show that the app runs. Today a sandbox is
`running` only after all of it, so a spawn waits for the app, and a step of the app's that fails
before the checkout (the preview relay's bind, 2026-12-16) leaves the agent nothing to work in.
Every start (create, restart, resume) is split in two at the point a template already stands for:

```
 SandboxRun (create, restart, resume): the workspace, what the agent waits for
   … the VM runs ─▶ StopSetup (restart) ─▶ StartSsh ─▶ WriteGitHubAccess
     ─▶ StopProcesses (restart) ─▶ the checkout
   (FetchBranch, or RunRepositorySteps / RunRecipeSteps as today, MarkPrepared; a resume:
   ReadProcessesRunning) ─▶ CheckOutPullRequestHead
   (a new VM from a template: FetchBranch runs beside StartSsh ─▶ WriteGitHubAccess)
   ├─ all done:   RecordWorkspaceReady: running, application_state starting
   │              + Outbox.enqueue(SandboxApplication { sandboxId, operationId, revision,
   │                applicationStart: Prepared { recordedPlan } | Resumed { booted, movedHead } }),
   │                one transaction
   └─ one failed: RecordSucceeded: running, application_state unprepared, with the step's output
                  (the VM runs, so the sandbox isn't failed; a restart prepares it again)

 SandboxApplication, queue sandbox-application:<id>: the app, in the background
   WriteApplicationState(starting) ─▶ AwaitServiceResources (a resume: only
     those still being made, ReadServiceResourcesBeingMade) ─▶ ReadServiceOutputs
     ─▶ WriteApplicationState(starting, StartApplication) ─▶ StopProcesses
     ─▶ RunSetup ─▶ StartProcesses ─▶ CheckHealth ─▶ RecordApplicationState (healthy, failed,
     unverified) ─▶ WriteApplicationState(the outcome) ─▶ ReportPullRequestDone
   before each phase (ReadApplicationInProgress, ReadBeforeStartingApplication, ReadBeforeSetup,
     ReadBeforeStartingProcesses, ReadBeforeHealthCheck, ReadBeforeRecordingApplicationState),
     and every 2 seconds during AwaitServiceResources, RunSetup and CheckHealth: the sandbox
     still running at the job's revision, else it ends, recording nothing
   WriteApplicationState ─▶ /var/lib/sbx/application/ in the VM: sbx-app, and the shells' notice

 spawn ─▶ SandboxStore.ensure ─▶ running?
            ├─ unprepared: a fresh spawn restarts it; a repeated one reports why
            └─ any other application_state: start the runner at once; the spawn's last answer
               says the app's state then (its step, or a failure already known) and sbx-app
```

- **The seam is the template.** The workspace phase gets the VM to what a template holds: the
  repository checked out on its branch, the recipe's steps, `mise install` and `prepare`. A sandbox
  from a template gets there with one fetch; one from the base image runs the repository's steps
  first, as today. An agent then works with the recipe's tools and dependencies in place.
- **sshd starts before the runner.** The idle probe counts nothing that already ran when sbx's sshd
  started ("Staying up while an agent works"), so a runner started before it would count as the
  VM's own and the sandbox would be paused under the agent. `StartSsh` stays the first step, with
  only a template's `FetchBranch` beside it, which leaves nothing running, and an
  agent over SSH gets in as soon as the sandbox is `running`.
- **No action waits on the app (owner, 2026-12-16).** `setup` may run 30 minutes and the health check its
  `health_timeout`. Left inside `SandboxRun`, a pause or a delete would wait behind it in the
  sandbox's queue. In its own queue it runs beside the next operation, fenced by the revision
  `RecordSucceeded` wrote, as `CheckHealth` already is: an operation that moves the sandbox on makes
  its next step end it, and its results write nothing.
- **An operation stops the app's command in flight.** `RunSetup` runs `setup` in a process group of
  its own (`~/.sbx/setup.pid`, as the runner's). A restart or a pause first sends that group TERM,
  then KILL (`StopSetup`, beside `StopRunner`), so two setups never run at once and a pause doesn't
  snapshot one halfway. A delete only destroys the VM. A resume finds no processes running after a
  setup that never finished, so it runs setup again, as it does after a reboot.
- **A restart that is done has stopped the old app (2026-12-30).** The next start's job waits in the
  same queue as the last one's, which could sit in its health check for the whole `health_timeout`
  (or, once a pause cut its command off, until that command's deadline): a restart reported success
  in two seconds while the old command kept running. So the restart itself stops the processes, and
  a job's long waits end within seconds once its revision is no longer the sandbox's
  (`untilMovedOn`). `e2e/sandbox-restart.test.ts` drives both, and the resumes above, with the real
  jobs, scripts and process-compose.
- **`unprepared`**, a new `application_state`: the VM runs but has no workspace, with why in
  `application_detail`. Only the workspace's steps record it, and a restart prepares the workspace
  again in the same VM. `failed` keeps meaning the app didn't start; the agent can still work, and
  can fix the recipe or the app.
- **The runner no longer depends on the app.** A spawn asks for the goal `workspace`
  (`SandboxMachine.nextStep`): running, with a workspace. Any application state but `unprepared`
  is ready, so the runner starts whatever the app ends up doing; a fresh spawn restarts an
  `unprepared` sandbox, as it retries a `failed` one, and a repeated spawn reports why. SSH and
  previews still ask for `running`, which an `unprepared` sandbox is.
- **The agent starts at once (owner, 2026-12-16).** Faster starts are the point, so the spawn
  never waits for the app. Its last answer, which `sbx-dispatch` prints to the thread's setup log,
  says where the app is then (`applicationNoteOf` in `AgentDispatch`): starting, up, or a failure already known (a service resource
  refused while the workspace was prepared, since resources are made beside it). What the app does
  after that no longer reaches Amp's setup log, because the spawn job has ended. A failure shows
  where the sandbox's state does (the web app, `sbx sandbox list`, a pull request's comment) and to
  the agent in its next command's output, below.
- **The agent is told, unasked.** An agent that runs into a missing `DATABASE_URL` should say the
  app's setup failed and why, not guess. The app's job writes where it is into the VM at each
  phase and at its outcome, and so does a workspace that couldn't be prepared
  (`WriteApplicationState`, `write-application-state.sh`): `/var/lib/sbx/application/` holds the
  state, the status `sbx-app status` prints, `application.json`, and the notice. The text comes from
  `applicationBriefingOf` (`sandbox/operation/`). A VM that can't be written to is only logged: the
  app doesn't depend on it. The notice reaches the agent in the output of its next command:
  - **The shells read it, not the runners.** Every runner and every harness over SSH runs its
    commands through a shell, so sbx hooks the shells once, for all of them.
    The hook is `/etc/sbx/application-notice.sh` (POSIX, for bash and zsh):
    - bash reads `$BASH_ENV` before each non-interactive command, login or not. sbx's sshd sets it
      on its one `SetEnv` line, and `start-runner.sh` exports it for the shells the runner starts.
    - **Only an agent's commands read it in the runner's shells.** A runner runs shells of its own
      whose output no agent reads: Amp's `amp orb bootstrap` runs its server's commands through
      bash, and one of them consumed a notice 5 ms after the bootstrap's `run` request (2026-12-21),
      before the agent's own process had started. So each vendor names a variable it sets in its
      agent's commands and not in the runner's (`AgentRunner.agentCommandMarker`: Amp's
      `AMP_CURRENT_THREAD_ID`, Claude Code's `CLAUDE_CODE_CHILD_SESSION`), and the runner's
      `BASH_ENV` file reads the notice only in a shell that has it, marking it seen in
      `~/.sbx/agent-notice-seen`, so a person's shell over SSH and the agent each see a notice once.
    - **An agent sbx didn't start keeps its own file too.** A harness over SSH (T3 Code) starts its
      agent itself, and a shell that wasn't the agent's had used the notice up before the agent's
      first command (2026-12-30). So the hook itself starts with a line that knows every vendor's
      marker (`applicationNoticeHookOf`), and a shell that has one marks the notice seen in
      `~/.sbx/agent-notice-seen`. An agent that sets none of these variables shares the file of
      every other shell, and can still miss a notice; `sbx-app status` is there for it.
    - `/etc/bash.bashrc` sources the hook for interactive bash, and `/etc/zsh/zshenv` for zsh
      where the image has it (sbx's base image has no zsh).
    - A command run without a shell (a binary started directly) isn't told; `sbx-app` is still
      there.
  - **Once per notice.** A notice's first line is its id, the revision and the state (`7:failed`),
    and the hook prints the rest to stderr only when the id isn't the one it printed last
    (`~/.sbx/application-notice-seen`, or the agent's file above, written before printing so the
    shells a command starts don't print it again). A restart's new start is told again.
  - **What it says.** While the app starts: that setup runs in the background, not to run it or
    start the processes, and `sbx-app wait`. Once it is up, the briefing below. When it failed: the
    phase, the output's last lines, and to tell the person. When unprepared: the same, and that a
    restart prepares it again.
- **What sbx did, as a briefing (owner, 2026-12-17).** Beyond failures, the agent should know what
  is already done so it doesn't redo it: whether setup ran (and by when), which processes run on
  which ports, the services sbx made, and the env names the app's commands get (names only, never
  values). The notice says the short form once the app is up ("sbx: this sandbox's app is up: web
  on 8000. setup ran (done by 23:33 UTC). Don't run setup again or start these processes"), and
  `sbx-app status` prints all of it, so an agent neither starts a second dev server on a taken port
  nor runs migrations twice.
- **The agent can ask too.** `sbx-app`, installed with the state, as `WriteGitHubAccess` installs
  `sbx-github`: `sbx-app status`; `sbx-app wait [seconds]` returns once the app is up and fails with
  the status when it failed or is unprepared, for an agent that needs the app before it runs a
  test; `sbx-app json`.
- **People see the sandbox sooner.** `running` with `starting` is a state the web app, the CLI and
  previews already handle: a preview waits for its port, and `sbx ssh` gets in.
- **A pull request's comment waits for the app.** `ReportPullRequestDone` moves to the end of
  `SandboxApplication`, so the comment and the deployment still say the preview is up only once it
  is. A push that came meanwhile is followed from there (`FollowPullRequestHead`).
- **Deploying it.** Steps leave `SandboxRun`'s journal, so the deploy waits until no sandbox is in a
  transient state and no `SandboxRun` is started ("Workflows").
- **No Amp setup.** The recipe is the repository's setup, so an orb needs no `.agents/setup` or
  `.agents/resume` (owner, 2026-12-16). A repository that keeps one has it run by Amp once the
  runner starts, beside sbx's `setup` when that is still running.

Still to check:

- **That every vendor's runner passes `BASH_ENV` to its shells.** Checked over SSH (2026-12-17); a
  runner that clears its env would not tell its agent, which still has `sbx-app`. To try in an orb:
  a command after a forced failure.

Built as a stack of four pull requests: the `SandboxApplication` job and `StopSetup`, with sandboxes
`running` once their workspace is (built 2026-12-17); `unprepared`, through the contract, the web app and the CLI (built 2026-12-17);
`WriteApplicationState`, `sbx-app` and the notice hook (built 2026-12-17); and the runner started whatever the app's state (built 2026-12-17).

### The controllers container

- A controller holds a connection to its vendor and runs all the time, one per agent account, and
  a Worker can't hold a process. sbx's `controllers` image runs them (`apps/controllers/`: the
  vendors' pinned CLIs, `sbx-dispatch`, and a supervisor in Bun): under Compose one container for
  every organization and vendor, on Cloudflare one container per account ("Controllers on
  Cloudflare", below).
- Every minute the supervisor asks `GET /api/agent-runners` for current members' account ids and
  vendors. Removing an account stops its controller at the next successful sync. Replacing a key
  in sbx creates a new account id. An edit directly in the secret store takes effect on restart.
- Before each start or retry, the supervisor calls `POST /api/agent-runners/:agentAccountId/credentials`.
  The server checks membership again and reads just that account's token from the secret store.
  It also issues a dispatch key derived from the supervisor key and account id. The vendor process
  passes `SBX_DISPATCH_KEY` to `sbx-dispatch`, which can only submit jobs for that account.
  The supervisor key stays out of the child environment. Deploy the server and supervisor together.
- At most five credential requests and process launches run concurrently
  (`SBX_CONTROLLER_LAUNCH_LIMIT`). Each permit is released once the process spawns.
  Retries use randomized exponential backoff from about five seconds to five minutes.
  A rejected key waits four to five minutes before retrying.
- Each controller gets a temporary home and working directory to keep CLI settings separate.
  It reuses that directory across retries. The supervisor cleans it up on orderly removal.
  The processes share a Linux user, so the directories provide no access control.
  The supervisor reports a state when it changes and all of them again every minute, so a report
  lost while sbx was down comes in at the next sync. A line a controller prints has its key masked
  before it is logged or kept as a reason.
- `sbx-dispatch` turns a vendor's job into a request to sbx and sbx's answer into the output and
  exit code the vendor expects: sbx's message on stdout and exit 0 when the job is done; `sbx: `
  and the reason on stderr and exit 1 when sbx refused it or couldn't be reached. It learns whose
  controller ran it from `SBX_AGENT_ACCOUNT_ID` and `SBX_AGENT_VENDOR_ID`, which the supervisor
  sets on the controller. Everything vendor-specific is in its adapter: `agent/runner/<vendor>/` in
  the server (the key's name and where to make one), `controller/<vendor>/` in the container (the
  command, what its output means, the job's env), as a provider's is in its client.
- The supervisor authenticates with `Authorization: Bearer <SBX_CONTROLLERS_KEY>`. The server
  doesn't start without the key, since every dispatch key is derived from it. `bun run infra:up`
  writes one into `apps/server/.env`, and Compose passes it to the container.
- Locally and self-hosted, it is a Compose service in `deploy/compose.yaml`, which finds the
  accounts with `GET /api/agent-runners` as above. On Cloudflare each account gets a container of
  its own, so one member's vendor token never shares a process, a user or a disk with another's.

### Controllers on Cloudflare

Each agent account's controller runs in a Lite Cloudflare Container of its own, started by a
Durable Object of the app Worker (`AgentController`, `deploy/cloudflare/ingress/`, one per account,
named after its id), never by a poll:

```
add or remove an account ─▶ agent_accounts row + outbox AgentControllerSync, one transaction
hourly AgentControllerReconcile ─▶ AgentControllerSync for every active account
                                   │  queue agent-controller:<id>
                                   ▼
Operations Workflow ─ step AgentControllerSync ─▶ AgentControllers.sync (the Worker's binding)
                                   │
                                   ▼
AgentController Durable Object (one per account), on sync and its alarm every minute while active
   AgentAccount.controllerToRun (the server's code, on the Worker's database)
   ├─ none (account removed, member left) ─▶ destroy the container, delete storage and alarm
   ├─ running with the same image, vendor and dispatch key ─▶ nothing
   ├─ running with another ─▶ SIGTERM once, check every 10 s; destroy only after 6 minutes
   │     supervisor: waits for its account's running sbx-dispatch (/proc), up to 285 s,
   │     then stops amp and exits
   └─ not running ─▶ start a Lite container: SBX_AGENT_ACCOUNT_ID, SBX_AGENT_VENDOR_ID,
              SBX_DISPATCH_KEY, SBX_URL=http://sbx.internal
                                   │
                                   ▼
container ─ supervisor, one account, no discovery
   │  http://sbx.internal ─ interceptOutboundHttp ─▶ RunnerApi (WorkerEntrypoint, /api/agent-runners/* only)
   ├─ POST /api/agent-runners/:agentAccountId/credentials ─▶ vendor token     (dispatch key)
   ├─ POST /api/agent-runners/:agentAccountId/reports     ─▶ key status       (dispatch key)
   └─ amp orb provider ─ sbx-dispatch ─ POST /api/agent-runners/:agentAccountId/jobs (dispatch key)
```

- **Whether it runs is the server's.** `AgentAccount.controllerToRun` answers the vendor and
  dispatch key of an active account (its row, and its member still in the organization), or none;
  the Durable Object only brings the container in line with it. A member leaving stops the container
  at the next alarm, without an event.
- **No supervisor key in a container.** The container holds only its account's dispatch key. With
  it the supervisor asks for the vendor token (`controllerCredentials` takes the account's dispatch
  key as well as the supervisor key), reports to `POST /api/agent-runners/:agentAccountId/reports`,
  which refuses a report about another account, and passes it on to `sbx-dispatch`. The vendor token
  is read from the secret store only when the controller starts, and lives only in the supervisor's
  memory and its controller's process, never in the object's storage, an outbox payload or a step's
  result.
- **Restarted when it changed, after its jobs.** The object keeps the account id and a digest of
  the image, the vendor and the dispatch key, so a new image or a rotated `SBX_CONTROLLERS_KEY`
  starts the container again. It asks first: SIGTERM, on which the supervisor lets the jobs its
  account's `sbx-dispatch` processes run finish (up to 285 seconds, past their 270 seconds of
  patience), then stops the vendor's CLI and exits; the object starts the new container once the old
  one is gone, and destroys it only after six minutes. A killed job would wait for its vendor's retry,
  five minutes for Amp (seen on staging, 2026-12-14). The image changes only when a file
  `apps/controllers/Dockerfile.dockerignore` lets in does: Alchemy names it after a hash of those, so
  most deployments keep it. Cloudflare doesn't promise how long an instance runs; the alarm starts it
  again within a minute, and the supervisor restarts its controller with the usual backoff.
- **A private route.** The container reaches sbx at `http://sbx.internal`, which the object
  intercepts to the Worker's `RunnerApi` entrypoint: it serves only `/api/agent-runners/*`, so the
  container needs no public URL of sbx. Its other traffic (its vendor) goes out to the internet.
- **Locally** Miniflare binds the same Durable Object but runs no container: the sync reaches it, it
  reads `controllerToRun`, and the Compose `controllers` service runs every account's controller.
- Each running container is billed as a Lite instance; the image is built from
  `apps/controllers/Dockerfile` by the deployment (`alchemy.run.ts`).

### A browser and Node in every sandbox (built 2026-12-09)

Amp's first orb on sbx showed what agents expect of a machine (2026-12-08): the owner's Amp project
installs `agent-browser` with npm in each orb's setup, which failed with `npm: command not found`,
and the agent then couldn't screenshot the app it changed, having no browser. Amp's own orb image
has Node with npm, `agent-browser` and Chrome for Testing, and an agent over SSH asks the same. So
every sandbox's base image has Node, a headless Chrome and `agent-browser` to drive it. A project's
own setup turned out not to be enough (2026-12-15): an orb with Repository Setup off found Chrome
but no `agent-browser`, so the image carries it too.

```
 BASE_IMAGE (connection/provider/image.ts), as root
   Node.js 24.23.0     nodejs.org's tarball, SHA-256 pinned ─▶ /usr/local/bin/node, npm, npx
                       /usr/local/etc/npmrc: prefix=${HOME}/.local
   Chrome for Testing  only where no google-chrome is on the PATH (Boat's image has one)
     159.0.8154.59     its zip, SHA-256 pinned ─▶ /opt/google/chrome, /usr/local/bin/google-chrome
                       its deb.deps ─▶ apt-get satisfy
   fonts-noto-color-emoji, everywhere
   agent-browser       npm's tarballs (the CLI's, and its linux-<arch>-gnu binary's),
     0.45.0            SHA-512 pinned ─▶ /usr/local/lib/agent-browser, /usr/local/bin/agent-browser
```

- **Chrome for Testing**, Google's build for automation: every version stays downloadable, for
  linux64 and linux-arm64, and it is what Amp's orb image carries. Google lists no checksums, so the
  step pins each zip's SHA-256. Not Ubuntu's chromium, a snap, which doesn't run in these VMs; not
  Google Chrome's package, since Google serves only its newest version; not Playwright's installer,
  which needs Node and a Playwright version first, puts its Chromium in one user's cache and checks
  nothing a step pins.
- **Where tools look.** In `/opt/google/chrome`, where Google's package puts Chrome and where
  Playwright's and Puppeteer's `chrome` channel look (so their MCP servers find it), and as
  `google-chrome` on every PATH, the first name `agent-browser` tries. Headless, it needs no display.
- **Its libraries** are what its own `deb.deps` lists, the dependencies of Google's package,
  resolved with `apt-get satisfy` as installing that package would: Ubuntu 24.04 renamed several
  (`libasound2t64`), and an `apt-get install` of the names refuses them.
- **A provider's own Chrome stays.** Boat's desktop image has Google Chrome (151 on 2026-12-09) as a
  package in `/opt/google/chrome`, which its streamed browser runs; replacing its files broke the
  package's `google-chrome-stable`, so the step keeps a Chrome that is there, as the SSH step keeps a
  provider's sshd. Boat's sandboxes run Boat's Chrome, which Boat updates.
- **No `--no-sandbox` as the sandbox user.** E2B's and Boat's kernels let a user make namespaces,
  so Chrome sandboxes itself as `user`. As root, Modal's login user, Chrome needs `--no-sandbox`,
  which `agent-browser` and Playwright add for root on their own.
- **agent-browser** from npm's tarballs, not `npm install -g`, which resolves the platform's binary
  from the registry with no pin of ours. The binary goes into the package's own `bin/`, where it
  finds the `skills/` and `skill-data/` that `agent-browser skills` reads, and is linked into
  `/usr/local/bin`, so every shell finds it, login or not, as the sandbox user or root. It drives the
  image's Chrome (`google-chrome`) and downloads none; `agent-browser install` isn't needed.
- **Node.js 24**, the LTS this repository runs on, from nodejs.org's tarball into `/usr/local`, so
  `node` and `npm` are on every PATH, the sandbox user's and root's, in login shells and in
  `ssh host command`. Not through mise, whose Node would be one user's and on login shells' PATH only.
  A recipe's `mise use node@…` (or an `.nvmrc`) still wins in a login shell, where mise's shims come
  first, as Boat's own Node (nvm) does on Boat.
- **`npm install -g` without sudo.** npm's global configuration sets `prefix=${HOME}/.local`, so each
  user's global packages go into their own `~/.local`, whose `bin` login shells have on the PATH;
  root's go to `/root/.local`, and on Modal, where root's `HOME` is `/home/user`, to the user's. A
  `~/.npmrc` would set it for one user only, and root running npm in `/home/user` reads that file as
  a project's, whose prefix npm refuses. A shell that isn't a login shell finds `node` and `npm`, but
  not the commands `npm install -g` added.
- **What it adds.** To an image built from `ubuntu:24.04` (E2B, Daytona, Modal), about 1 GB on disk:
  Chrome 414 MB, its 118 libraries about 370 MB, Node about 210 MB (67 MB of it the headers
  `node-gyp` would otherwise download), the emoji font 11 MB; about 380 MB more compressed. To Boat's,
  whose image has Chrome and its libraries, Node and the font, about 220 MB. `agent-browser` adds
  23 MB to either.
- **Templates rebuild.** A template's fingerprint covers the base image's steps, so every template
  is out of date until it builds again; a connection's base image has no fingerprint and is built
  again from its form.

### Where the code goes

```
packages/contract/src/agent/
  fields.ts                                       the vendors, the controllers' states, the jobs
  AgentApi.ts                                     a person's agent accounts (/api/agent-accounts)
  AgentRunnerApi.ts                               the controllers' API (/api/agent-runners)
packages/contract/src/sandbox/letsIn.ts           letsIn: who gets into a sandbox (built)
apps/server/src/agent/
  schema.ts                                       agent_accounts, agent_sessions
  AgentAccount.ts, AgentHandlers.ts               members' agent accounts, the accounts to run,
                                                  the controllers' reports
  AgentDispatch.ts, AgentRunnerHandlers.ts        a runner's jobs: spawn, pause, delete
  ControllersAuthenticationLayer.ts               SBX_CONTROLLERS_KEY
  runner/agentRunnerOf.ts, runner/amp/AmpRunner.ts   the registry; everything Amp-specific: its
                                                  orb types, its CLI's install, how its runner starts
  scripts/start-runner.sh, scripts/stop-runner.sh  the runner's process group in the VM
apps/server/src/sandbox/operation/scripts/probe-activity.sh    whether something works in the VM
apps/server/src/connection/provider/image.ts    the base image: Amp's CLI, Node and Chrome among its steps
apps/controllers/
  src/supervise.ts, src/main.ts                   the supervisor
  src/dispatch.ts                                 sbx-dispatch
  src/controller/controllerOf.ts, amp/AmpController.ts   the registry; everything Amp-specific
  Dockerfile                                      the vendors' pinned CLIs and both programs
apps/web/src/agents/                              Settings → Coding agents
apps/cli/src/agent/commands.ts                    sbx agents
deploy/compose.yaml                               the controllers service
```

### In what order

1. This design.
2. **Staying up while an agent works** (built 2026-12-08): `probe-activity.sh` and `busy-until`,
   its threshold measured against Claude Code, Codex and a build.
3. **Creator-only sandboxes** (built 2026-12-09): the relay lets in only a sandbox's creator
   (every member into a pull request's), and the CLI, `sbx ssh-config` and the web app's Connect
   follow it.
4. **Agent accounts and the controllers container:** the supervisor, `sbx-dispatch`, Compose.
5. **Amp's orbs** (built 2026-12-08): personal providers, the dispatch, a sandbox per orb, the
   runner started through the provider's command API (over SSH until 2026-12-14).
6. **A browser and Node in every sandbox** (built 2026-12-09): Chrome for Testing and Node.js in
   the base image, which Amp's orbs showed agents expect.

Built through the same adapter (owner, 2026-12-08): Devin's outposts, Cursor's workers and Claude
Code's self-hosted environments. Later: Warp's Command backend. Also later:
signing in once; the controllers on Cloudflare; Amp's Desktop tab (its Wayland desktop and apps,
about 0.7 GB; the headless browser it would show is in the base image already) and project
snapshots (`ORB_SNAPSHOT_ID`; a spawn starts from the template meanwhile); Amp's workspace
providers, with each thread's author from Amp's API, so its sandbox is theirs.

### Not checked yet

- The base image's Node and Chrome on Daytona and Modal: built and checked on E2B and Boat
  (2026-12-09), and for arm64 in a local `ubuntu:24.04` container only. On Modal, whether Chrome
  runs as root under its sandboxing, with `--no-sandbox`.
- Whether Amp's agents pick up `agent-browser` from the base image without a project's setup naming it.
- `agent-browser` on arm64: built and run on x64 in a local `ubuntu:24.04` container only (2026-12-15).
- Whether `amp orb bootstrap` works as root, Modal's login user: Amp asks for `user` with `sudo`.
  The live run had no Modal connection.
- What Amp shows the person when `sbx-dispatch` exits 1 (its reason on stderr). Amp's docs give no
  exit codes; exit 0 completes a job (`Completed job` in the provider's log).
- What a second provider on the same token does without `--allow-multiple`.
- When Amp sends `delete`. In the live run it never did: archiving a thread pauses its orb, and Amp
  offers no way to delete a thread. Until it does, an orb's sandbox stays paused until someone
  deletes it in sbx, which takes its `agent_sessions` row along; the orb's next spawn then gets a
  new sandbox. sbx deleting an orb's sandbox after it stayed paused for a while is a candidate.
- Checked live with Amp on E2B and Boat (2026-12-08): Amp passes the controller's environment on to
  the dispatch program. `amp orb provider` prints `Orb provider started` once Amp took the token,
  then `Claimed job` and `Completed job` for each job, and never "connected". `amp orb bootstrap`
  prints nothing while it runs. A spawn's `ORB_TOKEN` is about 600 characters. Amp pauses an orb
  whose thread went quiet (`pause_sandbox:…:lease:…`) and spawns it again on the thread's next
  message, which resumed its sandbox in about 10 seconds and the whole spawn in under 30, with the
  runner's 15-second watch. Archiving a thread pauses its orb (a `pause` job) rather than deleting
  it. Amp keeps its own files in `.amp/in/` in the checkout, which it adds to `.git/info/exclude`,
  logs a thread to `~/.cache/amp/logs/`, and sets up git its own way: commit signing with its own
  key (`/etc/gitconfig.d/amp-signing`), a `prepare-commit-msg` hook and `user.name` `Amp`.
  `sbx-github` stays git's credential helper, so pushes still go through sbx.
- Checked with Amp's CLI 0.0.1796745649-g55d1ec (2026-12-08): a refused token prints
  `Error: Amp rejected the orb provider token` and exits 1 within a second; provider tokens start
  `aop_` (`aop_live_…`); the CLI logs to `~/.cache/amp/logs/cli.log` and reads `.amp/settings.json`
  from its working directory. `amp orb provider create` and `ensure` make a personal provider and
  save its token for the signed-in person, which signing in once could use; `amp orb provider
  setup-url` lets a spawn show the person a setup page, which could ask which repository an orb is
  for.
- The probe against Claude's desktop app's engine, VS Code's agent host and a real model's stream:
  measured only with CLIs and a stand-in model. Nor what an editor's server left behind after its
  laptop went (VS Code's, Zed's) uses: above 0.5%, it keeps its sandbox up until it exits.
- Services a recipe's `setup` starts outside process-compose (a database through `service`, a
  container) count as an agent does; whether any idles above 0.5%.
- Whether Anthropic counts sbx's CLI carrying a person's own `setup-token` into their own sandbox as
  intermediating it (signing in once); ask Anthropic before building it.
- How long Cloudflare lets a container's outbound connection stay open.
- What the controllers cost on Cloudflare, to settle on deployment: how much memory one `amp orb
  provider` uses (it sets how many accounts fit in a container; memory is about $0.009 per GiB-hour
  while it runs), and whether Containers bill CPU by use or by what is provisioned.

## Billing (built 2026-12-08)

An organization pays for a plan. A personal organization is one person, on Free or Pro; a team
organization is on Free or Team, and pays one seat per member. Free has no coding agents, so it costs
sbx almost nothing: agent controllers (a Lite container each, about $2 a month) are sbx's only real
cost per person, and a $5 seat covers one.

| Plan | For              | Price (Polar sells it)                               | Running sandboxes | Repositories | Members   | Agents, PR sandboxes, private previews |
| ---- | ---------------- | ---------------------------------------------------- | ----------------- | ------------ | --------- | -------------------------------------- |
| Free | personal or team | none                                                 | 1                 | 1            | 1         | no                                     |
| Pro  | personal only    | $7.99 a month, $79.90 a year                         | 10                | 3            | 1         | yes                                    |
| Team | team only        | $12.99 a month with 3 seats, $5 each seat after that | 100               | unlimited    | its seats | yes                                    |

Running counts every sandbox that runs or is on its way to running (`creating`, `resuming`,
`restarting`, `updating`); paused, failed and deleting ones don't. A recipe is written by the
person's own coding agent (`sbx recipe prompt`), on every plan and without a limit. The limits are
`PLAN_LIMITS` in the contract (`billing/fields.ts`); the prices are whatever Polar sells. Each team is
its own subscription; joining a team costs the person nothing. An Enterprise plan (several teams on
one bill, SSO) comes later.

A person's own organization starts on a 7-day Pro trial without a card, as a Polar subscription:
the Pro product's trial is set in Polar with "Require credit card up front" off. Creating the
personal organization queues a `BillingTrial` job (the hourly reconcile queues one for every
personal organization younger than 7 days without a subscription, in case it wasn't). The job
makes the Polar customer and calls Create Subscription on Pro, which Polar allows for a paid product
without a card from API version 2027-01, the version sbx sends on every call; Polar refuses a customer who
had a trial before. Polar's customer state lists the new subscription a second or two late, so the
job looks for up to 5 seconds before it fails and runs again. The subscription is `trialing` and
recorded like any other; until it is recorded, the plan says that the trial is starting
(`trialStarting` on the account and the billing overview, from the unfinished job), and the web app
reads again every second. Over the app, the welcome dialog says "Setting up your account" until then,
for ten seconds at most, and can't be closed; after that they get in on Free, and the trial shows once it is recorded. When it ends without
a card Polar moves it to `trial_ended`, which isn't active, so the next sync reads Free; adding a
card in Polar's portal (Manage billing) charges it and makes it active again. A checkout never
grants a trial (`allow_trial: false`). A team has no trial, since it is bought.

```
 personal organization created (Auth.ensurePersonalOrganization) ── BillingPlan.queueTrial
   └─ outbox: BillingTrial in billing:<organization id>   (hourly reconcile: the same, if missed)
 BillingTrial job ── BillingPlan.startTrial
   Polar.customersCreate (external id = organization id), unless the customer exists
   Polar.subscriptionsCreate(Pro)   409: had a trial, nothing starts
   syncSubscription (again each second, up to 5 times, until Polar lists the trial)
     ── subscriptions row: Pro, trialing, current_period_end = trial end
```

### Teams are bought, not created (built 2026-12-16)

Nobody creates a team for free: Better Auth's `allowUserToCreateOrganization` is off, and the only
way to a team is Team's checkout. The team doesn't exist until its subscription is paid:

```
 POST /api/billing/team-checkout { name, period }
   Billing.startTeamCheckout
     a new organization id (no row yet) as the external id of a Polar customer made for the team
     checkout for Team with its included seats, metadata { sbx_team_name, sbx_team_owner_user_id }
       ──▶ Polar checkout ──▶ paid ──▶ subscription.* event (metadata copied to the subscription)
 BillingSync ─▶ BillingPlan.syncSubscription
   the organization has no row and the subscription names a team
     ─▶ its secret folder (one that exists already is kept), then the organization and its owner
        in one transaction (AuthStore.createPaidTeam; a second delivery changes nothing)
   ─▶ the subscriptions row, with its seats

 /teams/new ── the name beside the order, then Polar's page in the same tab
   back   ─▶ /teams/new, by Polar's link or the browser's Back, with the name still there
             (kept in the tab's session storage until the team opens or the person cancels)
   paid   ─▶ /teams/<organization id>, in the same layout: Waiting for your payment
   reads the person's organizations every two seconds until the team is among them, then opens it
```

The team's customer is made before its checkout, as a Polar team customer with no address of its own
and the buyer as its owner. Polar keeps one customer per email address, and a checkout for an
external id it doesn't know lands on the customer that has the payer's address: the buyer's
personal organization. On a trial or paid Pro that checkout is refused ("You already have an active
subscription"), and on Free it would put Team on the personal organization, paid and with no team.
A checkout nobody finishes leaves its customer at Polar, without a subscription.

A `BillingSync` job names no organization (`organizationId: null`), so one that keeps failing is
dropped rather than parked: a dead letter points at an organization, and a team that couldn't be
created has none. The hourly reconcile sends every Polar customer's sync again. An owner who deleted
their account before the team was created leaves a paid subscription and no team, which is logged
as an error for a person to refund.

**Seats.** Team's Polar product has a fixed price and a graduated seat price: seats 1 to 3 at no
charge, then $5 each (`PlanOffer.seats`: included, amount). Every member takes one seat; a team is
bought with at least its included seats and one per member. `POST /api/billing/seats` changes the
count at Polar, charged now and prorated, never below the members (`SeatsNotChangeable`); Polar's
event records it, like every change. Polar's customer portal can lower it below that, which only
stops new members until seats are added again.

**Gates.** `PlanFeatureNotIncluded` (402) refuses an agent account, a pull request sandbox setting
other than off, and organization-only previews on a plan without them; on such a
plan a new pull request gets no sandbox, and one that has a sandbox keeps it until it closes. An
agent account's controller stops (`activeAccount`), and
`PlanCleanup` deletes the account and its key ("When a plan ends" below). The web app
says so before anyone fetches a key: Get started leaves its coding agents step out on such a plan,
and the settings show the plan that has agents and the upgrade instead of Connect. Inviting someone, or
accepting an invitation, past the plan's `members`, or Team's seats, fails with
`member_limit_reached` (402) from Better Auth's hooks (`BillingPlan.memberRefusal`, run on the
request's own connections), so a team on Free can't grow; a team that stops paying keeps its members
and its work. A pending invitation takes no seat. One whose email the mail service refuses is taken
back and the inviter told (`invitation_email_failed`). Better Auth's own `membershipLimit` (100 by default) is lifted, so the plan decides. Pro is bought only for a personal organization and Team
only for a team (`PlanNotForOrganization`).

**Polar is the payment provider and the merchant of record.** Its products are the catalog,
managed in Polar's dashboard: one per plan and period, recurring, with `metadata.sbx_plan` naming
the plan (`pro`, `team`); a product without it isn't sbx's, and a subscription on one fails its
sync. The plans before Team (Starter and Pro, named by `metadata.plan`) are no longer read: the
migration that added Team deleted their subscriptions, and the next sync records each again. Free is no product: an organization without a paid subscription is on
Free. Each sbx organization is one Polar customer, whose external id is the organization's id, so
sbx keeps no customer id of its own. Polar allows one subscription per customer; changing plan or
period, the card, invoices and canceling happen in Polar's customer portal. Billing is never off:
sbx doesn't start without `SBX_POLAR_ACCESS_TOKEN` and `SBX_POLAR_WEBHOOK_SECRET`, since every
organization is on a plan.

```
 Settings → Billing (web app)        sbx server                                  Polar
   GET /api/billing ──────────────▶ Billing.overview
                                     plan, limits: the subscriptions row, else Free
                                     usage: SandboxStore.countRunning, Repository.countRepositories
                                     offers: Polar's products, cached ten minutes ◀── products list
   Upgrade
   POST /api/billing/checkout ────▶ Billing.startCheckout (refused: AlreadySubscribed)
                                     ── checkout for the product, external customer id =
                                        the organization ───────────────────────────▶ checkout,
                                                                                     on its own page
   ◀── /?settings=billing&checkout=succeeded ◀──────────────────────────────── paid ┘
       reads GET /api/billing every two seconds until the subscription shows
   Manage billing
   POST /api/billing/portal ──────▶ Billing.openPortal (refused: NoBillingAccount)
                                     ── customer session ───────────────────────▶ customer portal

 Polar ── POST /api/billing/events ──▶ api/BillingEvents.receiveEvent   no session
            Standard Webhooks: base64 HMAC-SHA256 of `<webhook-id>.<timestamp>.<raw body>` with the
            endpoint's secret, compared in constant time; a timestamp more than five minutes off,
            unsigned or forged ─▶ 401
            subscription.* and customer.state_changed: the customer's external id
              ─▶ a BillingSync job, keyed by webhook-id, in billing:<organization id>;
                 204 (an external id that isn't an organization: nothing stored)

 BillingSync (one step), one job at a time per organization
   BillingPlan.syncSubscription
             the customer's state from Polar (by external id)
               an active or trialing subscription ─▶ its product's plan and period ─▶ upsert the row
               none, or no customer               ─▶ delete the row: Free
             a product with no plan in its metadata ─▶ defect: the row stays as it was
   a failure is retried (five attempts), then parked as a dead letter; the reconcile reads it again

 every five minutes, a twelfth of the organizations, so each once an hour (Maintenance's
 BillingReconcile)
   worker/BillingJobs.reconcile ─▶ BillingSync, keyed by the run, for every organization with a row,
                                   every Polar customer with an active subscription, and every
                                   organization with something a cleanup would close
```

**The checkout is Polar's own page,** in the same tab and in the app's theme (`openCheckout`,
`apps/web/src/billing/checkout.ts`), for Pro and for a new team, so sbx keeps no payment form. Paid,
it goes to the checkout's success URL; Polar's back link goes to its return URL, the page it was
started on. The browser's Back can show that page as it was left, so the button that started the
checkout stops being busy then (`shared/leave-for.ts`). A start without an answer after 20 seconds
says so and can be tried again: each try makes its own unpaid checkout, which charges nobody and
makes no team until someone pays it on its page.

**The subscription is written only from Polar's state,** never from the checkout's redirect, which
anyone can open. Whatever event arrives, the job reads the customer's state anew, so events
that arrive out of order or twice record the same thing.

**The hourly reconcile is what repairs a missed event.** Polar tries a delivery ten times, at most 20
minutes apart, and then drops it; after ten failed events in a row it disables the endpoint and skips
what is pending until a person turns it on again. Without the reconcile, an outage of a few hours or
a wrong secret would leave an organization on a plan it no longer pays for, or on Free after it paid.
It is spread over the hour because Polar limits requests per minute (500, and 100 in its sandbox):
reading every organization at once went past that, and Polar's circuit then held up payments too.

**Limits are checked where something starts, inside the transaction that starts it:**

```
 SandboxStore.insertSandbox            a new sandbox (create, a pull request's)
 SandboxStore.applyAction              resume, or restart of one not running (pause, delete: never)
   BillingPlan.allowRunningSandbox
     AuthStore.lockOrganization        select … for no key update on the organization's row
     count the organization's running sandboxes, this one aside
     ─▶ RunningSandboxLimitReached (402)

 Repository.add
   BillingPlan.allowRepository
     AuthStore.lockOrganization
     count the organization's repositories
     ─▶ RepositoryLimitReached (402)
```

The row stays locked until the transaction commits, so two starts at once can't both take the last
place; `no key update` still lets other transactions insert rows that point at the organization.
Whoever is refused is told why: the API answers 402 with the plan and limit; a preview that would
wake a paused sandbox shows a page saying so; `sbx ssh` gets the message; a pull request whose
sandbox can't start gets it in its comment; a restart sbx starts for a pull request's new head is
logged and skipped.

**When a plan ends** (a trial without a card, a cancellation's last day, a card Polar gave up
charging), the `BillingSync` job that reads Free sends a `PlanCleanup` job, which takes away what
Free doesn't have. It has a queue of its own, so a cleanup that waits never holds up the sync of a
new subscription:

```
 BillingSync ─▶ BillingJobs.syncOrganization
   BillingPlan.syncSubscription        the row, or Free
   Free ─▶ PlanCleanup, in plan-cleanup:<organization id>
             BillingJobs.cleanUpPlan
               on a paid plan again, or Polar.retriesPayment ─▶ nothing
               AgentAccount.removeAccountsOf    every agent account and its key
               SandboxJobs.pausePastPlan        pause every agent session's and pull request's
                                                sandbox, then the least recently used ones past the
                                                running limit; one still starting fails the job, and
                                                its retry pauses it
```

A declined card makes the subscription `past_due`, which Polar's customer state doesn't list: the
plan reads Free at once, so nothing new starts and agents take no sessions, but nothing is closed
while Polar retries the card (up to 21 days). The hourly reconcile syncs every organization that
still has an agent account or more running than Free allows, so a cleanup that gave up, or waited
for those retries, runs again.

Repositories, sandboxes, private previews and a team's members stay, and only the next start, add or
invitation is refused. A pull request sandbox stays until its pull request closes, and an agent
session's sandbox is deleted once it has been paused for three days, as on any plan.

**Locally,** an organization in Polar's sandbox (test cards, no money) has copies of the products:
its access token (`polar auth token`) with `SBX_POLAR_ENVIRONMENT=sandbox`, and
`polar webhook listen 8080/api/billing/events` forwards its events with the secret
`polar webhook listen --print-secret` prints. A deployment registers a webhook endpoint in Polar's
dashboard for `<SBX_API_URL>/api/billing/events`, subscribed to `subscription.*` and
`customer.state_changed`, and puts its secret in `SBX_POLAR_WEBHOOK_SECRET`. Polar signs with a
`whsec_` secret's base64-decoded bytes when the secret was issued after September 8, 2026, and with
its text before that (and the CLI's), so `BillingEvents` accepts either, as Polar's SDKs do.

```
packages/contract/src/billing/
  BillingApi.ts                 getBilling, startCheckout, startTeamCheckout, changeSeats,
                                openBillingPortal, receiveBillingEvent
  fields.ts                     Plan, PaidPlan, BillingPeriod, PLAN_LIMITS, PLAN_NAMES
  errors.ts                     RunningSandboxLimitReached, RepositoryLimitReached, AlreadySubscribed, …
apps/server/src/billing/        Polar's home: only it imports `@distilled.cloud/polar` or names Polar
  schema.ts                     subscriptions
  Polar.ts                      Polar's API: products, customer state, checkout, customer session
  BillingPlan.ts                planOf, allowRunningSandbox, allowRepository, allowFeature,
                                memberRefusal, syncSubscription (creates a paid-for team)
  messages.ts                   BillingSync and PlanCleanup, their jobs and queues
  api/Billing.ts                overview, startCheckout, startTeamCheckout, changeSeats, openPortal
  api/BillingEvents.ts          the webhook: the signature, then BillingSync stored for the organization
  worker/BillingJobs.ts         the hourly reconcile
apps/web/src/billing/           Settings → Billing: the plan, usage, the plans to pay for
```

## Organization roles (built 2026-12-16)

A team has three roles: **owner** (the money and the team itself), **admin** (the organization's
keys and its people) and **member** (repositories and their own sandboxes). There is no viewer role
yet: no customer has asked for read-only access. A personal organization
has one person, its owner, and shows no roles.

Until roles, every invitation made the person an `owner` and sbx checked only membership.
The new Team plan charges per seat and every team is its own subscription, so who may spend the
team's money, change its provider keys and remove people now needs an answer. Below: how Vercel,
Render and Linear split roles, the rules for each role in sbx, how seats relate to them, and how
the rules get built.

### How others do it

| Product | Roles                                                                                  | Billing                                      | People                                    | Free seats                                                                                   |
| ------- | -------------------------------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------- |
| Vercel  | Owner, Member, Developer, Billing, Viewer (Pro), Contributor and Security (Enterprise) | Owner, and one Billing member                | Owner only; Members can't invite          | Viewer: read-only projects, comments on previews, no logs, settings or billing. Billing, too |
| Render  | Admin, Developer; Contributor, Viewer, Billing on Scale and up                         | Admin; Developers see it but can't change it | Admin only                                | none: every member is billed                                                                 |
| Linear  | Admin, Member, Guest; Workspace owner on Enterprise                                    | Admin, or Workspace owner on Enterprise      | Admin; Enterprise lets owners restrict it | none: every user in any role is billed, guests included                                      |

- **Everyone splits the money from the work.** Vercel's Owner, Render's Admin and Linear's Workspace
  owner alone pay, delete the team and manage people; members create projects, deploy and set
  environment variables.
- **A second admin tier appears once teams grow.** Linear's Enterprise admin handles people and
  integrations but not billing or deleting the workspace, which is sbx's admin below.
- **A read-only role exists to keep secrets and shells from someone.** Render's Contributor and
  Viewer can't read environment variables or SSH in. Vercel's Viewer is free because Vercel bills
  every other member, as sbx's Team plan does (every member is a seat), so a free viewer is how a
  team would add someone who only looks.
- Better Auth's organization plugin already has `owner`, `admin` and `member`, with Vercel's split
  for people: owners and admins invite, remove and change roles; only an owner invites, promotes,
  demotes or removes an owner; the last owner can't leave or step down; members manage no one.

### What each role may do

✅ allowed, ❌ refused, "own" only on what the person created.

| Action                                                                     | Owner | Admin | Member                  |
| -------------------------------------------------------------------------- | ----- | ----- | ----------------------- |
| See the plan, its limits and usage                                         | ✅    | ✅    | ✅                      |
| Check out, change plan or period, buy seats, open the billing portal       | ✅    | ❌    | ❌                      |
| Delete the team                                                            | ✅    | ❌    | ❌                      |
| Rename the team                                                            | ✅    | ✅    | ❌                      |
| Invite, cancel invitations, remove members and admins, change their roles  | ✅    | ✅    | ❌                      |
| Invite, promote, demote or remove an owner                                 | ✅    | ❌    | ❌                      |
| Leave the team (not the last owner)                                        | ✅    | ✅    | ✅                      |
| See connections, service accounts and webhooks, and whether they work      | ✅    | ✅    | ✅                      |
| Add, re-key, check and remove connections and service accounts             | ✅    | ✅    | ❌                      |
| Rebuild a base image; add, replace or remove a webhook                     | ✅    | ✅    | ❌                      |
| Retry or dismiss a dead letter (members see them)                          | ✅    | ✅    | ❌                      |
| Add a repository; change its recipe, template, branch and variables        | ✅    | ✅    | ✅                      |
| Change a repository's connection, preview access or pull request sandboxes | ✅    | ✅    | ❌                      |
| Remove a repository                                                        | ✅    | ✅    | ❌                      |
| Create a sandbox                                                           | ✅    | ✅    | ✅                      |
| Pause, resume, restart, delete a sandbox, reset its resources              | ✅    | ✅    | own, and pull requests' |
| Get into a sandbox (SSH, `forward`, `logs`, `open`)                        | own   | own   | own                     |
| Open a preview the repository's preview access allows                      | ✅    | ✅    | ✅                      |
| Connect their own coding agent, API keys, GitHub link                      | ✅    | ✅    | ✅                      |

The lines follow three rules, so a new feature finds its place without a new decision:

- **The owner holds what costs money or ends the team.** Polar's portal shows the card and
  invoices, and a seat or a plan is a charge, so only owners reach them. A team can have several
  owners.
- **Admins hold what other people's work depends on or what opens the team to outsiders.** A
  connection's key is the team's cloud bill at the provider, a service account's key reaches its
  databases, a dead letter's retry or dismissal decides whether a leaked VM keeps running, and
  public previews or pull request sandboxes expose or run the team's code. Removing a repository
  deletes its variables and templates for everyone.
- **Members do the daily work and change only what is theirs.** They add repositories and edit
  recipes and variables, as Vercel's Developer and Render's Developer edit environment variables.
  They act only on their own sandboxes and on pull requests' (which have no creator), so nobody
  pauses or deletes a colleague's sandbox while an agent works in it. An admin can still clean up
  a sandbox whose creator left, which closes "Open" under "Creator-only sandboxes".

Getting into a sandbox stays creator-only for every role, owners included: what one person signs in
to in a VM is readable by whoever else gets in, and a subscription's terms don't allow sharing
that ("Creator-only sandboxes").

**A member can still read every repository variable.** A secret variable's value is never sent back
through the API, but it reaches every sandbox's env, and a member gets into their own sandbox. That
is the case for a viewer role (below), not a reason to keep variables from members, who need them to
work.

### Seats and roles

Every member of a team is a seat, whatever their role ("Billing", the pricing work owns the count):
Team includes three, then charges per seat. Inviting or accepting past the seats the team pays for
is refused in Better Auth's invitation and member hooks (`keepWithinPlan`), so the person is told
an owner adds seats; buying one (`changeSeats`) is a billing action, the owners'. Roles add no
price of their own.

### A viewer role, if a customer asks for one

What it would be: everything a member sees and every preview their access allows, and nothing
else. No sandbox of their own, so no shell and no repository variable reaches them; no repository
variable values in the API; no writes. It costs nothing, as Vercel's Viewer. Once every endpoint
asks a role, a viewer is one more column in the table above. The owner decided to leave it out for now
(2026-12-16); a viewer would take no seat.

### How it is built

```
 every request
   Authentication ── x-sbx-organization, else the session's active organization
                     ─▶ the member's row ─▶ roleOf ─▶ CurrentUser { …, role }
     a named organization the person isn't in ─▶ OrganizationNotFound (404)
     a session whose organization the person left, or that was deleted ─▶ their last or personal one
     the endpoint's RequiredAction annotation, if any ─▶ allows(role, action)? no ─▶ RoleNotAllowed (403)

 contract: organization/roles.ts
   OrganizationRole = Schema.Literals(["member", "admin", "owner"])
   OrganizationAction           what only some roles may do, each with its lowest role
   allows(role, action)         one table of actions, as `letsIn` is for getting in
   actsOn(sandbox, userId, role): its creator, anyone on a pull request's, or an admin
   RequiredAction               the endpoint annotation that names an endpoint's action

 server: SandboxStore.findActedOn asks actsOn before a sandbox action, its idle timeout or a
   resource's delete or reset ─▶ RoleNotAllowed (403)
 web app: useAllows and actsOn with account.me's role, to hide or disable what the person can't
   do and to say who can ("Only admins and owners can manage connections.")
 Better Auth keeps its own rules for members and invitations; sbx's list doesn't repeat them
```

- **The role travels with the session.** `Authentication` reads the member's row of the session's
  organization and puts its role on `CurrentUser`, so no handler looks it up again; `account.me`
  answers with it. Better Auth stores several roles comma-separated; the highest counts
  (`roleOf`).
- **One rule set, in the contract.** `allows` is a typed record from action to the lowest role, so
  the server, the web app and the CLI can't disagree. An endpoint whose action not every member
  may take carries `.annotate(RequiredAction, action)` in its contract, and `Authentication`
  refuses it before the handler runs; an endpoint without one is open to every member. The
  refusal is `RoleNotAllowed` with the action and a message that says whom to ask
  (`roleRefusalOf`: "Your role doesn't allow this. Ask an admin or owner of this team."), which the
  CLI shows as it is. Enforcement is the server's; the web app hides an action the person can't
  take and says who can where it was ("Only admins and owners can manage connections.", `whoMay`),
  and disables a setting they can see but not change ("Only admins and owners can change this.").
- **Billing is the owners'.** `startCheckout`, `changeSeats` and `openBillingPortal` take
  `RequiredAction` `manageBilling` (owners only); `startTeamCheckout` stays open to every member,
  since it buys a new team rather than acting on the current one.
- **Inviting asks for a role,** member by default; admins offer member and admin, owners owner too.
  A person's row on the People card changes their role, and only those who manage people see the
  card's actions and its pending invitations (Better Auth shows invitations only to them).
- **Existing teams.** Every member was an owner. A migration keeps each team's earliest owner
  and makes every other owner an admin, so nobody loses anything they did except billing,
  deleting the team and managing owners; the owner promotes others back. Pending owner
  invitations become admin too.
- **What changes for a member:** the connection, service, webhook and dead letter actions, the
  three repository settings, removing a repository and acting on a colleague's sandbox. Everything
  else behaves as before.

### Decided (owner, 2026-12-16)

- Three roles now, a viewer only when a customer asks.
- Billing belongs to owners alone, and a team can have several; no separate billing role, and
  admins don't buy seats.
- Members edit recipes and repository variables; admins hold connections, service accounts,
  webhooks, dead letters, preview access, pull request sandboxes and removing a repository.
- Members act only on their own and pull requests' sandboxes; admins on everyone's.
- Existing teams: the earliest member stays owner; every other owner and pending invitation
  becomes admin.

## An organization in every URL (built 2026-12-28)

Every signed-in page is under its organization's slug, one shape for a personal organization and a
team, as Vercel has it: `/<slug>/sandboxes`, `/<slug>/sandboxes/<id>`,
`/<slug>/repositories/…`, `/<slug>/settings/<section>`, `/<slug>/get-started`. Pages that belong to
no organization stay where they were (`/sign-in`, `/device`, `/invitations/…`, `/agent-links/…`).
The URL says which organization a page shows, so two tabs show two teams, and a link names its team.

```
 a URL ─▶ the router (apps/web/src/routes)
   /                     ─▶ /<the slug of the organization the person used last>
   /<slug>/…             ─▶ _signed-in/$slug beforeLoad: openOrganization(slug)
       slug is a page's name (/sandboxes/…, /settings/…: a link from before; all reserved)
                         ─▶ /<this tab's or the session's slug>/sandboxes/…, search and hash kept
         a deeper one (/settings/profile) gets here through $slug/$, the route that matches what
         no page does; without a match the router answers not found before any beforeLoad
       account.me's organizations, read again once when none has the slug
         none            ─▶ notFound ─▶ the root's NotFoundPage (a team you aren't in looks the same)
         this tab's already ─▶ the page
         another         ─▶ viewOrganization(id): this tab's API calls name it from now on
                            queryClient.clear(): what was cached was the other organization's
                            organization.setActive(id) when the session has another,
                            so the CLI and links from before open it too
                         ─▶ the page, in AppShell

 this tab's API call ── x-sbx-organization: <organization id> ─▶ Authentication (above)
   another tab's setActive changes the session, never what this tab's calls name
```

- **The tab, not the session, decides.** Better Auth keeps one active organization per session, and
  every tab shares the session. The web app sends the organization its URL names in a header of its
  own, by id, so a slug changed elsewhere never sends a call to another team; the session's active
  organization only says where the CLI, `/` and the links from before go.
- **Slugs are generated and unique** (`organizations.slug`): a personal organization's from the
  person's name, else what comes before the @ of their email; a team's from its name (`slugBaseOf`:
  lowercase, accents dropped, `a-z0-9-`, at most 40 characters). A taken or reserved one gets a
  suffix of three random characters (`batuhan-4f2`). The migration `workspace_slugs` gave existing
  organizations theirs by the same rule. Renaming a team keeps its slug.
- **Reserved names.** `ReservedSlug` in the contract lists every first path segment sbx uses itself
  and some kept for later; `tools/api-checks/reserved-slugs.test.ts` fails when a top-level route of
  the web app, a file it serves at its root, or a path of the server isn't in it.
- **Changing it.** An organization's admins (a personal organization's person) change its slug in
  Settings → General, below its name
  (`PUT /api/organizations/:organizationId/slug`, `Organization.changeSlug`, which checks the
  person's role in the organization the path names, `changeSlug` in `roles.ts`). `OrganizationSlug`
  checks its shape and reserved names, `OrganizationSlugTaken` (409) another organization's.
  Better Auth's own update refuses a slug, so this is the one way. Links to the old slug stop
  working; a page under it moves to the new one.
- **Links into the app** carry the slug: the web app's (`useSlug`), the CLI's
  (`SbxClient.organizationUrl`, from `account.me`) and the recipe prompt's. A link that names no
  organization (`/settings/profile` in a security notice, Polar's return to Plan and billing, the note a
  sandbox gets about linking GitHub) starts with a page's name, which no slug can be, and opens that
  page in the session's organization: no route is kept for it, and a slug changed later never breaks
  it.
- **A personal organization whose slug is still its id** (made by a Worker on older code after
  `workspace_slugs` ran) gets a readable one at its person's next sign-in
  (`ensurePersonalOrganization`).

## How a screen is built (designed 2026-12-17)

The rules every screen of the web app follows, so a new one looks and behaves like the rest. The
parts are in `packages/ui` and `apps/web/src/shared`; use one before making another. AGENTS.md
("Web app", "Components") has the rules of the code itself, and what lint checks.

### Parts

- **One text size.** Content is `text-sm` (14 px); what matters more is heavier or darker, not
  larger. Only the page's title is large. Mono is for what you would paste: a name to type, a
  command, an id.
- **One filled button per view:** the thing you came to do, at the end of the page's title row.
  Every other button is quiet. Icon-only buttons are for ⋯, copy, close and other well-known icons,
  and always have a name.
- **Links go, buttons do.** What takes you somewhere is a link; what changes something is a button.
  A row you open is a link.
- **Views of one thing are tabs.** There is no breadcrumb: no page is more than two levels deep.
- **Rows sit in a tray** (`Tray`, `TrayRow`), each its own lighter block, under the group's name.
  A row is a few groups of two lines, each about one thing, with no table header. What you manage is
  always rows; a card is only for choosing between a few things side by side.
- **Corners come from one radius** (`--radius`, 12 px): what you press or type into is `md`, a popup
  `lg`, a tray or dialog `xl`. A surface inside another has the outer corner minus the gap between
  them. Only dots, switches, avatars and the floating button are round.
- **Orange is the brand's color and stays rare:** the filled button, focus, and what is chosen.

### Where a thing opens

| What it is                            | Where it opens                                 |
| ------------------------------------- | ---------------------------------------------- |
| More actions on one thing             | Its ⋯ menu (`RowMenu`)                         |
| A short task with one outcome         | A dialog                                       |
| Several sections, or a long form      | A page                                         |
| Something that can be taken back      | Nowhere: it happens, with Undo beside it       |
| Something that loses one thing        | `ConfirmDialog`, which says what is lost       |
| Something that takes everything in it | `TypeNameDialog`, which also asks for its name |

`TypeNameDialog` is for a team and a repository. The name is in a chip that copies it (`CopyChip`),
the red button stays off until the name matches, and closing clears the field. Deleting an account
needs a link sent by email instead.

### Behavior

- **Copying confirms in place** (`CopyButton`, `CopyChip`): the icon turns into a check for a
  moment, with no toast. Copying from a menu, which closes, is the exception.
- **A busy button keeps its width** (`BusyButton`, `BusyLabel`): its spinner waits 100 ms, so quick
  work never flashes one, then shows for at least 500 ms.
- **Loading never blanks what was there.** A first visit shows skeleton rows, the real row with its
  text hidden, so nothing changes height. A return visit shows the cached rows and a small spinner
  (`BackgroundSpinner`). Empty and failed sit where the first row goes, and a failure has a retry.
- **Nothing moves unless you moved it.** What arrives late has its size kept for it, and numbers that
  change have fixed-width digits.
- **An error is under its field**, in the hint's place, and goes once the value is right. A refusal
  from the server lands on the field it is about.
- **A setting saves as it changes** and goes back, with the reason, if sbx refuses it. Fields that
  belong together have one Save, off until something changed. What sbx names, may refuse or charges
  for waits for the answer.
- **One look for a state** (`StatusDot`): a dot, a word, and what it is doing or since when. Only a
  state on its way to another moves.
- **A log follows its newest line** until you scroll up, in a block of fixed height.
- **A saved key is never shown again:** its ending, whether it works, and Replace. A refused key
  never replaces one that works.
- **A plan's limit is said when you reach it** (`LimitDialog`): the button works, and offers making
  room or upgrading. Who can't upgrade is told who can.
- **A toast reports what happened somewhere else.** It never asks a question.

### Keyboard and screen readers

- A button shows the focus ring only when reached from the keyboard; a field always does.
- A list is one Tab stop (`useRovingFocus`): arrows, Home and End move between rows, Enter opens, and
  the next Tab reaches that row's ⋯. On a touch screen ⋯ always shows.
- A menu of actions has an icon on every item, and Delete last, red, after a separator. A list to pick
  from has no icons.
- A dialog takes focus, keeps it, closes on Escape and gives it back.
- With reduced motion nothing scales, slides or pulses. Color is never the only sign of something.

### Pages

- **Every page:** one sidebar with the organization at the top, then a centred column with the title
  row.
- **A sandbox:** what runs (status, processes, their logs) in the wide column, the facts beside it.
- **Adding a repository:** a list with search; Add goes straight to the repository's page.
- **Setting up with an agent:** one step at a time, the prompt and then what the agent does, in Get
  started and in a new repository alike; a setup guide follows on every other page until it is done.
- **Settings:** one sidebar with every section, the organization's above the person's.

## Data model

Postgres. Conventions:

- **No abbreviations** in table or column names: `repositories`, `organization_id`,
  `pull_request_number`, `configuration`, `environment`. `id` is the one exception.
- Every table except the installation-level one and Better Auth's person-level ones has
  **`organization_id`**; every query is scoped by it. `tools/schema-checks` fails the check
  for any table without it that isn't listed as exempt with a reason.
- Ids are prefixed text (`repository_…`, `sandbox_…`): TypeIDs (`<prefix>_` plus a
  UUIDv7 in 26 lowercase base32 characters, time-sortable) from `newId` in the contract,
  which wraps the official `typeid-js`; Better Auth uses the same
  generator (`advanced.database.generateId`). Tables build ids, `organization_id` and
  timestamps from `database/columns.ts`. Times are `timestamptz`, free-form values `jsonb`.
- **No secret value is ever in Postgres.** Secrets live in Infisical; rows hold names,
  scopes and who changed them.
- Tables owned by a library are left to it; Better Auth's are renamed through its
  `modelName` option to match these rules.

**Owned by libraries**

| Tables                                           | Owner                                   | Holds                                                 |
| ------------------------------------------------ | --------------------------------------- | ----------------------------------------------------- |
| `users`, `sessions`, `accounts`, `verifications` | Better Auth                             | people, password hashes, sessions                     |
| `organizations`, `members`                       | Better Auth organization plugin         | the hidden organization and its members               |
| `api_keys`                                       | Better Auth API key plugin              | personal API tokens for the CLI and agents            |
| `device_codes`                                   | Better Auth device authorization plugin | a CLI's sign-in, waiting for its person to approve it |
| `outbox`                                         | sbx (`outbox/`)                         | durable jobs, their queues, attempts and claims       |

**Installation level** (one installation, not per organization)

| Table          | Holds                                                                          |
| -------------- | ------------------------------------------------------------------------------ |
| `installation` | one row: setup token hash, setup finished at, installed release, update status |
| `providers`    | one row per provider sbx can talk to: name, enabled                            |

**Core**

| Table                  | Key columns                                                                                                                                                                                                                                                                                                                                                | Holds                                                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `settings`             | organization_id, section, value, updated_by                                                                                                                                                                                                                                                                                                                | settings by section, validated with Effect Schema                                            |
| `connections`          | id, organization_id, provider_id, api_url, key_status; unique per organization and provider                                                                                                                                                                                                                                                                | the organization's connections; their API keys in Infisical                                  |
| `repositories`         | id, owner, name, default_branch, connection_id, added_by_user_id, preview_access, github_id, github_installation_id, private, default_branch_head, pull_request_sandboxes                                                                                                                                                                                  | connected repositories; unique per organization                                              |
| `recipe_overrides`     | repository_id, files, updated_by                                                                                                                                                                                                                                                                                                                           | the operator's resource of `.sbx/` when not read from the repository                         |
| `images`               | id, repository_id (empty = base), connection_id, built_fingerprint, built_commit, reference, status, error, built_at, log                                                                                                                                                                                                                                  | built images per connection; history by fingerprint                                          |
| `sandboxes`            | id, repository_id, name, branch, created_by_user_id (none for a pull request's), connection_id, template_id, the state machine record (see Sandbox domain), start_step, start_step_at, start_copied_percent (how far its last start got, none once another operation begins), last_active_at, idle_timeout_minutes, pull_request_number, pull_request_head | every sandbox; its id names its preview hosts                                                |
| `repository_variables` | id, organization_id, repository_id, name, type, value (config only), updated_by_user_id                                                                                                                                                                                                                                                                    | env for every sandbox of a repository; secret values in Infisical (see Repository variables) |
| `secret_requests`      | id, created_by, items, note, state, expires_at, finished_by                                                                                                                                                                                                                                                                                                | an agent asking the owner for keys                                                           |
| `sandbox_events`       | id, sandbox_id, repository_id, kind, detail, internal, revision, operation_id, state, created_at                                                                                                                                                                                                                                                           | timelines, audit and state-machine history; pruned after 30 days                             |
| `dead_letters`         | id, connection_id, sandbox_id, operation_id, external_id, action, error, attempts                                                                                                                                                                                                                                                                          | provider calls that failed after all retries; a person retries or dismisses them             |

**GitHub**

| Table                  | Holds                                                  |
| ---------------------- | ------------------------------------------------------ |
| `recipe_pull_requests` | repository_id, number of the draft recipe pull request |

The GitHub App is server config, and an organization reaches GitHub through its `repositories`
(`github_installation_id`), so there is no table for either (see GitHub). Pull request sandboxes are
`sandboxes` rows with `pull_request_number` set and no creator. A person's linked GitHub account is a
row in Better Auth's `accounts`.

**Services per sandbox**

| Table               | Holds                                                                                                                |
| ------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `services`          | the services where sbx can make resources (seeded): name, enabled, key parts, account settings (named, with choices) |
| `service_accounts`  | an organization's account at one service: settings by name, base URL, key status (the key is in the secret store)    |
| `service_resources` | what sbx made for one sandbox: the recipe's name, account, service, options as made, status, location, outputs       |

**Billing**

| Table           | Holds                                                                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| `subscriptions` | an organization's paid subscription as Polar last reported it: plan, period, status, current period end; none = Free |

**Coding agents**

| Table            | Holds                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| `agent_accounts` | a member's account at an agent vendor: the vendor, its member, key status                      |
| `agent_sessions` | a vendor's session on sbx (an Amp orb): its agent account, the vendor's id for it, its sandbox |

**Today's tables that disappear**

| Today                                                                                                   | Why                                                                                                                              |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `users`, `user_links`, `tokens`                                                                         | Better Auth (set-password links through its reset tokens)                                                                        |
| `sandbox_lifecycle`, `sandbox_lifecycle_events`                                                         | the new, smaller state machine as columns on `sandboxes`; progress in workflow steps; history in `events`                        |
| `env_pending`, `env_pending_repos`, `template_moved`, `runtime_requests`, `runner_orders` (status part) | durable workflows; sbx writes the current variables on every delivery and resume; templates keep the commit they were built from |
| `sealed`, `store_values`, `sandbox_random`                                                              | values in Infisical                                                                                                              |
| `config`, `config_history`, `repo_runtimes`, `repo_setup_prs`                                           | `settings`, `repositories.connection_id`, `recipe_pull_requests`                                                                 |
| `ip_preview_routes`, `ip_preview_retired`, `ip_preview_missing`                                         | IP-only previews are gone                                                                                                        |
| `package_current`                                                                                       | derived from `package_versions`                                                                                                  |

## Sign-in

SaaS-style (owner, 2026-11-20), built on **[Better Auth](https://www.better-auth.com)**:

- **Open sign-up with email and password, or with GitHub.** No setup link, no OIDC. Signing in
  with GitHub is the same as linking a GitHub account (see GitHub).
- **Verified email.** Sign-up sends a confirmation link (Resend, `SBX_MAIL_FROM`); signing
  in before confirming resends it; the link signs the person in.
- **A repeat sign-up looks like a new one** (owner, 2026-12-15): the page says "check your email"
  whether or not the address has an account, so it reveals nothing, and the address's owner gets
  the email that fits. An unconfirmed account gets its confirmation link again, one with a password
  a note with links to sign in and to `/forgot-password`, and one that signs in only with GitHub a
  link to add a password to it. That link is Better Auth's password reset, which gives an account
  without a password one; opening it proves the address is theirs, so the GitHub account and the
  password sign in to the same person. `/forgot-password` sends the same link, and `/reset-password`
  sets the password.
- **Everyone gets a personal organization** at sign-up, invited people included. It is
  private (no invitations, no other members) and can't be deleted on its own, only with the
  account; the only owner can't leave it. Working together happens in **teams**: organizations anyone creates from the
  switcher and invites people to (owner, 2026-11-20, like GitHub and Vercel).
- **A new session opens the organization used last** (`users.last_active_organization_id`,
  written whenever a session switches), or the personal one if the person left it since.
- **Teammates join by email invitation**, accepted inside sbx: the invitation email links to
  `/invitations/<id>`, where a new person only enters a name and password (the address is
  fixed and counts as confirmed), and the invitee also sees it on their home page. Removing
  someone moves their sessions in that team to their personal organization.
- **Every email is a React Email component** (owner, 2026-12-16) in `packages/email`, on one
  branded layout, light and dark, with a matching plain-text part. Each link says when it expires
  (Better Auth's defaults: 1 hour for confirming and resetting, 48 hours for an invitation), and
  replies go to support@getsbx.com, which getsbx.com's catch-all route delivers.

  ```
  Better Auth hook (Auth.ts) ─▶ @sbx/email: verifyEmail(…) ─▶ { subject, html, text }
                                                                   │
                                Mailer.send ─▶ Resend (from SBX_MAIL_FROM, reply-to support@)
  the recipient's mail app ─▶ <app origin>/email/*.png, /email/fonts/*.woff2 (apps/web/public)
  ```

- **A change to how someone gets in sends them a notice**, with the time in UTC and a way to undo
  it: a password set through a reset link (`onPasswordReset`, which covers adding one) or changed
  (`/change-password`), a new API key (`/api-key/create`, which `sbx login` calls) and GitHub
  linked to an account that already had another way in (`account.create`). A notice goes out after
  the change is saved (`sendNotice`), so a mail failure is logged and doesn't fail the request.
- **No roles.** Everyone in an organization is an owner and can do everything. Rows record
  who created them.
- **Every row and query is scoped by organization**; `/api` endpoints get `CurrentUser`
  (person and organization) from the `Authentication` middleware, 401 without a session.
- **CLI and agents** use personal API keys, which act as a session. `sbx login` gets one through
  Better Auth's device authorization (see Getting into a sandbox, "The CLI").
- **Previews** are public unless their repository makes them private. A private preview gets its
  own cookie through a handshake with the web app (redirect, a one-time token of Better Auth's, a
  cookie for that preview's host only), so sbx's session never reaches preview apps (see Previews).
- **Our own small code:** per-sandbox credentials for callbacks (git, catalog actions,
  secret requests) and webhook signatures (GitHub, Infisical, E2B, Boat).

### Deleting an account (built 2026-12-28)

A person deletes their own account from Settings → Profile (web only, like the other one-off admin
steps). Everything that is theirs goes, so the same address can sign up again and start over:

- **Asked twice.** The dialog asks for the password (or, for an account that signs in only with
  GitHub, a session younger than Better Auth's `freshAge`, else "Sign in again first"), then
  Better Auth emails a link (`deleteUser.sendDeleteAccountVerification`, an hour,
  `/delete-account?token=…`). The page it opens asks once more and calls
  `POST /api/accounts/deletion`. Better Auth's own `/delete-user/callback` is switched off and its
  `beforeDelete` refuses, so no path deletes a person without the cleanup below.
- **Refused, with what to do instead**, while they are still in a team, or while their personal
  organization pays for an active plan (cancel it first). The dialog lists the teams, each opening
  that team's settings: a person leaves a team, or deletes it as its last member, there and never
  from here, so deleting an account decides nothing about a team (no team to hand over, nobody
  joining midway). A trial, or a plan canceled at the end of its period, doesn't stop it:
  deleting the customer at the payment provider ends it at once.
- **What goes**: their personal organization with everything in it, their agent accounts and
  keys, their API keys, sessions, accounts and membership. Rows in teams they were in before keep
  their work: `repositories.added_by_user_id`, `recipes.updated_by_user_id` and
  `sandbox_events.actor_user_id` become none. `sandboxes.created_by_user_id` does too, for their
  personal organization's sandboxes, which are deleting by then (a sandbox without a creator is a
  pull request's, or one being deleted, which lets nobody in).
- **Retrying a cut-off request.** The link stays good until the last step, one transaction that
  uses it up and deletes the user row, which takes their sessions, accounts, memberships and
  agent accounts with it. A request cut off before then can be sent again with the same link, and
  every step before it is safe to repeat.
- **An organization goes only once nobody is in it.** While the person is still a member (a
  request cut off before they went), a pass changes nothing; if they are still there two hours
  after the request (`ABANDONED_AFTER`, twice the link's lifetime), the deletion is dropped and
  they keep their organization, emptied of what was already deleted.

The request deletes the person at once; their personal organization is emptied by the
`OrganizationDeletion` job, since its sandboxes and webhooks go through their own workflows:

```
web: dialog ─▶ /api/auth/delete-user (password or fresh session) ─▶ email with the link
web: /delete-account?token ─▶ POST /api/accounts/deletion (api/AccountDeletion.ts)
   │  refusals (still in a team, active plan) ─▶ 409, nothing changed
   │  their agent accounts removed
   │  personal organization: organization_deletions row + OrganizationDeletion job,
   │    its sandboxes deleted (SandboxRun Delete), its webhooks removed (WebhookOperation)
   │  sandbox_events forget them
   └─ Auth.deleteUser: one transaction, the link, keys, links, the user (cascades)

OrganizationDeletion (queue organization-deletion:<id>; OrganizationDeletionResume every minute
while the row exists, unless the last pass is still waiting in the queue)
   ├─ the person still in it? ─▶ change nothing; after two hours drop the deletion
   ├─ sandboxes, parked cleanups or webhooks still going? ─▶ ask them along, delete the customer at
   │    the payment provider, stop; next minute again
   └─ repositories, service accounts (their secrets), connections (their keys),
      agent accounts, the customer at the payment provider (deleted and anonymized),
      the organization's secret folder, then sandbox_events, the row and the organization
```

Not done here: the person's events in product analytics (the web app calls
`forgetAnalyticsUser()`, which only resets the browser), and the GitHub App's installation on
their GitHub account, which is theirs to uninstall. A parked cleanup (a dead letter) is retried by each pass, and holds
the organization's deletion until a retry succeeds; one that never can waits for an operator. The
customer at the payment provider doesn't wait for it. It is found by the organization's id, so a
customer with the person's address under another id stays, and is deleted in Polar's dashboard.

### Handing over, leaving and deleting a team (built 2026-12-28)

Settings → General, for a team, ends with a Danger zone (web only, like deleting an account):
Transfer ownership and Delete team for owners, Leave team for everyone, each off with the reason
when it can't be done yet. Better Auth's `/organization/leave` and `/organization/delete` are
switched off: these go through sbx's API, `PUT /api/organizations/:organizationId/owner`,
`POST /api/organizations/:organizationId/leave` and `DELETE /api/organizations/:organizationId`
(`organization/Organization.ts`), and the rules are the contract's (`organization/teamExit.ts`),
which the web app reads too:

- **Handing over** makes another member the owner and the owner an admin, in one transaction
  with the members' rows locked, so the team never has no owner. Then the former owner can leave.
- **Removing someone** under People (`DELETE /api/organizations/:organizationId/members/:userId`,
  Better Auth's `/organization/remove-member` switched off) takes what leaving takes: their sandboxes
  and agent accounts in the team, then their membership. Only those who manage people remove
  anyone, only an owner removes an owner, and nobody removes themselves (they leave).
- **No controller outlives its person.** Each agent account removed queues its controller's
  teardown; one left by any other path stops at once (`controllerToRun` answers none for someone
  who isn't a member) and the hourly reconcile removes its row and key.

- **Leaving** is refused to the team's last member (they delete it instead) and to its only owner
  while others are in it (they hand it over first), so a team always has an owner
  and someone in it. The sandboxes they created there are deleted: they are creator-only, so
  nobody else could get in, and whatever the person signed in to there is theirs.
- **Deleting** is only for an owner who is its last member, once its plan no longer renews (a
  trial or a plan canceled at the end of its period is fine). It goes as a personal organization
  goes with its account: the same request, then the `OrganizationDeletion` job above.

Either way the person's membership row goes in sbx's own transaction, their sessions in the team
move to their personal organization, and `MemberLeft` checks the team's repositories for someone
left who can push to them, as Better Auth's `afterRemoveMember` does for a removed member. The
rules read the members' rows locked (`FOR UPDATE`), so two owners leaving at once can't both go.

```
web: General → Transfer ownership ─▶ PUT /api/organizations/:id/owner { userId }
   └─ one transaction, rows locked: the caller is its owner, they are in it ─▶ owner; caller ─▶ admin

web: General → Leave team ─▶ POST /api/organizations/:id/leave
   │  leaveRefusalOf (personal, last member, only owner) ─▶ 409
   │  their sandboxes in it deleted (SandboxRun Delete)
   └─ one transaction, rows locked: rules again, membership gone, sessions moved, MemberLeft queued

web: General → Delete team (its name typed) ─▶ DELETE /api/organizations/:id
   │  teamDeletionRefusalOf (personal, not owner, others in it, plan renews) ─▶ 409
   │  OrganizationDeletionRequest: organization_deletions row + job, invitations dropped,
   │    sandboxes deleted, webhooks removed (as for a personal organization)
   └─ membership gone, sessions moved, MemberLeft queued ─▶ the job empties it once nobody is in it
```

A member an admin removes under People still goes through Better Auth (`afterRemoveMember`); the
sandboxes they created in the team stay until someone deletes them.

## Where it is built

The public GitHub repository `sbxhq/sbx` (GitHub redirects `Batuhan1999/sbx`). Every change
goes through a pull request the owner reviews. The rewrite was built in the private
`Batuhan1999/sbx-next`, now archived, and replaced this repository's `main` in one pull request
(#75), so its URL, issues and release channel stayed. A push to `main` deploys staging, and an
`app-v*` tag deploys production after the owner approves it.

The CLI looks for its releases in `sbxhq/sbx` (`CLI_RELEASES_REPOSITORY`), by their `cli-v`
tags, so the old `v0.1.x` releases there never match.

## Review notes (2026-11-19)

Gaps and corrections found reading the design against sandbox-sdk and today's code:

1. **Recipe Dockerfile: no `USER`.** sandbox-sdk's template spec has only image, `env`,
   `workdir`, `run`, and runs build steps as root. Allowed steps become `RUN`, `ENV`,
   `WORKDIR`; the sandbox user is set up by sbx's base.
2. **The guest agent shrinks.** sandbox-sdk already supervises named processes, waits for
   ports and streams logs, which is half of today's `sbx_guest.py`. What remains: SSH host
   keys per sandbox, swap, memory/disk usage, the endpoints forwarder. Check whether that
   still needs its own binary or fits in base-image scripts.
3. **The updater is root-equivalent.** A container with the Docker socket controls the
   host. "sbx never needs root" holds for sbx itself; the updater is the one privileged
   piece and must stay tiny (update, back up, uninstall, nothing else).
4. **Embed on the same host still needs a route to sbx.** Its VMs call back for git
   credentials and catalog actions; Embed's sandbox firewall must allow sbx's port.
5. **Preview proxy must carry WebSockets and streaming** (dev servers' hot reload).
6. **Data model and sign-in** are written above.

## Open questions

None right now.
