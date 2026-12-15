# sbx on Cloudflare

One Worker runs sbx: the web app's files, the API, the SSH relay and previews, with Cloudflare
Workflows for its jobs and a Cron Trigger every minute. Locally `bun run dev` runs the same bundle
in Miniflare (`dev.ts`); a deployment is defined with [Alchemy](https://alchemy.run) in
`alchemy.run.ts` and only runs from a person's machine (or, later, CI) with Cloudflare credentials.

| File                         | What it is                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------ |
| `ingress/worker.ts`          | The Worker's entry: `fetch`, `scheduled`, and the `Operations` and `Maintenance` Workflows |
| `ingress/runtime.ts`         | The Worker's bindings, Workflows and WebSocket pairs, adapted to the server's interfaces   |
| `ingress/AgentController.ts` | The Durable Object that runs one agent account's controller in a container                 |
| `ingress/RunnerApi.ts`       | The private route a controller container reaches sbx by (`/api/agent-runners/*` only)      |
| `ingress/bindings.ts`        | Every variable the server reads, as variables and secrets; the one list of names           |
| `build.ts`                   | Bundles the entry into `dist/worker.mjs` with esbuild (one copy of `effect`, or it fails)  |
| `dev.ts`                     | Local development in Miniflare                                                             |
| `stages.ts`                  | Each stage's hostnames: the app's custom domain and the preview domain                     |
| `alchemy.run.ts`             | The deployed resources                                                                     |

## What a deployment makes

| Resource             | For staging                                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Worker `sbx-<stage>` | `dist/worker.mjs` as built (`bundle: false`), `nodejs_compat`, no `workers.dev` URL                                  |
| Static assets        | `apps/web/dist`, served for the app's host; `/api/*` and `/health` go to the server                                  |
| Workflows            | `Operations` and `Maintenance`, bound as `OPERATIONS` and `MAINTENANCE`                                              |
| Durable Object       | `AgentController`, bound as `AGENT_CONTROLLERS`, one object per agent account                                        |
| Container            | `controllers`, built from `apps/controllers/Dockerfile`, started by `AgentController` (below)                        |
| Cron Trigger         | `* * * * *`: dispatch and the minute's `Maintenance` Workflow                                                        |
| Hyperdrive           | the stage's existing configuration (`stages.ts`, staging: `sbx`), found by name and bound as `HYPERDRIVE`            |
| Custom domain        | `staging.getsbx.com` (zone `getsbx.com`); Cloudflare makes its DNS record and certificate                            |
| Route and DNS        | `*.onsbx.dev/*` routed to the Worker, and a proxied wildcard record `*.onsbx.dev` (`AAAA 100::`) in zone `onsbx.dev` |

Every request reaches the Worker first (`runWorkerFirst`), since every path of a preview host is
the previewed app's; `ingress/worker.ts` hands the app host's other paths to the assets, which
answer `index.html` for the web app's routes.

The stage sets `BETTER_AUTH_URL` (`https://staging.getsbx.com`) and `SBX_PREVIEW_URL`
(`https://onsbx.dev`, from which the server makes `<label>.onsbx.dev`), so a
hostname is written once, in `stages.ts`. A custom domain takes no wildcard, hence the route.

**The preview certificate.** Staging's previews are one level below the apex
(`<label>.onsbx.dev`), which Universal SSL covers for free. A stage whose preview domain sits
deeper (`<label>.staging.onsbx.dev`) gets an advanced certificate from the stack
(`Cloudflare.Ssl.CertificatePack`), which needs the paid Advanced Certificate Manager add-on on
the zone ($10 a month on Cloudflare's [pricing page](https://www.cloudflare.com/plans/network-cdn/)
as of December 2026); without it the deployment fails with `AdvancedCertificateManagerRequired`.
A future production stage on the same zone needs either that, or a preview domain of its own.

### The database, through Hyperdrive

The Hyperdrive configuration is made where the database is: staging's, `sbx`, came from
PlanetScale's Cloudflare integration and points at PlanetScale Postgres in `aws-us-east-1`. The
stack only looks it up by name (`Hyperdrive.Connection.lookup`), so the database's credentials
never pass through a deployment. In the Worker, `ingress/worker.ts` passes
`HYPERDRIVE.connectionString` to the server as `SBX_DATABASE_URL`.

Hyperdrive keeps a pool of connections to the origin near it, so each invocation's connection is
cheap. Cloudflare's docs say its pooler
[operates in transaction mode](https://developers.cloudflare.com/hyperdrive/concepts/how-hyperdrive-works/):
a connection goes back to the pool when a transaction ends, `SET` lasts a query or a transaction,
and session-level advisory locks aren't supported. sbx takes only transaction-level ones
(`pg_advisory_xact_lock`). The server itself opens a lazy client per invocation (an HTTP request, a
tick, a Workflow run) and closes it when the invocation ends (`InvocationDatabase`, see
`docs/design.md`, "Where jobs run"), so no connection outlives its invocation in either case.

The configuration keeps its own copy of the role's password: after resetting the role's password, set it on the configuration too (Hyperdrive → the configuration → Settings), or every query fails with `password authentication failed`. Query caching must be off on the configuration (Hyperdrive → the configuration → Caching): sessions, job claims and state transitions read what they just wrote; staging's is off. The
connection to the origin uses TLS (`sslmode=require`, the certificate checked against public CAs);
`verify-ca` and `verify-full` need a CA certificate uploaded to Cloudflare first. Migrations don't
go through Hyperdrive: run them against the origin before deploying (below).

## Credentials

| Name                    | What                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_ACCOUNT_ID` | The account that holds the `getsbx.com` and `onsbx.dev` zones                                   |
| `CLOUDFLARE_API_TOKEN`  | An API token with the permissions below                                                         |
| `SBX_DATABASE_URL`      | The Postgres origin, for running migrations only (`sslmode=require`); the stack doesn't read it |

The token, made under My Profile → API Tokens → Create Custom Token:

| Scope                               | Permission                 | For                                                      |
| ----------------------------------- | -------------------------- | -------------------------------------------------------- |
| Account                             | Workers Scripts: Edit      | the Worker, its assets, secrets, Cron Trigger, Workflows |
| Account                             | Hyperdrive: Edit           | finding the Hyperdrive configuration (Read would do)     |
| Account                             | Containers: Edit           | the controllers' container application and its image     |
| Account                             | Secrets Store: Edit        | Alchemy's state store keeps its token and key there      |
| Account                             | Account Settings: Read     | the account's `workers.dev` subdomain (the state store)  |
| Zone `getsbx.com`, `onsbx.dev`      | Zone: Read                 | finding the zones                                        |
| Zone `getsbx.com`, `onsbx.dev`      | Workers Routes: Edit       | the custom domain and the preview route                  |
| Zone `onsbx.dev` (and `getsbx.com`) | DNS: Edit                  | the wildcard record (and the custom domain's record)     |
| Zone `onsbx.dev`                    | SSL and Certificates: Edit | the advanced certificate                                 |

Alchemy keeps its state in the account (`Cloudflare.state()`): the first deployment deploys a
Worker of its own, `alchemy-state-store`, with its token and encryption key in Secrets Store.

## Variables and secrets

Every variable lives in Infisical Cloud, in two projects with the environments `dev`, `staging` and
`prod`, so no deployment, CI job or person keeps them in a `.env` file (locally,
`apps/server/.env` holds only what `bun run infra:up` generates for the machine's own Postgres):

| Project       | Holds                                                                                                                    | Read by                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| configuration | every name below, the Cloudflare account and token, `SBX_DATABASE_URL` and `BETTER_AUTH_URL`; `.infisical.json` names it | people (`infisical login`), the deploy job (OIDC, as `sbx-deploy-staging`), `bun run dev`    |
| secret store  | the server's folder per organization (`SecretStore`)                                                                     | only the server, as `sbx-server-<stage>`, whose credentials are in the configuration project |

The server's identity is in the secret store project alone, so a running Worker never reaches the
Cloudflare token. To the server, Infisical Cloud is only another `SBX_INFISICAL_URL`
(`https://app.infisical.com`) and project, environment and credentials.

```
configuration project (staging) ── OIDC: repo:sbxhq/sbx:environment:staging ──▶ deploy-staging job
  CLOUDFLARE_*, SBX_DATABASE_URL, BETTER_AUTH_*, …                                    │ bindings
  SBX_INFISICAL_* (sbx-server-staging) ──────────────────────────────────────▶ Worker sbx-staging
                                                                                       │ Universal Auth
secret store project (staging) ◀──────────────────────────────────────────────────────┘
  /<organization id>/…
```

On Infisical's Free plan a project role reaches every environment of its project, so an identity
of one stage could read another stage's values; environment-scoped roles need a paid plan.
Production gets projects of its own, or such roles, before it holds real values.

`alchemy.run.ts` binds every name of `ingress/bindings.ts` that the deployment's environment
sets: `serverVariables` as plain text, `serverSecrets` as encrypted secrets. Alchemy reads them
from the shell, which `infisical run --env=<stage>` fills from the configuration project; a name
that is unset then is unbound, so keep the environment complete. The server refuses to start
without the ones it needs, which `/health` shows after a deployment.

| Service     | Variables                                                                    | Secrets                                                                                    |
| ----------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Postgres    |                                                                              | `SBX_DATABASE_URL` (migrations only, not bound)                                            |
| Sign-in     |                                                                              | `BETTER_AUTH_SECRET`                                                                       |
| Infisical   | `SBX_INFISICAL_URL`, `SBX_INFISICAL_PROJECT_ID`, `SBX_INFISICAL_ENVIRONMENT` | `SBX_INFISICAL_CLIENT_ID`, `SBX_INFISICAL_CLIENT_SECRET`                                   |
| Mail        | `SBX_MAIL_FROM`                                                              | `RESEND_API_KEY`                                                                           |
| Billing     | `SBX_POLAR_ENVIRONMENT` (`sandbox` for staging)                              | `SBX_POLAR_ACCESS_TOKEN`, `SBX_POLAR_WEBHOOK_SECRET`                                       |
| GitHub App  | `SBX_GITHUB_APP_SLUG`, `SBX_GITHUB_CLIENT_ID`                                | `SBX_GITHUB_CLIENT_SECRET`, `SBX_GITHUB_PRIVATE_KEY` (base64), `SBX_GITHUB_WEBHOOK_SECRET` |
| Controllers |                                                                              | `SBX_CONTROLLERS_KEY` (required; e.g. `openssl rand -base64 32`)                           |

`BETTER_AUTH_URL` and `SBX_PREVIEW_URL` come from the stage, and `SBX_API_URL` defaults to
`BETTER_AUTH_URL`. The GitHub App is optional, all its names together. Give the server an
Infisical machine identity of its own, in the staging project and environment.

## Agent controllers

Each agent account's controller runs in a Lite container of its own, started by the
`AgentController` Durable Object of `sbx-<stage>` (one object per account, named after its id); the
design is in `docs/design.md`, "Controllers on Cloudflare". Adding or removing an account enqueues
a sync, and an hourly job enqueues one for every active account. The object asks the server whether
the account's controller runs, every minute while it does: it starts the container when none runs
or when the image or `SBX_CONTROLLERS_KEY` changed (asking the old one to stop with SIGTERM, which
lets its running jobs finish), and destroys it once the account is removed or
its member leaves. The container holds only its account's dispatch key, gets the vendor token from
sbx with it, and reaches sbx at `http://sbx.internal`, which the object routes to the Worker's
`RunnerApi` entrypoint (only `/api/agent-runners/*`). Each running container is billed as a Lite
instance.

A deployment builds `apps/controllers/Dockerfile` from the repository's root for `linux/amd64` and
pushes it to Cloudflare's registry, so the machine that deploys needs Docker. Miniflare binds the
Durable Object but runs no container: locally the Compose `controllers` service runs every account.

To check after a deployment:

1. `bunx wrangler containers list` (with the credentials above) shows the `AgentController` application and its image.
2. Add an account under Settings → Coding agents. Within a minute
   `bunx wrangler containers instances <application id>` lists one instance, and the account
   shows the state its controller reported (connected, or the vendor's refusal).
3. Remove the account. Its instance stops within a minute.

## Deploying staging

From the repository root, with Bun, Node 24 and Infisical's CLI logged in to the configuration
project (`infisical login`):

```sh
bun install --frozen-lockfile
bun run --filter @sbx/cloudflare check          # typecheck and build; needs no credentials
infisical run --env=staging -- bun run --filter @sbx/cloudflare plan   # nothing applied
# migrations, against the origin itself (they don't go through Hyperdrive)
(cd apps/server && infisical run --env=staging -- bun --no-env-file src/database/initialize.ts)
infisical run --env=staging -- bun run --filter @sbx/cloudflare deploy  # asks before applying
```

`plan` and `deploy` build the Worker and the web app first. Afterwards
`https://staging.getsbx.com/health` answers `{"status":"ok","database":"ok"}`,
`/api/auth/ok` answers 200 and `/sign-in` shows the web app. A deployment while jobs are in flight
follows `docs/design.md`, "Deploying while jobs are in flight".

## The stage's GitHub App

Each stage has a GitHub App of its own, since an App has one webhook URL and one callback URL.
Register it from the repository root; GitHub asks you to confirm, and the App's credentials go into
`deploy/cloudflare/.env` (gitignored). Import that file into the stage's environment of the
configuration project (the environment's Import .env), then delete it:

```sh
bun run github:app --name sbx-staging --url https://staging.getsbx.com --environment-file deploy/cloudflare/.env
```

## GitHub Actions

`.github/workflows/check.yml` deploys staging on every push to `main` once `check` passes; pull
requests only run checks. The `deploy-staging` job migrates the database, runs `bun run deploy --yes`
and checks `/health`, `/api/auth/ok` and `/sign-in`. It deploys only while its revision is still
`main`'s head, so a slow check on an older commit never deploys over a newer one, and one deployment
runs at a time. To retry, re-run the workflow on the current head; to roll back, revert on `main`.

The job reads staging's variables with Infisical's action, as the machine identity
`sbx-deploy-staging`, which trusts GitHub's OIDC token for `repo:sbxhq/sbx:environment:staging`
only: the repository's environment `staging`, restricted to `main`, holds nothing, and a pull
request's jobs can't log in. The identity is in the configuration project alone, as Viewer;
`.infisical.json` names it (`stagingDeployIdentityId`) next to the project.

## Later

- **Public Suffix List for `onsbx.dev`.** Each `<label>.onsbx.dev` is a different
  person's app, but browsers treat them as one site until the preview domain is on the
  [Public Suffix List](https://publicsuffix.org/): a preview could set a cookie for
  `onsbx.dev` that every other preview receives. The entry would be `onsbx.dev` itself. sbx's own cookie is host-only and on `getsbx.com`, so this
  doesn't reach sign-in. The preview proxy strips `Domain` from the cookies an app's server sets,
  but a page's script can still set one through `document.cookie`. The list takes projects with
  2,000 to 3,000 users and a domain with more than two years of registration left, an abuse page,
  `abuse@` and `security@` mailboxes and a `security.txt`; submitting it is a pull request to
  `publicsuffix/list` with a `_psl` TXT record on the domain.
- CI runs `check` and deploys staging (the GitHub Actions pull request).
