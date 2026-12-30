# sbx on Cloudflare

One Worker runs sbx's server: the API, the SSH relay and previews, with Cloudflare Workflows for
its jobs and a Cron Trigger every minute. A small one in front of it serves the web app's files. Locally `bun run dev` runs the same bundle
in Miniflare (`dev.ts`); a deployment is defined with [Alchemy](https://alchemy.run) in
`alchemy.run.ts` and only runs from a person's machine (or, later, CI) with Cloudflare credentials.

| File                         | What it is                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `ingress/worker.ts`          | The Worker's entry: `fetch`, `scheduled`, and the `Operations` and `Maintenance` Workflows      |
| `ingress/webApp.ts`          | The small Worker on the app's host: the web app's files, and `/api` and `/health` to the server |
| `ingress/runtime.ts`         | The Worker's bindings, Workflows and WebSocket pairs, adapted to the server's interfaces        |
| `ingress/AgentController.ts` | The Durable Object that runs one agent account's controller in a container                      |
| `ingress/RunnerApi.ts`       | The private route a controller container reaches sbx by (`/api/agent-runners/*` only)           |
| `ingress/bindings.ts`        | Every variable the server reads, as variables and secrets; the one list of names                |
| `build.ts`                   | Bundles the entry into `dist/worker.mjs` with esbuild (one copy of `effect`, or it fails)       |
| `dev.ts`                     | Local development in Miniflare                                                                  |
| `stages.ts`                  | Each stage's hostnames and Hyperdrive configuration                                             |
| `alchemy.run.ts`             | The deployed resources                                                                          |

## What a deployment makes

| Resource                            | For staging (production in brackets)                                                                                                                 |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker `sbx-<stage>`                | `dist/worker.mjs` as built (`bundle: false`), `nodejs_compat`, no `workers.dev` URL                                                                  |
| Worker `sbx-<stage>-web-app`        | `ingress/webApp.ts`, bundled by Alchemy, with `apps/web/dist` as its assets; hands `/api/*` and `/health` to `sbx-<stage>` through a service binding |
| Workflows                           | `Operations` and `Maintenance`, bound as `OPERATIONS` and `MAINTENANCE`                                                                              |
| Durable Object                      | `AgentController`, bound as `AGENT_CONTROLLERS`, one object per agent account                                                                        |
| Container                           | `controllers`, built from `apps/controllers/Dockerfile`, started by `AgentController` (below)                                                        |
| Cron Trigger                        | `* * * * *`: dispatch and the minute's `Maintenance` Workflow                                                                                        |
| Hyperdrive                          | the stage's existing configuration, `staging-sbx` (`sbx`), found by name and bound as `HYPERDRIVE`                                                   |
| Custom domain                       | `staging.getsbx.com` (`app.getsbx.com`), zone `getsbx.com`; Cloudflare makes its DNS record and certificate                                          |
| App route                           | `staging.getsbx.com/*` (`app.getsbx.com/*`) routed to `sbx-<stage>-web-app`, which takes requests before the custom domain does                      |
| Route and DNS                       | `*.sbxstaging.uk/*` (`*.onsbx.dev/*`) routed to the Worker, and a proxied wildcard record (`AAAA 100::`) in that zone                                |
| Worker `sbx-<stage>-preview-domain` | assets only, on the preview domain's apex (`sbxstaging.uk`, `onsbx.dev`) as a custom domain: the abuse page and `/.well-known/security.txt`          |

The app's host has the server's Worker as its custom domain and `sbx-<stage>-web-app` on a route,
and a route goes first. The server's Worker is large and takes about half a second to load when it
isn't running; a page answered from the web app's Worker doesn't wait for that. A page runs no
Worker at all: the assets answer it, with `index.html` for the web app's routes. Files in `/assets`
do run it (`runWorkerFirst`): they are named after their content, so browsers keep them for good,
and one the build doesn't have answers 404.

On a preview host every path is the previewed app's, so every request there goes to the server. Its
Worker still has the web app's assets, so the app's host answers while a stage's first deployment
adds the route; once both stages have it, they can go.

The stage sets `BETTER_AUTH_URL` (`https://staging.getsbx.com`) and `SBX_PREVIEW_URL`
(`https://sbxstaging.uk`, from which the server makes `<label>.sbxstaging.uk`), so a
hostname is written once, in `stages.ts`. A custom domain takes no wildcard, hence the route.

**The preview certificate.** Each stage's previews are one level below the apex of a zone of its
own (`<label>.sbxstaging.uk`, `<label>.onsbx.dev`), which Universal SSL covers for free. Unlike
`.dev`, `.uk` isn't HTTPS-only in browsers, so `sbxstaging.uk` has Always Use HTTPS on. A stage
whose preview domain sits deeper (`<label>.staging.onsbx.dev`) gets an advanced certificate from the stack
(`Cloudflare.Ssl.CertificatePack`), which needs the paid Advanced Certificate Manager add-on on
the zone ($10 a month on Cloudflare's [pricing page](https://www.cloudflare.com/plans/network-cdn/)
as of December 2026); without it the deployment fails with `AdvancedCertificateManagerRequired`.
A domain costs about $12 a year, so each stage has one instead.

### The database, through Hyperdrive

The Hyperdrive configuration is made where the database is. Staging's, `staging-sbx`, points at
Neon's direct (not pooled) connection string, so sandboxes of sbx itself can get a Neon branch of
staging's data through sbx's Neon service. Production's, `sbx`, came from PlanetScale's Cloudflare
integration and points at PlanetScale Postgres in `aws-us-east-1`. The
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
| `CLOUDFLARE_ACCOUNT_ID` | The account that holds the `getsbx.com` zone and each stage's preview zone                      |
| `CLOUDFLARE_API_TOKEN`  | An API token with the permissions below                                                         |
| `SBX_DATABASE_URL`      | The Postgres origin, for running migrations only (`sslmode=require`); the stack doesn't read it |

Each stage's token, an account token made under Manage Account → Account API Tokens → Create Token:

| Scope                           | Permission                 | For                                                      |
| ------------------------------- | -------------------------- | -------------------------------------------------------- |
| Account                         | Workers Scripts: Edit      | the Worker, its assets, secrets, Cron Trigger, Workflows |
| Account                         | Hyperdrive: Edit           | finding the Hyperdrive configuration (Read would do)     |
| Account                         | Containers: Edit           | the controllers' container application and its image     |
| Account                         | Secrets Store: Edit        | Alchemy's state store keeps its token and key there      |
| Account                         | Account Settings: Read     | the account's `workers.dev` subdomain (the state store)  |
| Zone `getsbx.com`, preview zone | Zone: Read                 | finding the zones                                        |
| Zone `getsbx.com`, preview zone | Workers Routes: Edit       | the custom domain and the preview route                  |
| Preview zone (and `getsbx.com`) | DNS: Edit                  | the wildcard record (and the custom domain's record)     |
| Preview zone                    | SSL and Certificates: Edit | the advanced certificate                                 |

Each stage has a token of its own, whose zones are `getsbx.com` and that stage's preview zone (`sbxstaging.uk`, `onsbx.dev`) and no others, so
staging's token can't change production's previews.

Alchemy keeps its state in the account (`Cloudflare.state()`): the first deployment deploys a
Worker of its own, `alchemy-state-store`, with its token and encryption key in Secrets Store.

## Variables and secrets

Every variable lives in Infisical's organization `sbx-production`. Staging's are in sbx's project,
which `.infisical.json` names (`workspaceId`), one environment per use: `staging` holds every name
below, the Cloudflare account and token and `SBX_DATABASE_URL` included, and `dev` what
`bun run dev` reads. Production's are in a project of their own, `sbx-deploy-prod`
(`productionDeployProjectId`), environment `prod`, since on Infisical's Free plan a role reaches
every environment of its project. No deployment, CI job or person
keeps them in a `.env` file (locally, `apps/server/.env` holds only what `bun run infra:up`
generates for the machine's own Postgres).

`alchemy.run.ts` binds every name of `ingress/bindings.ts` that the deployment's environment
sets: `serverVariables` as plain text, `serverSecrets` as encrypted secrets. Alchemy reads them
from the shell, which `infisical run --env=<stage>` fills from the project; a name
that is unset then is unbound, so keep the environment complete. The server refuses to start
without the ones it needs, which `/health` shows after a deployment.

| Service     | Variables                                                                                                   | Secrets                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Postgres    |                                                                                                             | `SBX_DATABASE_URL` (migrations only, not bound)                                            |
| Sign-in     | `SBX_SIGN_UP_ALLOWLIST` (staging: the addresses that may sign up; unset in production)                      | `BETTER_AUTH_SECRET`                                                                       |
| Infisical   | `SBX_INFISICAL_URL`, `SBX_INFISICAL_PROJECT_ID`, `SBX_INFISICAL_ENVIRONMENT`                                | `SBX_INFISICAL_CLIENT_ID`, `SBX_INFISICAL_CLIENT_SECRET`                                   |
| Mail        | `SBX_MAIL_FROM`                                                                                             | `RESEND_API_KEY`                                                                           |
| Billing     | `SBX_POLAR_ENVIRONMENT` (`sandbox` for staging)                                                             | `SBX_POLAR_ACCESS_TOKEN`, `SBX_POLAR_WEBHOOK_SECRET`                                       |
| GitHub App  | `SBX_GITHUB_APP_SLUG`, `SBX_GITHUB_CLIENT_ID`                                                               | `SBX_GITHUB_CLIENT_SECRET`, `SBX_GITHUB_PRIVATE_KEY` (base64), `SBX_GITHUB_WEBHOOK_SECRET` |
| Tunnels     | `SBX_TUNNEL_ACCOUNT_ID`, `SBX_TUNNEL_ZONE_ID` (the preview zone), `SBX_TUNNEL_HOSTNAME_LIMIT` (default 150) | `SBX_TUNNEL_API_TOKEN` (`bun scripts/tunnel-token.ts <stage>` writes all but the limit)    |
| Controllers |                                                                                                             | `SBX_CONTROLLERS_KEY` (required; e.g. `openssl rand -base64 32`)                           |

`BETTER_AUTH_URL` and `SBX_PREVIEW_URL` come from the stage (the environment's `BETTER_AUTH_URL`
only tells the workflow where to check the deployment), and `SBX_API_URL` defaults to
`BETTER_AUTH_URL`. The GitHub App is optional, all its names together.

The server's secret store is another project, reached by an identity that is only Member of it and
has no organization role, so the server can't read the deployment's variables:

| Stage      | Secret store (`SBX_INFISICAL_PROJECT_ID`)           | Server's identity               | Deploy identity (OIDC)                   |
| ---------- | --------------------------------------------------- | ------------------------------- | ---------------------------------------- |
| staging    | `sbx-staging` in organization `sbx`, `dev`          | Member of `sbx-staging`         | `sbx-deploy-staging`, Viewer of `sbx`    |
| production | `sbx-prod` in organization `sbx-production`, `prod` | `sbx-server-prod`, Member of it | `sbx-deploy-prod`, Viewer of its project |

Staging's secret store stays in the organization `sbx`, which sbx's own sandboxes reach; nothing
of production's is there.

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

## Deploying by hand

From the repository root, with Bun, Node 24 and Infisical's CLI logged in (`infisical login`).
`plan` and `deploy` take the stage; without one Alchemy picks `live_<user>`, which the stack
refuses. For staging:

```sh
bun install --frozen-lockfile
bun run --filter @sbx/cloudflare check          # typecheck and build; needs no credentials
infisical run --env=staging -- bun run --filter @sbx/cloudflare plan --stage staging   # nothing applied
# migrations, against the origin itself (they don't go through Hyperdrive)
(cd apps/server && infisical run --env=staging -- bun --no-env-file src/database/initialize.ts)
infisical run --env=staging -- bun run --filter @sbx/cloudflare deploy --stage staging  # asks before applying
```

For production, read `sbx-deploy-prod` instead: `infisical run --projectId=<productionDeployProjectId> --env=prod -- …`
with `--stage production`. Production normally deploys from GitHub Actions, below.

`plan` and `deploy` build the Worker and the web app first. Afterwards
`https://staging.getsbx.com/health` (`https://app.getsbx.com/health`) answers `{"status":"ok","database":"ok"}`,
`/api/auth/ok` answers 200 and `/sign-in` shows the web app. A deployment while jobs are in flight
follows `docs/design.md`, "Deploying while jobs are in flight".

## The stage's GitHub App

Each stage has a GitHub App of its own, since an App has one webhook URL and one callback URL.
Register it from the repository root; GitHub asks you to confirm, and the App's credentials go into
`deploy/cloudflare/.env` (gitignored). Import that file into the stage's environment of the
Infisical project (the environment's Import .env), then delete it:

```sh
bun run github:app --name sbx-staging --url https://staging.getsbx.com --environment-file deploy/cloudflare/.env
```

Production's App is `sbx`, owned by the organization `sbxhq`, with `--url https://app.getsbx.com`;
its file goes into `sbx-deploy-prod`'s `prod` environment.

## GitHub Actions

`.github/workflows/check.yml` deploys staging on every push to `main` once `check` passes; pull
requests only run checks. The `deploy-staging` job migrates the database, runs `bun run deploy --stage staging --yes`
and checks `/health`, `/api/auth/ok` and `/sign-in`. It deploys only while its revision is still
`main`'s head, so a slow check on an older commit never deploys over a newer one, and one deployment
runs at a time. To retry, re-run the workflow on the current head; to roll back, revert on `main`.

The job reads staging's variables from the project's `staging` environment with Infisical's
action, logging in through GitHub's OIDC token as the identity `.infisical.json` names
(`stagingDeployIdentityId`), so the repository's environment `staging` holds nothing.

Production deploys a tag: `app-v<version>` on a commit of `main` that staging already runs, with
`git tag app-v0.1.0 <commit> && git push origin app-v0.1.0`, which starts
`.github/workflows/deploy-production.yml`. The repository's `production` environment only takes
`app-v*` tags and waits for the owner to approve the deployment in GitHub, and the job refuses a commit whose `check` and
`deploy-staging` didn't succeed. It runs the same steps as staging with `--stage production`,
reading `sbx-deploy-prod`'s `prod` environment as `productionDeployIdentityId`. A deploy makes no
GitHub release, so it never becomes the repository's Latest release (`release-cli` publishes one
only for a `cli-v*` tag). To roll back, push a
new tag on an older commit of `main`, or revert on `main` and tag the revert once staging took it.

Each deploy identity trusts only its own environment of `sbxhq/sbx`, by GitHub's immutable
subject (`repo:<owner>@<id>/<repo>@<id>:environment:<name>`).

## The landing page

`apps/site` is the static landing page on `getsbx.com` and `www.getsbx.com`: a Worker of its own,
`sbx-site`, with only assets, outside this stack. Its links point at the app on
`app.getsbx.com` (`apps/site/src/links.ts`). `vp build` renders each page's React tree into its
HTML and writes `sitemap.xml` (`apps/site/vite.config.ts`, `src/prerender.tsx`), so search and AI
crawlers that run no JavaScript read the whole page; a component reads `window` only in an effect
or a `useSyncExternalStore` with a server snapshot. The app's pages are `noindex`.

Cloudflare's Workers Builds deploys it: `sbx-site` is connected to this repository in the
dashboard (Settings → Builds), and a push to `main` that changes `apps/site`, `packages/ui` or
`packages/contract` builds and deploys it, with no secret in GitHub or Infisical. Its settings live
there, not in the repository:

| Setting           | Value                                                 |
| ----------------- | ----------------------------------------------------- |
| Root directory    | `apps/site`                                           |
| Build command     | `bun install --frozen-lockfile && bun run build`      |
| Deploy command    | `npx wrangler deploy`                                 |
| Build watch paths | `apps/site/*`, `packages/ui/*`, `packages/contract/*` |
| Build variables   | `NODE_VERSION=24`, `BUN_VERSION` as in `package.json` |

To deploy by hand, from a machine signed in to Cloudflare with access to the `getsbx.com` zone
(Wrangler attaches both custom domains):

```sh
bun run --filter @sbx/site deploy
```

## Later

- **Public Suffix List for `onsbx.dev`.** Each `<label>.onsbx.dev` is a different
  person's app, but browsers treat them as one site until the preview domain is on the
  [Public Suffix List](https://publicsuffix.org/): a preview could set a cookie for
  `onsbx.dev` that every other preview receives. The entry would be `onsbx.dev` itself. sbx's own cookie is host-only and on `getsbx.com`, so this
  doesn't reach sign-in. The preview proxy strips `Domain` from the cookies an app's server sets,
  but a page's script can still set one through `document.cookie`. The list takes projects with
  2,000 to 3,000 users. Before submitting:
  - the registration runs more than two years past the pull request's date (Cloudflare Registrar
    renews up to ten years ahead), and stays more than one year ahead while listed;
  - `https://onsbx.dev/` is the abuse page and `/.well-known/security.txt` has a `Contact`
    (both from the `PreviewDomain` Worker above);
  - `abuse@onsbx.dev` and `security@onsbx.dev` deliver (RFC 2142), for example through
    Cloudflare Email Routing forwarding to the one contact address, and the pull request's
    `Submitted by` names one of them, since the list asks for a role address, not a person's;
  - the entry goes in the private section, sorted by the organization's name:

    ```
    // sbx : https://getsbx.com/
    // Submitted by Batuhan Cakir <security@onsbx.dev>
    onsbx.dev
    ```

  - after opening the pull request, add `TXT _psl.onsbx.dev` with its URL
    (`https://github.com/publicsuffix/list/pull/<number>`) and keep it for as long as the entry
    is listed; the template asks for `dig +short TXT _psl.onsbx.dev` in the description.

  The template also asks for the user count (actual or estimated), a description of sbx and of
  the submitter, and a statement that the entry works around no third party's limits. Staging's
  `sbxstaging.uk` isn't submitted: only sbx's own people use it.

- CI runs `check` and deploys staging (the GitHub Actions pull request).
