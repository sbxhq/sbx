# Agents working on sbx

sbx gives every branch and every coding agent a full copy of an app in a sandbox. This
folder is its rewrite: TypeScript, Effect 4 (HttpApi), Postgres, aimed at Cloudflare Workers. What it does and why is in
[docs/design.md](docs/design.md); read it before adding a package.

## Commands

| Task                         | Command                                                                                                                                                                                  |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtimes                     | workerd (Miniflare) runs the server; Bun runs scripts, migrations and the CLI and manages packages; Node 24 (`.nvmrc`) runs Vite+ (web app, lint, format, tests) and `deploy/cloudflare` |
| Install                      | `bun install`                                                                                                                                                                            |
| Start Postgres and Infisical | `bun run infra:up` (writes `apps/server/.env` and `apps/web/.env` once, starts Compose, sets up a local Infisical)                                                                       |
| Run the server and web app   | `bun run dev` (migrates, then the Worker in Miniflare and the web app; web http://127.0.0.1:5173, API health http://localhost:8080/health)                                               |
| Build the Worker             | `bun run --filter @sbx/cloudflare build` (`deploy/cloudflare/dist/worker.mjs`)                                                                                                           |
| Run the CLI                  | `bun apps/cli/src/main.ts <command>` (`sbx login http://127.0.0.1:5173` first); `bun run --filter @sbx/cli build` (stamps the commit into `sbx --version`)                               |
| Update an installed CLI      | `sbx update` (the newest `cli-v*` release, downloaded with `gh`; refuses a link or a checkout's build)                                                                                   |
| Everything CI runs           | `bun run check` (format, lint, typecheck, tests)                                                                                                                                         |
| Fix format and lint          | `bunx vp check --fix`                                                                                                                                                                    |
| One test file                | `bunx vp test run path/to/file.test.ts`                                                                                                                                                  |

A change is done when `bun run check` passes, the behavior was shown working the way a user
reaches it (see Verification), **and** the comment-cleanup skill (`/comment-cleanup`) has run
over the files it changes, keeping only comments that say why. Say what you verified and what
you did not.

A pull request is one idea a reviewer can hold: one piece of the design, complete enough to
judge and verify on its own, with its contract, server, web app and docs together when they
belong to that idea. A larger feature is a stack of such pull requests, split where the design
has a seam, never at a line count.

Every pull request shows its change, not only describes it:

- **A change to the web app** has screenshots of each screen and state it touches (empty,
  filled, error, dialog open), taken from the running app at `deviceScaleFactor: 2`, light
  and dark. They go in the pull request description; push the images to the `pr-assets`
  branch (`pr-assets/<branch>/<name>.png`) and link them, so none land on `main`. Run
  `interface-craft`'s Design Critique on those screenshots and fix what it finds before
  opening the pull request; the description says what it found and what changed.
- **A change to the architecture** (a new feature folder, table, service, workflow, provider,
  or how requests, events or data flow between them) has a diagram: plain text, like the ones in
  `docs/design.md`, in the pull request description and in `docs/design.md` next to what it
  shows. No Mermaid.

## Learning more about Effect

This repository uses the Effect TypeScript library, version 4.

[docs/effect-guides.md](docs/effect-guides.md) lists Effect's guides by topic, for people and agents.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md` **completely**,
and follow the links in the file when required. If you need to learn more about
particular Effect APIs and concepts that the guide doesn't cover, search the source in
`node_modules/effect/src`.

The whole Effect repository, at the exact version we install, is in `.repos/effect` (a git
subtree): read `LLMS.md`, `ai-docs/` and `packages/*/src` there to see how Effect itself is
written, and follow those patterns. Never edit it. When the `effect` version in the catalog
changes, move the subtree to the same tag:
`git subtree pull --prefix=.repos/effect https://github.com/Effect-TS/effect effect@<version> --squash`.

Never write an Effect API from memory; check it exists.

## Where code goes

By feature: `packages/contract/src/<feature>/<Feature>Api.ts` (an HttpApi group, prefix
`/api`, added to `Api`), `apps/server/src/<feature>/` (thin `<Feature>Handlers.ts`, the
logic in `<Feature>.ts`, tables in `schema.ts`, re-exported from `database/schema.ts`) and
`apps/web/src/routes/<feature>/`. One folder per feature, not one per use case (a feature with a
workflow groups its files by role inside it, below). A feature
with domain rules keeps its record as Effect Schemas in `<Feature>Record.ts`, shaped like its
row so reading a row is a Schema decode, and pure rules in their own file (the sandbox:
`SandboxRecord.ts`, `SandboxMachine.ts`). File names follow what a file exports. A file with one main export is named exactly after it
(`Mailer.ts` exports `Mailer`, `SandboxMachine.ts` exports `SandboxMachine`); a PascalCase `.ts`
file must export its own name (`sbx/file-named-after-export`). A file of several related exports
is a lowercase noun for what they are (`schema.ts`, `errors.ts`, `fields.ts`). Inside a feature
the roles have fixed names: `<Feature>Api.ts` (contract), `<Feature>Handlers.ts`, `<Feature>.ts`
(the service, no `Service` suffix, as in Effect), `schema.ts` (tables), `errors.ts`, and for a
feature with states `<Feature>Record.ts` and `<Feature>Machine.ts`. Feature folders are singular
(`sandbox/`, `invitation/`).

A feature with a workflow groups its server code by role. Its root holds the **definitions**:
tables, record, machine, the read and write path both sides share, the outbox jobs and the
workflow's definition. Three subfolders hold the **implementations**: `api/` is what a request
reaches (handlers, the API service, inbound events), `operation/` is the workflow's steps and body
(see Workflows), `worker/` holds event jobs' handlers (observing provider events, scheduled
jobs). Imports point toward the root, and `worker/` may start the workflow in
`operation/`; no two folders import each other, which `eslint/no-restricted-imports` checks
(`vite.config.ts`). Service keys follow the folders (`@sbx/server/sandbox/api/Sandbox`).

```
apps/server/src/sandbox/
  schema.ts, SandboxRecord.ts, SandboxMachine.ts   tables, record, rules
  messages.ts                     its jobs and queues: SandboxRun, SandboxObserve, SandboxDestroyLeaks
  operationFields.ts              schemas for journaled step results
  SandboxStore.ts                 applyEvent, applyAction, record, readOperation, startOperation (SandboxRun)
  api/
    SandboxHandlers.ts, Sandbox.ts   the API: list, get, history, create, act, and
                                     receiveProviderEvent (a webhook's event, stored in the outbox)
  operation/
    SandboxOperationSteps.ts      the workflow's journaled steps
    runSandboxOperation.ts        its body
  worker/
    SandboxObserver.ts            observeProviderSandbox: read the VM, apply or wake
    SandboxJobs.ts                reconcile, leaks, pauseUnusedSandboxes (probe-activity.sh first)
apps/server/src/webhook/
  schema.ts, signingSecretOf.ts, WebhookOperation.ts
  WebhookReceiver.ts              the webhook's URL and its signing secret, cached
  api/          WebhookHandlers.ts, Webhook.ts (list, add, remove, endpoint), WebhookEvents.ts (inbound)
  operation/    WebhookOperationSteps.ts, runWebhookOperation.ts
```

Handlers only call their feature's service: a `*Handlers.ts` file can't import `drizzle-orm`,
`database/` or a `schema.ts` (`vite.config.ts`). Each feature provides its own dependencies, as
in Effect's HttpApi example: a service has `layerNoDeps` (needs its dependencies) and `layer`
(has them provided), and `<Feature>Handlers` is its group with `Layer.provide(<Feature>.layer)`.
`workerJobs.ts` and `http/routes.ts` only list the job bodies and handler groups. A layer provided
in several places is built once. A feature reaches another only through that feature's service: it selects, inserts,
updates and deletes only its own tables and may join another's (`sbx/feature-queries-own-tables`).

Every table has `organization_id` unless `tools/schema-checks/organization-scope.test.ts`
lists it as exempt with a reason; `bun run check` fails otherwise. New tables start from
`apps/server/src/database/columns.ts`:
`prefixedId(SandboxId, "sandbox")`, `organizationId()`, `...timestamps()`. Every id, Better
Auth's included, is a TypeID (`<prefix>_` plus a UUIDv7 in 26 lowercase base32 characters) from `newId` in
the contract, which wraps the official `typeid-js`.
Foreign keys point one way (dependent table holds the
key); the reverse is a relation in `apps/server/src/database/relations.ts`. Import cycles
fail lint (`import/no-cycle`). Details in `docs/design.md`, "Code layout".

## HTTP

One Effect `HttpApi`, `Api` in `packages/contract/src/Api.ts`, composed from one
group per feature and implemented by each feature's handlers in `apps/server/src/`. The server, the web app, the CLI and agents all use that one
definition (typed client via `HttpApiClient`, OpenAPI at `/api/openapi.json`). Better Auth
answers `/api/auth/*` through `HttpEffect.fromWebHandler`, and SSH's relay,
`GET /api/sandboxes/:sandboxId/ssh`, is a route of its own beside them (`ssh/SshRoutes.ts`), since
an HttpApi endpoint takes no WebSocket upgrade. The server is a Cloudflare Worker, run in workerd
locally too (Miniflare, `deploy/cloudflare/dev.ts`): `apps/server/src/worker.ts` is its entry,
and `workerHttp.ts` builds `Routes` with `HttpRouter.toHttpEffect`. A preview host
(`<label>.<preview domain>`) has its own router, `PreviewRoutes` in `preview/`, since every path
there is the previewed app's: `workerHttp.ts` sends requests to it by `Host`
(`previewLabelOf`), as the router matches paths only. No Hono. A WebSocket is accepted and
opened only through `http/webSockets.ts` (`acceptWebSocket`, `connectWebSocket`): a Worker
answers an upgrade with a `WebSocketPair` and opens one with `fetch`'s upgrade, which the
Cloudflare glue hands in.

The Worker builds what holds no socket **once per isolate**, on its first invocation, on one
shared `Layer.MemoMap`: config, the services, their client caches and circuit breakers,
SecretStore's token, the routers. A failed build is forgotten and the next invocation builds
again; concurrent first invocations share one build. What holds a socket belongs to **one
invocation** (a request, a tick, a Workflow run), since workerd ties a socket to the invocation
that opened it: `database/InvocationDatabase.ts` opens Effect's Postgres client and Better Auth's
pool on the first statement (up to 5 connections each, a 10 second connect timeout,
`prepare: false`) and closes them when the invocation ends; a call after that fails with
`InvocationDatabaseClosed`. `Database` and `Auth` are built once and run each statement on the
current invocation's connections. Never hold a connection, pool or socket in a layer. The diagram
is in `docs/design.md`, "Where jobs run".

`deploy/cloudflare/` is Cloudflare glue only (`ingress/worker.ts`: bindings, `WebSocketPair`,
Workflow steps and instances adapted to the interfaces `worker.ts` exports) and holds no domain
logic. Every variable the server reads is listed once in `deploy/cloudflare/ingress/bindings.ts`,
as a variable or a secret; `tools/env-checks` fails when a `Config` name is missing there, and the
deployment (`deploy/cloudflare/alchemy.run.ts`, Alchemy, deploy time only) binds from that list.
Each stage's hostnames are in `deploy/cloudflare/stages.ts`; how to deploy is in
`deploy/cloudflare/README.md`.

Each group sets its own prefix (`.prefix("/api/accounts")`); endpoints only add the rest of the
path. Effect lets a repeated endpoint name silently replace the earlier one, so
`sbx/unique-endpoint-names` rejects it, and `tools/api-checks` fails when two endpoints share a
method and path.

Errors a caller can act on are typed, named for what went wrong (`InvitationNotFound`, not
`NotFound`) and declared on the endpoint. They live in the feature's contract folder
(`packages/contract/src/<feature>/errors.ts`). Database and other infrastructure failures stay
defects (`Effect.orDie`) and answer 500, since a caller can't do anything about them.

## Web app

`apps/web` is React 19 on Vite+ (`vp dev`, `vp build`) with Tailwind 4. `bun run dev` runs it
on http://127.0.0.1:5173 next to the server; `bun run --filter @sbx/web dev` runs it alone.
Its dev server proxies `/api` (WebSockets too) and `/health` to the server on 8080, so the app always
calls its own origin, as it will in production, where Cloudflare serves `apps/web/dist`
and the server serves no static files. The typed client is `apps/web/src/shared/api.ts`:
`HttpApiClient` over `Api` with `FetchHttpClient` in one `ManagedRuntime`; components
call it through TanStack Query with `runApi((client) => client.<endpoint>(), signal)`. Raw
`fetch` in `apps/web/src` fails lint.

Pages are TanStack Router file routes in `apps/web/src/routes/` (`index.tsx` is `/`). Its
Vite plugin writes `src/routeTree.gen.ts` on `vp dev` and `vp build`; commit it, never edit
it (format and lint skip it). A route file declares only `Route` and its page component, which
composes components from a feature folder (`sbx/thin-route-files`). Each `.tsx` file exports
one component, named after the file (`people-card.tsx` exports `PeopleCard`); a small component
that only it uses stays unexported in the same file (`sbx/one-exported-component`):

| Folder               | Holds                                                                                                                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/account/`       | Better Auth client (`auth-client.ts`), sign-in and sign-up forms, Continue with GitHub, user menu (`nav-user`), the Account section of the settings and its API keys, approving `sbx login`                     |
| `src/people/`        | the People card, its rows, row menu and invite dialog                                                                                                                                                           |
| `src/invitations/`   | joining from an invitation link, answering one, the home page list                                                                                                                                              |
| `src/organizations/` | the team switcher (`sidebar-07`) and creating a team                                                                                                                                                            |
| `src/sandboxes/`     | the Sandboxes card, its rows, status badge, history sheet, resources sheet and Connect dialog                                                                                                                   |
| `src/repositories/`  | the Repositories page, adding one, its tabs, its template card, its Environment Variables and Pull requests cards, the recipe editor (CodeMirror, issues on their lines) and its language servers (Web Workers) |
| `src/connections/`   | the Connections section of the settings: its rows and the one form that adds and manages a connection                                                                                                           |
| `src/services/`      | the Services section of the settings: each offered service, and the form that adds an account (key, detected settings, pickers) and manages it                                                                  |
| `src/billing/`       | the Billing section of the settings: the organization's plan, its usage, and the plans to pay for                                                                                                               |
| `src/dead-letters/`  | the Dead letters section of the settings: its rows, retrying and dismissing one                                                                                                                                 |
| `src/agents/`        | the Coding agents section of the settings: a person's own agent accounts, adding and removing one, and the session types to add at the vendor                                                                   |
| `src/settings/`      | the settings dialog (shadcn's `sidebar-13` block), open while `?settings=` names a section                                                                                                                      |
| `src/shared/`        | the typed API client, app sidebar and nav, form helpers, confirm dialog, theme                                                                                                                                  |

Forms use TanStack Form (`@tanstack/react-form`) and validate with Effect Schema through
`Schema.toStandardSchemaV1`. Field rules that are part of the domain (`EmailAddress`,
`PersonName`, `NewPassword`, `EnteredPassword`) live in `@sbx/contract`; a form's own
`Schema.Struct` of those fields stays next to the form. `shared/field-input.tsx` binds a field to
an `@sbx/ui` input (`FieldInput`) and `shared/submit-form.ts` wires a form to `onSubmit`. Write the form markup in the feature component from shadcn's
pieces (`Card`, `Field`, `FieldGroup`); don't pass components or JSX as props, except
`children`.

Code is sliced vertically, by feature, not into layers of mappers. A service returns what its
query selects, shaped like the contract, so HttpApi encodes the row as it is; a function that
turns one shape into another exists only at a boundary with several implementations behind it
(a provider client turning each provider's answers into ours), or for a rule worth naming. A
helper is inline unless it is used at least twice and does more than call one function; a
function that only forwards to another is never written. A service is built with
`Context.Service<Self>()(key, { make })` and `Layer.effect(this, this.make)`
(`sbx/service-with-make`), so its shape is inferred from what `make` returns: its methods are
named constants inside `make`, returned as `{ list, add, … }`. `Auth` alone writes its shape
out as well (`Context.Service<Auth, Shape>()(key, { make })`), because Better Auth's inferred
types can't be named in declaration output. Timestamps cross the API as `Schema.Date`, so a
row's `Date` is the answer as it is.

Names say what a value is: a query result after what it holds (`currentAccount`,
`pendingInvitations`), a mutation as a verb and a noun (`acceptInvitation`, `removeMember`;
`sbx/mutation-names`), and never `found`, `result`, `data` and the like
(`sbx/no-vague-names`). A parameter of a named type is called after it, `secretPath: SecretPath`,
or ends with the type's name when it needs a qualifier, `recordedSecretPath`
(`sbx/parameter-named-after-type`, everywhere but the shadcn code in `packages/ui`).

Sign-in on the web goes through Better Auth's own client, `authClient` in
`src/account/auth-client.ts` (`better-auth/react` with `organizationClient()`, same origin);
`authCall` turns its `{ data, error }` answers into values or a thrown `AuthError` with Better
Auth's `code`, for TanStack Query. A plugin's client whose types can't be named in an export
(device authorization, API keys) is a `createAuthClient` of its own, inside the one file that uses
it. Everything else goes through `shared/api.ts`. Pages:
`/sign-up`, `/sign-in` (both take `?redirect=` to come back to an app path),
`/forgot-password` and `/reset-password` (a password link by email, which also adds a password to
an account that signs in with GitHub),
`/invitations/$invitationId` (the link in the invitation email: join with the invited address
fixed, or sign in and answer), `/device` (approving `sbx login`: the code in its link, or typed
in), and behind the pathless `_signed-in` layout, which sends
signed-out visitors to `/sign-in`: `/` (account, organization, invitations to me) and `/people`
(members, pending invitations, invite by email).

## Components

Components live in `packages/ui` (`@sbx/ui`): shadcn/ui, style `base-mira`, on Base UI
(`@base-ui/react`) with Tailwind 4, `class-variance-authority`, `cn` (shadcn's
clsx + tailwind-merge in one) and `lucide-react` icons. The theme is CSS variables in
`packages/ui/src/styles/globals.css`, light in `:root` and dark in `.dark`;
`apps/web/src/main.tsx` sets `.dark` from the system color scheme. Import them as
`@sbx/ui/components/<name>`.

Add one with shadcn's CLI from `apps/web`, which writes it into `packages/ui` (all of
`apps/web/components.json`'s aliases point at `@sbx/ui`; `@/*` is `apps/web/src`), then format.
Before building a page piece, check shadcn's blocks (`bunx shadcn search @shadcn`): sign-in and
sign-up come from `login-01`/`signup-01`, the signed-in shell from `sidebar-07`. A block's
generic components stay in `packages/ui`; its compositions (`app-sidebar`, `team-switcher`,
`nav-user`, the forms) move into the app's feature folder, keep their markup, and get wired to
real data. Code the CLI copies into `packages/ui` keeps upstream style: `no-ternary`,
`no-shadow` and `sbx/no-vague-names` are off there, the React Compiler rules are not. Answer `n` when the CLI asks to overwrite
an existing component (`yes n | bunx shadcn add …`), and don't run `shadcn init`: with
`--force` it rewrites the aliases, the icon library and the theme.

```sh
cd apps/web && bunx shadcn add <name> && cd ../.. && bunx vp check --fix
```

Lint (`vite.config.ts`, `@shadcn/lint`) guards them:

- Everywhere in `apps/web` and `packages/ui`: `shadcn/no-raw-colors` (theme colors only),
  `shadcn/no-unknown-classes` (only classes Tailwind generates), React hooks rules.
- In `apps/web` only: `shadcn/no-restyle` (a component's look comes from its variants and
  sizes; layout classes are allowed), `shadcn/require-static-classes`,
  `shadcn/no-arbitrary-values` (layout allowed). Change the look in `packages/ui` instead.
- Only `packages/ui` may import `@base-ui/react`.

The React Compiler (Babel, `reactCompilerPreset` in `apps/web/vite.config.ts`) compiles the web
app and `packages/ui`, so don't add `useMemo`, `useCallback` or `memo` by hand. React's own
rules for it (`eslint-plugin-react-hooks`, loaded into oxlint as `react-compiler/*`) fail
lint on code the compiler can't make safe: impure renders, refs read during render,
setState in effects and the like.

## Database

Postgres through **Drizzle 1.0** (release candidate) on Effect: `drizzle-orm/effect-postgres`
over `@effect/sql-pg`, so queries are Effects. The schema lives in
`apps/server/src/database/schema.ts`. After changing it, run
`bun run --filter @sbx/server db:generate` and commit the migration it writes to
`apps/server/drizzle/`. Migrations run before the Worker starts, never in a request:
`bun run dev` runs `database/initialize.ts` first (`bun run --filter @sbx/server db:migrate`
runs it alone), and a deployment runs it before the new Worker goes live. Never edit a
migration that was already committed.

## Sign-in

Better Auth, configured in `apps/server/src/auth/Auth.ts`: email and password, GitHub (with
sbx's GitHub App, when `apps/server/.env` has one; `bun run github:app` registers it), the
organization plugin, the API key plugin (`@better-auth/api-key`), and the device authorization
and bearer plugins, with which `sbx login` gets an API key from a terminal. Its handler is
mounted at `/api/auth/*` (`GET /api/auth/ok` answers when it is up). `BETTER_AUTH_SECRET`
and `BETTER_AUTH_URL` come from `apps/server/.env`; `bun run infra:up` adds them when missing.
A person's GitHub token comes only from `Auth.githubTokenFor`; Better Auth's endpoints that
answer tokens are switched off. GitHub's REST API is called only through `GitHubRest`
(`github/GitHubRest.ts`), on distilled's `@distilled.cloud/github`, which only `github/` imports
(`vite.config.ts`). The design is in `docs/design.md`, "Signing in with GitHub".
The App's own tokens come only from `GitHubApp` (`github/GitHubApp.ts`): installation tokens,
minted with a JWT signed by `SBX_GITHUB_PRIVATE_KEY`, with which template builds and VMs clone a
repository the App reaches. A token is minted inside the workflow step that uses it, so no journal
holds it; the design is in `docs/design.md`, "Cloning".
The `sbx` CLI (`apps/cli`, Effect's `effect/cli` over the typed client of `Api`) signs in with
`sbx login <url>`: a device code the person approves on `/device`, then an API key named after the
machine, kept with the server's URL in `~/.config/sbx/config.json` (mode 600); `SBX_URL` and
`SBX_API_KEY` take its place. It sends the key in `x-api-key`, which `Auth.session` turns into a
session, and a key Better Auth refuses into none (401). The design is in `docs/design.md`, "The CLI".
`sbx ssh <sandbox>` and the entries `sbx ssh-config` writes into `~/.ssh/config` (`apps/cli/src/ssh/`)
get into a sandbox through sbx, never past it: `ssh`'s ProxyCommand is `sbx ssh --stdio`, which opens
a WebSocket to the relay; `SshRelay` (`apps/server/src/ssh/`) lets in members of the sandbox's
organization (only its creator, below), wakes a paused sandbox, counts the use and passes the frames
to websocat in the VM,
which hands them to sshd on 127.0.0.1, both started by the operation's `StartSsh` step
(`start-ssh.sh`); it logs everyone in as the provider's login user (`LOGIN_USERS` in the contract:
the sandbox user, or root on Modal, which blocks `sudo`), with the sandbox user's home, and runs a
command in a login shell, as sbx's own run (`/etc/bash.bashrc` sources the hook `start-ssh.sh`
writes). The design is in
`docs/design.md`, "Getting into a sandbox". `sbx forward`, `sbx logs` and `sbx open` run `ssh` the same
way; what `sbx logs` runs in the VM is a script of the CLI's (`ssh/scripts/`), passed to `bash -c`.
A sandbox a person creates is **creator-only**, and nobody shares it: every member logs in as the
same user, so what one signs in to there is usable by everyone who gets in, and a subscription's
terms don't allow that. `letsIn` (the contract's `sandbox/access.ts`) lets in its creator, or every
member when it has none (a pull request's), and is the one rule the relay, the CLI and the web app
ask. Every member still sees and acts on it, and its previews keep their repository's preview
access. The CLI refuses a sandbox it doesn't let in
before running `ssh`, and `sbx ssh-config` writes only the ones it does. The design is in
`docs/design.md`, "Coding agents".
Previews reach the app's port through the provider's private address for it,
`ProviderClient.portEndpoint` (its origin, and the headers and cookies that let sbx in), never over
SSH: `PreviewProxy` (`apps/server/src/preview/`) forwards HTTP with Effect's `HttpClient` and
WebSockets through `fetch`'s upgrade (`http/webSockets.ts`), adds the endpoint's credentials and keeps them from the client, and
`ProviderClient.isPortClosed` tells the provider's answer for a port nothing listens on from the
app's. sbx's server opens no SSH connection; SSH is the CLI's, through the relay. The design is in
`docs/design.md`, "Reaching a port at the provider". Every command sbx runs in a sandbox (the operation's steps,
health checks, starting an agent's runner, the idle probe) goes through the provider's command API,
`ProviderClient.exec`, as the provider's login user. No secret is ever in a command's arguments: the
script, with its env, reaches the VM on stdin (E2B, Modal) or in a file the command opens, deletes
and runs (Boat, Daytona), under a deadline in the VM (`connection/provider/shell.ts`). A secret
passes to `exec` as a `Redacted` env value, or in `secrets` when it sits inside another value (a
service output in a URL), and is replaced by `[redacted]` in the command's output before the output
reaches a journal or a log (`makeProviderClient.ts`). The design is in `docs/design.md`,
"The operation's commands through the provider".
`sbx recipe prompt <repository>` prints a prompt for a person's own coding agent to write the
recipe in their checkout: `recipePromptOf` in the contract (`repository/recipeGuide.ts`), whose
`recipeGuideOf` reads sizes, ports, services and `sbx.yaml`'s JSON Schema from the contract's own
definitions; `sbx recipe check` runs `checkRecipe` on `.sbx/`, `sbx recipe save` saves it and
`sbx recipe template` shows the template's build and its log. `sbx service list` prints the services
with the organization's accounts, the prompt's own section (`servicesGuideOf`), and
`sbx connection list` the connections. The repository's page copies the same prompt (`AgentPromptDialog`, Write with your agent). The design is
in `docs/design.md`, "A recipe written by an agent".
A sandbox pushes to its repository for the person who created it: git's credential helper and `gh`
in the VM are `sbx-github` (`sandbox/operation/scripts/`), written at each start by the
`WriteGitHubAccess` step, which asks `POST /api/sandboxes/github-token` with the sandbox's
credential (`SandboxCredential`) on every call; `GitHub.sandboxAccess` answers with an installation
token for that one repository (contents, pull requests and issues write) while the creator is linked
and can push to it on GitHub, or the App's read-only token and a note otherwise. A person's own user
token never leaves the server: any member can change the recipe that runs in a sandbox, so whatever
the VM holds is theirs to read. The design is in
`docs/design.md`, "git and gh in a sandbox".
The App's webhook is `POST /api/github/events` (no session): `GitHubEvents` checks
`X-Hub-Signature-256` against `SBX_GITHUB_WEBHOOK_SECRET` and only stores the event, as a
`GitHubEvent` in a `GitHubApply` job keyed by `X-GitHub-Delivery`, in the queue of the
installation, repository or person it is about (`github/messages.ts`; `installation:<id>`,
`repository:<id>`, `user:<id>`).
The job keeps every organization's repositories as GitHub has them (`repository/RepositorySync.ts`:
owner, name, default branch, `private`, and the installation that reaches each, but only on a
repository added by someone who could push to it, `added_with_push_access`, since anyone can add a
public repository and it may turn private) and breaks the link of
someone who revoked the App (`Auth.breakGitHubLink`). An installation's events only say which
installation changed, so `GitHubJobs.syncInstallation` reads what it reaches from GitHub; GitHub
doesn't redeliver, so `GitHubJobs.reconcile` sends each installation's queue the same job every
hour. The App's webhook has no `webhooks` row: it is sbx's own, configured with the App.
The diagram is in `docs/design.md`, "The App's webhook".
A repository's `pull_request_sandboxes` setting (`off`, `all`, `labelled` with `preview`) gives
its open pull requests a sandbox each: `sandbox/PullRequestSandbox.ts` creates one on the pull
request's branch from its `pull_request` events, the hourly reconcile and a change of setting, with
no creator, never for a fork, and runs a head only once a member vouches for it: they pushed it (the
`synchronize` event's sender, else GitHub's activity for the branch) or added the label while it was
the head. A vouched push records the new head (`pull_request_head`) and restarts it; any other push
leaves it on the head it has, and the comment says why; it is deleted when the pull request
closes or stops qualifying. The App writes one comment and a deployment per pull request
(`sandbox/PullRequestReport.ts`, from the operation's `ReportPullRequest…` steps) with an
installation token of its own (`pull_requests` and `deployments` write). The design is in
`docs/design.md`, "Pull request sandboxes".

Its tables are ours: `apps/server/src/auth/schema.ts`, migrated like every other
table. Each export name there is the `modelName` in `Auth.ts` (plural, no
abbreviations), each property name the Better Auth field it stores. Better Auth's
Drizzle adapter awaits Drizzle's builders as promises, so it gets its own node-postgres
pool and Drizzle instance on the same database, not the Effect one.

After upgrading Better Auth or changing its plugins, generate its schema with a
throwaway config that has the same options (`export const auth = betterAuth({...})`
with `drizzleAdapter(drizzle.mock(), { provider: "pg" })`), compare and carry the changes
into `auth/schema.ts` by hand (keep `timestamp with time zone` and our column names),
delete the throwaway file, then run `db:generate`:

```sh
bunx auth@<better-auth version> generate --config <throwaway>.ts --output /tmp/auth-schema.ts --yes
```

Before its first database call Better Auth compares `auth/schema.ts` with its options; on a
mismatch its requests fail with a `SchemaMismatchError` that lists the differences.

## Secrets

sbx's own variables, for every stage, live in Infisical Cloud's **configuration project**
(`dev`, `staging`, `prod`; `.infisical.json` names it), and the server's folders per organization
in its **secret store project**, which only the server's identity reaches; the layout and the
deploy job's OIDC trust are in `deploy/cloudflare/README.md`, "Variables and secrets".
`bun run dev` and `bun run infra:up` read the `dev` environment with Infisical's CLI
(`scripts/configuration.ts`), the shell winning over it and it over `apps/server/.env`. Without the
CLI or a login to the project, they use `apps/server/.env` and the local Infisical alone.

Secret values live in Infisical, never in Postgres. When `SBX_INFISICAL_URL` is local,
`bun run infra:up` starts Infisical in Compose (`deploy/compose.yaml`) and sets up a fresh one without a person, through its bootstrap API
(`scripts/infisical-bootstrap.ts`): the instance admin, an organization `sbx`, the project
`sbx` (slug `sbx-secrets`) with one environment `production`, and the machine identity
`sbx-server` (Universal Auth, role `member` in that project, no organization role). It
writes the server's credentials into `apps/server/.env` (`SBX_INFISICAL_URL`, `SBX_INFISICAL_CLIENT_ID`,
`SBX_INFISICAL_CLIENT_SECRET`, `SBX_INFISICAL_PROJECT_ID`, `SBX_INFISICAL_ENVIRONMENT`) and
the admin's login for Infisical's UI (and the admin identity's token) into
`deploy/infisical-admin.env` (mode 600, gitignored). Running it again keeps working
credentials; if `apps/server/.env` lost them, it issues new ones with the admin token. To start
Infisical over: `docker compose -f deploy/compose.yaml --env-file apps/server/.env down`, then
`docker volume rm sbx_infisical-postgres sbx_infisical-redis` and `bun run infra:up`.

The server reaches Infisical only through `SecretStore` (`apps/server/src/secret/SecretStore.ts`):
`get` (none when missing), `create`, `update`, `delete` (a missing secret succeeds),
`createFolder`, `listNames` and `check`, as the `sbx-server` identity in that one project and
environment. It calls Infisical with distilled's SDK (`@distilled.cloud/infisical`), which only
`secret/` and the Infisical service's client may import (`vite.config.ts`), and pipes every call through the call layer providers and
services use (`external/calls.ts`): a deadline, and one circuit, "Secret store", keyed by
`SBX_INFISICAL_URL`. A failure is an `InfisicalError` with its `failure` (`not-found`,
`unauthorized`, `rejected`, …), whether it is `retryable`, and Infisical's message, which
`SecretStore` passes on as is. sbx logs in once (Universal Auth), keeps the access token until a
minute before it expires, and passes it to each call as the SDK's `Credentials`. Each
organization's secrets are in its own folder, `/<organization id>` (`organizationSecretPath`), made
when the organization is (`Auth.ts`); a secret is named after the record it belongs to (a
connection's key is its connection id). Values are `Redacted` from `SecretStore` on (the SDK types
a secret's value as a plain string). Secrets are encrypted at rest by Infisical under its root key
(`ENCRYPTION_KEY` in `deploy/infisical.env`); a production install backs it with an external KMS
and reaches Infisical over HTTPS.

## Connection

The words for providers, connections and sandboxes are defined once, in
[docs/ontology.md](docs/ontology.md): **provider** (E2B, Boat, Daytona, Modal), **connection** (an
organization's link to one provider), **provider client** (the code that calls a provider) and
**external id** (the VM's id at the provider). Use them, and nothing on their _Avoid_ lists.

```
apps/server/src/connection/
  Connection.ts, ConnectionHandlers.ts, schema.ts   the feature: an organization's connections
  provider/
    ProviderClient.ts                               what every provider client offers
    ProviderError.ts                                what it fails with; providerCalls
    makeProviderClient.ts                           the registry: makeProviderClient(providerId, …)
    e2b/E2bClient.ts                                everything E2B-specific
    boat/BoatClient.ts                              everything Boat-specific
    daytona/DaytonaClient.ts                        everything Daytona-specific
    modal/ModalClient.ts                            everything Modal-specific
```

Each provider client is built on [distilled](https://github.com/alchemy-run/distilled)'s
Effect SDKs and implements `ProviderClient`: create, state, pause, resume, destroy,
`destroyLeaks` and `checkKey`, with plain ids and failures as a typed `ProviderError`. It
builds `providerCalls(providerId, context)` (the call layer it shares with services and the
secret store, `external/calls.ts`, bound to `ProviderError`) once with its credentials and the
HTTP client and pipes every operation through it, which provides that context, maps distilled's
error categories to `ProviderError` and gives the call a deadline. A provider's SDK is imported only
in its folder, and distilled's shared `core` only under `provider/`, `service/client/` and `external/` (`vite.config.ts`). Outside
its folder and the two registries (`provider/makeProviderClient.ts`, the contract's `Providers`),
no code, file name or comment names a vendor: `tools/vendor-checks` reads the sources and fails
otherwise, for providers, the secret store (only `secret/`) and mail (only `email/`).
Adding a provider is a folder, a case in `makeProviderClient.ts`, a literal and a migration row.
`resume` takes the operation id, as `create` does, and returns the id the provider sandbox runs under afterwards: the same one for a provider that
resumes in place, a new one for Modal, which can't pause in place (a pause is a memory snapshot and
the end of the sandbox; a resume restores the snapshot into a new sandbox), and the operation
records it like a create's. A provider whose key has several parts lists them in `providers.key_parts`; the web app shows one
input per part and joins them with `KEY_PART_SEPARATOR`, so it never names a provider.

Each organization adds its own **connections**, at most one per provider: `connections`
(`connection/schema.ts`) holds the `provider_id`, an optional `api_url` and `key_status`; the
API key itself is in the secret store, in the organization's folder and named after the
connection id, never in Postgres. `providers` lists the providers sbx can talk to (seeded by the
migration); `enabled` turns one off for everyone and `self_hostable` says whether a connection
to it may set an API URL (through the API; the web app doesn't offer one). The `Connection` service (`connection/Connection.ts`) lists, adds,
re-keys, checks and removes an organization's connections (`/api/connections`; Settings →
Connections in the web app), checks `connectionForNewSandbox` (the repository's, refused while
unavailable or without a base image) and hands out `clientFor(connectionId)`, cached for ten minutes; saving a
key asks the provider first and refuses one it rejects (`ConnectionKeyRejected`), so a wrong key
never replaces one that works. A connection with sandboxes on it can't be
removed.

Each connection has sbx's base image built on its provider: a row in `images` (`image/`), built by
the `ImageOperation` workflow, started when the key is accepted or from the connection form;
sandboxes start from it, and none starts on a connection before it is built (`BaseImageNotBuilt`).
A repository's **template** is its recipe built on the base image's steps with the repository
checked out, on the connection it runs on: another row in `images`, with its `repository_id`, built
by the same `ImageOperation` (started when the repository is connected or from its page). It records
the default branch's commit it read as it began (`images.built_commit`); a push to the default branch
records the repository's head (`default_branch_head`), and a template built from another commit is
behind until the nightly `Template.refreshBehindTemplates` or Refresh on its page catches it up.
A base image records the fingerprint of its steps (`baseImageBuild` in `repository/templateBuild.ts`)
in `images.built_fingerprint`; one built from other steps is behind (`baseImageBehind`) until the
nightly `Connection.rebuildBehindBaseImages`, Rebuild or `sbx connection build-image` builds it again.
A sandbox belongs to a repository and starts from its template, or from the base image with the
recipe's steps run first; the operation then runs `setup`, starts the recipe's processes and waits
for the ports they list, under process-compose in the VM (`SandboxStore.readSetup`,
`operation/processComposeConfigOf.ts`, the scripts in `operation/scripts/`, checked by ShellCheck in
`tools/shell-checks`). Its checkout is on `sandboxes.branch`, the default branch unless the create
named another; the template is built on the default branch, and `checkoutBranchCommandOf`
(`repository/templateBuild.ts`) moves a sandbox's checkout to its branch, or starts a branch GitHub
doesn't have from the default branch's newest commit.

Each sandbox stores its connection (`connection_id`) and the id of at most one VM at the provider
(`external_id`), labelled `sbx: <sandbox id>` there; a labelled VM the row doesn't point at is a
leak, and `destroyLeaks` removes it.

**Webhooks** (`webhook/`, `/api/webhooks`; the web app's screens come with the connection form) bring a
connection's events, at most one per connection (`webhooks.connection_id`). sbx registers one itself
where the provider's client offers `webhooks.registration` (E2B), and an operator registers it and
pastes the signing secret otherwise (Boat), which adds the webhook and can replace its secret later
(`replaceSigningSecret`); an automatic webhook's secret is sbx's own, so it is removed and added
again instead. The secret is in the secret store, named after the webhook
id. Registering and removing run in the `WebhookOperation` workflow, started with the row's change
in one transaction; the endpoint URL names the connection, so it is known before the webhook exists
and is how sbx finds what it registered at the provider. The diagram is in `docs/design.md`, "Webhooks".

A column that holds another table's id is named after that table in the singular, then `_id`
(`connection_id`, `created_by_user_id`), so the API's fields and parameters read the same;
`tools/schema-checks` fails otherwise (Better Auth's `inviter_id` is exempt).

**Provider events.** A provider's webhook reaches `POST /api/webhooks/connections/:connectionId/events`
(no session; the provider's signature authenticates it). `WebhookEvents.receiveEvent` hands the delivery and
the webhook's signing secret to `ProviderClient.webhooks.readEvent`, which checks it and translates
it into a `ProviderSandboxEvent`, with the sandbox id from our label or null when the payload has
no labels (the sandbox is then found by `external_id` on the connection); provider event names
live only in the client's folder. `Sandbox.receiveProviderEvent` checks that the sandbox
belongs to the connection and only stores it as a `SandboxObserve` job in the sandbox's
observation queue (keyed by the webhook and the event id; the hourly reconcile enqueues the same
job, keyed by its run, with no event id); the request is answered: 204 stored or not ours, 401
not verified (kept on the webhook, which the web app shows as failing), 500 not stored. The job calls `SandboxObserver.observeProviderSandbox`,
which reads the VM with `state()` and applies it to `SandboxMachine` as an `Observed` event, which
the machine turns into the pause, resume or missing VM it leads to (what the history records), or
into nothing. While an operation runs, it wakes
the operation's wait instead (`signalProvider`).
A provider without webhooks leaves `webhooks` none and is
polled. The diagram is in `docs/design.md`, "Provider events".

## Services

A **service** is an outside service where sbx makes a resource for each sandbox (a Neon branch); the words
are in [docs/ontology.md](docs/ontology.md), the design in `docs/design.md`, "Services per
sandbox". Each service has a **service client** (`service/client/<id>/`, on distilled's SDK, its SDK
imported only there): `check`, `detect` and `settingChoices` for an account's key, and `find`,
`create`, `status`, `credentials` and `delete` for a resource. A resource is named after its resource id, so
`find` finds what an earlier `create` started and `delete` refuses one sbx didn't name; everything
after `create` addresses a resource by its recorded **location**, never by the account's settings.
Every call goes through `serviceCalls` (`ServiceError.ts`), the call layer providers and the
secret store use too (`external/calls.ts`: distilled's errors as the caller's error class, a
deadline, one circuit per endpoint). The contract types each service's recipe options and outputs
(`ServiceRecipes` in `service/fields.ts`), so a client returns exactly its declared outputs and
takes its own options.
Adding a service is a folder, a case in `makeServiceClient.ts`, a literal with its recipe definition
and a migration row.

An organization's **service account** (`service_accounts`, at most one per service) keeps its key
in the secret store, named after the account id, and its settings (`settings` jsonb, by name) as
the `services` row describes them (`account_settings`: a "listed" setting is picked from what the
service answers with the key, a "fixed" one from its own list). `ServiceAccount`
(`/api/services`; Settings → Services) lists the offered services, `detect`s what a pasted key
reveals and lists a setting's choices with it (the key is used for that call only), and adds,
re-keys, checks and removes accounts; settings can't change once added.

Connections and service accounts share one **key lifecycle** (`secret/keys.ts`): check before
saving (`keyStatusBeforeSaving`: a refused key never replaces one that works), the row before the
key, a replacement marks the key unchecked first (`saveReplacedKey`), and one cached client per
record (`makeKeyedClients`) whose calls mark the key rejected when the provider or service says
unauthorized: the call layer runs `CallGuards.whenUnauthorized`, so no client wraps its methods.

Each sandbox's **service resources** (`service_resources`, one row each, its
`status` a member of `ServiceResourceRecord`; `sandbox_id` is RESTRICT, so a sandbox can't go
while it has any). A sandbox operation plans them with `servicePlan` (pure: keep, retry, reattach,
detach, forget, make; no recipe change deletes a resource) and starts one `ServiceResourceOperation`
per resource to make in the same transaction (`ServiceResourceStore.recordPlan`), then awaits them by
their rows before the app's first command; a refused resource, or a `${services.<name>.<output>}` with
no value, is the application's failure. Outputs reach the VM only as env for `setup` and the
processes, read once per operation and never journaled; secret ones are in the secret store, one
secret per resource. A person deletes or resets a resource at `/api/sandboxes/:sandboxId/resources`.

```
apps/server/src/external/calls.ts   externalCalls, makeCircuitBreaker, unavailableUntil
apps/server/src/secret/keys.ts      the key lifecycle shared by connections and service accounts
apps/server/src/service/
  schema.ts, ServiceAccount.ts, ServiceHandlers.ts   services, an organization's accounts
  ServiceResourceRecord.ts, servicePlan.ts            a resource's states; the plan, walked in tools/
  ServiceResourceOperation.ts, ServiceResourceStore.ts  the workflow's definition; what the sandbox
                                                      operation and the API share
  api/          ServiceResource.ts, ServiceResourceHandlers.ts   list, delete, reset
  operation/    ServiceResourceOperationSteps.ts, runServiceResourceOperation.ts
apps/server/src/service/client/
  ServiceClient.ts, ServiceError.ts   what every service client offers and fails with; serviceCalls
  makeServiceClient.ts                the registry
  neon/NeonClient.ts                  everything Neon-specific
  planetscale/PlanetScaleClient.ts    everything PlanetScale-specific
  tinybird/TinybirdClient.ts          everything Tinybird-specific (its HTTP API, no SDK)
  infisical/InfisicalClient.ts        everything Infisical-specific: a project per sandbox
```

## Coding agents

The words are in [docs/ontology.md](docs/ontology.md), "Coding agents", the design in
`docs/design.md`, "Coding agents". An **agent account** (`agent_accounts`, `agent/`) is one member's
account at a vendor whose runner hands sbx work (Amp's orb provider token); its key is in the secret
store, named after the account id, through `SecretStore`. A person lists, adds and removes their
own at `/api/agent-accounts`, Settings → Coding agents and `sbx agents`; nobody else sees them.

**The controllers container** (`apps/controllers/`, the `controllers` service in
`deploy/compose.yaml`) runs one vendor controller per account (`amp orb provider`). Its supervisor
asks `GET /api/agent-runners` every minute with `SBX_CONTROLLERS_KEY` (in `apps/server/.env`,
written by `bun run infra:up`) for ids and vendors. On each launch it gets the vendor token and
account-specific dispatch key from `POST /api/agent-runners/:agentAccountId/credentials`.
Only the supervisor needs the global key. It reports each controller's state to
`POST /api/agent-runners/reports`, which becomes the account's key status. A controller runs
`sbx-dispatch` for each of the vendor's jobs, which asks
`POST /api/agent-runners/:agentAccountId/jobs` (`AgentDispatch`). `SBX_CONTROLLERS_KEY` is required:
the server doesn't start without it. On Cloudflare each account runs in a Lite container of its own
instead: adding or removing an account enqueues `AgentControllerSync` with the row (and the hourly
`AgentControllerReconcile` one per active account), which the Operations workflow hands to the
account's `AgentController` Durable Object (`deploy/cloudflare/ingress/`) through `AgentControllers`
(`agent/AgentControllers.ts`). The object asks `AgentAccount.controllerToRun` whether it runs, on
each sync and every minute, and starts, restarts or destroys the container to match; a restart
sends SIGTERM first, and the supervisor lets its account's running jobs finish before it exits. That
supervisor runs only the account its env names (`SBX_AGENT_ACCOUNT_ID`, `SBX_AGENT_VENDOR_ID`),
holds only its dispatch key, with which it gets the vendor token and reports to
`POST /api/agent-runners/:agentAccountId/reports`, and reaches sbx at `http://sbx.internal`, which
the object intercepts to the Worker's private `RunnerApi` (`/api/agent-runners/*` only). Miniflare
binds the object but runs no container, so locally Compose runs the controllers. The design is in
`docs/design.md`, "Controllers on Cloudflare". Vendors are a registry like
providers: the contract's `AgentVendors`, `agent/runner/<vendor>/` in the server and
`controller/<vendor>/` in the container, checked by `tools/vendor-checks`.

**An agent session** (`agent_sessions`) is one of the vendor's sessions (an Amp orb) and its
sandbox. A job names its **session type**, `<owner>-<repository>` for each repository, which the
account lists (`sessionTypes`) for the person to add on the vendor's side. `AgentDispatch` answers
each job at once with `{ state, message }` and `sbx-dispatch` asks again until the job's end, so
every job is safe to repeat: a spawn creates the sandbox and the row in one transaction, as the
account's member (creator-only), or resumes it, and once it runs starts the vendor's runner through
`ProviderClient.exec` (`agent/scripts/start-runner.sh`: detached, its process group in
`~/.sbx/runner.pid`), the session's token only in that script's env, as a `Redacted` value, never in
a journal, a table, a log or a provider's arguments. Every pause of such a sandbox first stops that group (the operation's `StopRunner` step);
a delete deletes the sandbox, and the row with it. Each vendor's CLI is in sbx's base image
(`AgentRunner.installCommand`). The design is in `docs/design.md`, "Self-hosted runners".

## Billing

An organization pays a fixed fee for a plan (Free, Starter, Pro); every feature is on every plan,
and plans differ only in their limits (`PLAN_LIMITS` in `packages/contract/src/billing/fields.ts`).
Polar is the payment provider, and `apps/server/src/billing/` is its home: only it imports
`@distilled.cloud/polar` or names Polar (`vite.config.ts`, `tools/vendor-checks`). An organization
is a Polar customer whose external id is its id; its `subscriptions` row is written only from
Polar's customer state (`BillingPlan.syncSubscription`, run by the `BillingSync` job on a webhook
event and by the hourly reconcile), never from a checkout's redirect. Limits are checked inside
the transaction that starts a sandbox (`SandboxStore.insertSandbox`, `applyAction` for a resume or
restart) or adds a repository, with the organization's row locked (`AuthStore.lockOrganization`). Billing is never off: the
server doesn't start without `SBX_POLAR_ACCESS_TOKEN` and `SBX_POLAR_WEBHOOK_SECRET` (locally, a
Polar sandbox organization's, `SBX_POLAR_ENVIRONMENT=sandbox`). The design is in `docs/design.md`,
"Billing".

## Workflows

Work that talks to a provider runs in a Cloudflare Workflow, never inside a request, fed by our
own Postgres outbox (`apps/server/src/outbox/`). A request writes its row and enqueues the job
that follows in one transaction (`Outbox.withTransaction` around the write and
`Outbox.enqueue(<Job>, { queue, deduplicationKey, organizationId, payload })`); a webhook delivery
only enqueues. A job kind is an `OutboxJob` in its feature's root (`SandboxRunJob` in
`sandbox/messages.ts`, `WebhookOperationJob` in `webhook/WebhookOperation.ts`), naming its payload
schema and, where it has one, its Workflow instance id (a `SandboxRun`'s is its operation id). The
queue is the caller's decision: one job at a time runs per queue, in order (`sandbox:<id>` holds
`SandboxRun` and `SandboxDestroyLeaks`, so a cleanup takes an operation's turn;
`sandbox-observation:<id>` holds `SandboxObserve`, beside it, so an observation can wake a waiting
operation). Enqueuing the same kind and deduplication key in a queue twice stores one job.

After the commit, the request (or the step that enqueued) dispatches: `Outbox.claim` takes the
head of each queue, counts an attempt and starts that attempt's instance of the `Operations`
Workflow; the minute's Cron Trigger dispatches too, which delivers a claim whose instance never
started. Every write that starts, finishes or releases an attempt matches on
`(id, claimed_by, attempts)`, so an expired claim can't finish a newer one. A body that fails
(a step's defect after `STEP_RETRIES`) is released and claimed again after a backoff (30 s,
doubled, capped at 10 minutes); after `MAX_ATTEMPTS` (5) it is parked as a dead letter
(`run_job`) and its queue moves on. A person's retry enqueues the same job again. The diagram and
the constants are in `docs/design.md`, "Where jobs run".

A workflow is laid out by role:

- `<Name>Operation.ts` (or `messages.ts`): definitions only, no layers: the payload, its
  `OutboxJob`, the schemas its steps journal (`sandbox/operationFields.ts`).
- `operation/<Name>OperationSteps.ts`: the steps, as a service. It owns the journaled steps
  (`asStep`, `asProviderStep`, `asServiceStep` in `workflow/steps.ts`) with their names, timeouts
  and provider calls, and a method may compose several: waiting for a state journals reads around
  a `waitForProvider` (`workflow/signals.ts`), and destroying or parking a VM journals the destroy
  and the dead letter apart.
- `operation/run<Name>Operation.ts`: the body, an `Effect.fn` over the payload: control flow only,
  the order of the steps and the decisions between them. `workerJobs.ts` maps each job kind to
  its body; an event job (`SandboxObserve`, `BillingSync`, `GitHubApply`) is one step named after
  its kind.

A step's result is journaled with its schema and never holds a credential; a token is minted
inside the step that uses it. Step retries and timeouts come from `stepConfig` alone, the
runtime's own steps included. Recurring jobs are listed in `cron.ts` (UTC) and run as the steps of
the minute's `Maintenance` Workflow (`workerJobs.runMaintenance`).

The row is written before the provider is called, so every VM has a sandbox that points at it,
and every step must be safe to run again, because a crash replays the step that didn't finish:

- reads (`ReadOperationInProgress`, `ReadProviderSandboxState`, `WaitUntilRunning`, `WaitUntilPaused`)
  change nothing;
- creating a VM passes the operation id to the provider client: Boat creates once per key, E2B can
  start a second VM on a retry, so once the VM is recorded the operation destroys every other
  VM labelled with the sandbox (`DestroyLeaks`);
- pause and resume skip the provider call when the VM is already there (a provider client never
  waits for a state itself: the operation's wait does); a restart keeps the
  VM when it is still there, resuming it when it is paused (Boat's stop and its TTL both
  archive it, which reads as `paused`), and only replaces a VM that is gone or `failed`;
- recording an outcome goes through the machine: the same outcome twice changes nothing, and
  an operation that lost the sandbox gets `stale` and stops (a create first destroys the VM it
  made, by its id, and every VM labelled with the sandbox, retrying until it can, since only a
  delete takes over a create);
- destroying a VM that is gone succeeds, and a delete also destroys every VM labelled with the
  sandbox.

Every provider call has a deadline (a minute, three for create) and counts as a retryable
`timeout` after it, and goes through its provider endpoint's circuit breaker (Effect's
`CircuitBreaker`, its state in the server's memory, Effect's Redis store once there are several
runners; one circuit per provider endpoint, keyed by the provider, or by provider and API URL for a self-hosted install): five `unavailable` or `timeout` failures in a row open it, and
calls then fail at once as `circuit-open`; `unauthorized` doesn't count, and marks that
connection's key rejected. A step that meets an open circuit waits it out for up to ten minutes. A
provider failure marked `retryable` is tried again; any other failure is
recorded as `failed` (a delete keeps retrying with backoff). Where the connection's webhook is
registered, a wait is the Workflow's `waitForEvent` for three minutes, after which one read
decides; elsewhere it polls. The event's type names the operation, the target state and the VM
(`providerSignalType`), and the observer sends it to the instance running the sandbox's queue
(`Outbox.runningInstanceOf`, `signalProvider`). Waiting for a state fails at once
when the VM is gone or `failed`, and after three minutes when it is still `starting` or
`pausing`; a create then destroys the VM it made, so none is left running, and
stops pointing at it (`releasesProviderSandbox`). When that destroy still fails after ten minutes,
it becomes a **dead letter** (`dead-letter/`, `dead_letters`): parked for a person to retry or
dismiss under Settings → Dead letters, never retried on its own; a retry runs in the
`DeadLetterRetry` workflow (a VM), or in `ServiceResourceOperation` on the parked location (a resource).
A dead letter's target is a connection (a VM, by external id) or a
service account (a resource, by its recorded location), and a check pairs each action with its target. A
sandbox whose connection's key is gone records `failed`, except a
delete, whose job fails its attempts and is parked as a dead letter until the key is back. A delete records a failure only when its
message changes, so one that keeps failing the same way doesn't fill the history.

A replay decodes each step's journaled result with the step's current schema, so a change to a
step's name, success or error schema breaks an operation that is in flight while it deploys.
Before deploying such a change, let the operations in flight finish (no sandbox in a transient
state, no started job in `outbox`); renaming a step instead would orphan its result and run
its provider call again. The migration that added the outbox dropped Effect Cluster's
`cluster_*` tables without carrying their messages over.

## Skills in this repository

`.claude/skills/` holds the libraries' own guidance: `effect-ts`,
Infisical's (all of [infisical/ai-skills](https://github.com/infisical/ai-skills): `infisical-api`
for its REST API, `infisical-self-host`, `infisical-kms`, `infisical-access-control` and the rest),
and Better Auth's `better-auth-best-practices`, `better-auth-email-and-password`,
`better-auth-organization`, `better-auth-security`. Use the one for the library you touch.

For the web app's interface, `.claude/skills/` also holds Interface Craft's skills (installed from
`@interfacecraft/install`, a members' copy: keep the repository private): `interface-craft`
(Storyboard Animation, DialKit, DialKit Timeline, Design Critique) and `link-previews`. Use
`interface-craft` whenever you build or change a screen in `apps/web` or `packages/ui`: write
multi-stage animations as storyboards. Its guidance yields to the rules above (shadcn
components, theme colors only, no restyling in `apps/web`, no `useMemo`/`useCallback`).

## Verification: the upside-down pyramid

Every rule this codebase follows should be checked by the cheapest, most deterministic
layer that can check it. Higher layers are cheaper, faster and never forget; lower layers
are for what the ones above cannot express.

```
 most checks, cheapest, never forgets
╲‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾╱
 ╲  1. Structure  wrong states can't be written        ╱
  ╲  2. Static    typecheck and lint fail the build   ╱
   ╲  3. Proof    tests, models, the real app        ╱
    ╲  4. Prose   this file, docs, skills           ╱
     ╲  5. People review                           ╱
      ‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾
       fewest checks, most expensive, can miss
```

1. **Structure.** Make the wrong thing impossible to write: branded ids
   (`packages/contract/src/ids.ts`), literal unions and exhaustive matching for states,
   Effect Schema at every boundary, one package owning each dependency.
2. **Static analysis.** `tsc` in strict mode and oxlint with our own plugin
   (`tools/oxlint-plugin-sbx`) and Effect's own rules: `@effect/tsgo`'s `strict` preset,
   type-aware, spread into `vite.config.ts`. They run only through `effect-tsgo vp …` (as
   `bun run check` and `bun run lint` do), which loads Effect's patched oxlint; a plain `vp lint`
   or the editor's Oxc server skips them. Design boundaries live in `vite.config.ts` as import
   restrictions, for example only `apps/server/src/connection/provider/` may import a provider's SDK.
3. **Proof.** No frontend tests and no backend unit tests (`sbx/no-tests-outside-tooling`
   fails a test file anywhere but `tools/` and `e2e/`). Proof comes from:
   - **Models for anything with states or concurrency.** A state machine defined as data
     is checked by walking every reachable state against its invariants (the sandbox
     machine: `tools/sandbox-model`). Operation fencing, retries and idempotency get a
     formal model (Quint) checked in CI once the sandbox workflows are built.
   - **Driving the real app** through its CLI, HTTP API or web app, end to end, with
     evidence (`e2e/`, and the verify skill once there is an app to drive).
   - Tests of our own tooling (lint rules, models) so the checks themselves are right.
4. **Prose.** Only for judgment a check cannot make. Every line here is a candidate to
   move up.
5. **People.** Review is the last net, not the first.

## Turning corrections into checks

When a person or a review corrects something, or you catch yourself repeating an
instruction:

1. Ask which layer can catch it, starting from the top: a type, a lint rule, an import
   boundary, a model or an end-to-end check, and only then a sentence in this file.
2. Encode it there in the same change, and fix every existing violation.
3. A new lint rule is one file in `tools/oxlint-plugin-sbx/rules/`, a test next to it
   (`lintFixture` runs oxlint on a snippet), registered in `index.ts` and switched on in
   `vite.config.ts`. Its message says what to do instead, not only what is wrong.
   The editor's Oxc server keeps the plugin it loaded first and then rejects the whole
   config ("Rule … not found in plugin 'sbx'"), so after changing the plugin run
   "Oxc: Restart Server" in the editor.
4. Delete the prose the check replaced.

No ternaries (`eslint/no-ternary`): use `if` with an early return, `??` or a named helper.

Return early instead of nesting (`sbx/early-return`, `eslint/no-else-return`, `eslint/no-lonely-if`):
answer the simple case first and return, so a branch of several steps never sits inside another
branch that returns.

A promise becomes an Effect through `Effect.tryPromise` (`sbx/no-effect-promise`): map the
rejection to a typed error, or `Effect.orDie` it. Code that a Promise-based library calls back
(Better Auth's `sendMail`) runs Effects with the context captured when its layer was built
(`Effect.runPromiseWith(context)`), so logging and tracing reach them.

A fixed list of names is a type, not a `Set` or `Map` (`sbx/no-name-sets`, in `apps/` and
`packages/`): `Schema.Literals([...])` checked with `Schema.is`, and a name looked up in a typed
record is decoded with `Schema.Literals(Record.keys(record))` first.

No `unknown` in our code (`sbx/no-unknown`): name the type a value has, decode data from outside
with Effect Schema where it comes in, and check a shape with `Schema.is` or `Predicate`; `unknown`
stays only as a type argument a library's signature asks for (`Schedule.Schedule<unknown, E>`).

No `satisfies` (`sbx/no-satisfies`): the place that uses a value checks its type, or the
variable gets an annotation.

No type assertions (`sbx/no-type-assertions`, `as const` aside): decode data from outside
the program with Effect Schema, or let the type flow from where the value is made. A
Schema's type is derived from it (`type X = typeof X.Type`, `sbx/type-from-schema`), never
written again next to it. Data that crosses a boundary (HTTP, database rows, JSON, messages)
is a Schema; shapes that stay inside the code are plain types. Decode data from outside
(`Schema.decodeUnknown…`) and build a Schema's value in code with its `make` (it runs the
checks the type can't express); a field that has an obvious value gets it from
`Schema.withConstructorDefault`. Handlers return plain objects: HttpApi checks them against
the endpoint's Schema when it encodes the answer.

A function that returns an Effect is `Effect.fn("Name")(function* (…) {…})` (or
`Effect.fnUntraced`), never a function wrapping `Effect.gen` (`sbx/effect-fn-over-gen`).
`Effect.gen` builds one Effect value, such as the body of a layer.

Errors are `Schema.TaggedError` (`sbx/no-data-errors`), as in Effect's guide.

A union of `_tag` cases that stays inside the code is a `Data.TaggedEnum`, built with its constructors
and read with `$match` or `$is` (`sbx/tagged-enum-over-union`); one that crosses a boundary is a Schema.

Import and export names as they are (`sbx/no-import-rename`); if two names clash, rename one
where it is defined. Namespace imports (`import * as Schema`) are fine.

A library's own conventions win over our style. When one of our rules fights a library
(oxlint's `no-underscore-dangle` against Effect's `_tag`), configure the rule to allow it in
`vite.config.ts`; don't rename or wrap the library's idiom to get past it.

An Effect `Context.Service` key is the package name, the folder under `src` and the class
name (`"@sbx/server/auth/Auth"`); `sbx/service-key-matches-path` computes it from the file and
fails lint on anything else.

Suppressing a check needs a reason (`-- reason`, or text after `@ts-expect-error`);
`sbx/require-suppression-reason` enforces it.

## Conventions not yet checked by a tool

- No abbreviations in names: `repository`, `organization`, `configuration`,
  `pull_request_number`. `id` is the one exception. (Candidate lint rule.)
- No secret value in code, tests, logs, the database or tool output.
- Every action the web app offers also works through the `sbx` CLI and the HTTP API.
