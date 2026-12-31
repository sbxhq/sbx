<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner.png">
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/banner-light.png">
    <img alt="sbx. Turns any sandbox into your dev environment" src=".github/assets/banner.png" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://getsbx.com">Website</a> ·
  <a href="https://app.getsbx.com">Sign in</a> ·
  <a href="docs/design.md">Design</a> ·
  <a href="#quickstart">Quickstart</a>
</p>

sbx gives every branch and every coding agent its own sandbox: a VM with your app already
running, its own database and other services, and a preview link. You describe how the app runs
once, in a recipe in the repository, and sbx builds a template from it, starts each sandbox from that
template, and cleans up everything the sandbox made when it goes.

Sandboxes run on your own account at a compute provider, so you pick where the code runs and pay
for it there. People get in through the web app, the `sbx` CLI or SSH; agents get in the same way,
or run inside a sandbox as a self-hosted runner of their vendor.

## Features

- **The recipe.** Two files in `.sbx/`: a `Dockerfile` that says what to install, and `sbx.yaml`
  that says how to prepare, set up and run the app, which ports to wait for and which to preview.
  Your own coding agent can write it: `sbx recipe prompt` prints the instructions, and
  `sbx recipe check` checks the result.
- **A service resource per sandbox.** Name a service in the recipe and every sandbox gets its own
  resource there, such as a database branch, made before `setup` runs and deleted with the
  sandbox. Its outputs reach the app as environment variables. Services: Neon, PlanetScale,
  Supabase, Turso, Cloudflare D1, Cloudflare R2, Upstash, Tinybird, OpenSearch, Meilisearch,
  turbopuffer, Infisical, Doppler and OpenRouter.
- **Bring your own compute.** Connect your account at a provider and sandboxes run there: E2B,
  Daytona, Modal, Vercel, Boat, boxd, InstaBox, Superserve, Sprites, Sailboxes or Beam. Each
  connection gets sbx's base image built on it, and each repository a template.
- **Coding agents.** Amp, Claude, Cursor and Devin hand work to sbx through their self-hosted
  runners: each session gets a sandbox of its repository. Any other agent, or a person, works
  over SSH: `sbx ssh`, `sbx open` and `sbx ssh-config` reach a sandbox through sbx, waking it if
  it is paused.
- **Pull request previews.** Turn it on for a repository, for every pull request or only labelled
  ones, and each one gets a sandbox on its branch, a comment and a GitHub deployment with its
  preview link. A push from a member restarts it; closing the pull request deletes it.
- **Previews.** Every port a recipe marks for preview gets its own HTTPS address, open to anyone
  with the link or only to the team, signed in, as the repository chooses. A paused sandbox wakes
  on the first request.
- **The `sbx` CLI.** Everything the web app does for a day's work also works from a terminal:
  repositories, recipes, sandboxes, environment variables, services, connections and agents.

## Quickstart

### Hosted, at getsbx.com

1. Sign up at [getsbx.com](https://getsbx.com) and try Pro free for 7 days, no card needed.
2. Follow **Get started**: connect a provider with its API key, add a repository from GitHub, and
   copy the prompt it gives you into your coding agent in a checkout of that repository. The agent
   installs the CLI, writes the recipe, saves it and starts your first sandbox.
3. Or do it by hand with the CLI:

   ```sh
   curl -fsSL https://app.getsbx.com/install.sh | sh
   sbx login https://app.getsbx.com
   sbx recipe check
   sbx recipe save acme/web
   sbx sandbox create acme/web --branch my-feature --wait
   sbx ssh <sandbox>
   ```

A recipe for a Node app whose database is a Neon branch per sandbox:

```dockerfile
# .sbx/Dockerfile
FROM sbx
RUN mise use --global node@22 pnpm@9
```

```yaml
# .sbx/sbx.yaml
prepare: pnpm install --frozen-lockfile
setup: pnpm db:migrate
processes:
  web:
    run: pnpm dev
    ports:
      app: { port: 3000, health: / }
services:
  db:
    service: neon
env:
  DATABASE_URL: ${services.db.url}
  APP_URL: ${previews.app.url}
```

### Running sbx locally

You need [Bun](https://bun.sh), Node 24 (`.nvmrc`) and Docker.

```sh
bun install
bun run infra:up   # Postgres and a local Infisical in Docker; writes apps/server/.env and apps/web/.env
bun run dev        # migrates, then the server in Miniflare and the web app
```

The web app is on http://127.0.0.1:5173 and the API's health check on http://localhost:8080/health.
Run the CLI from the checkout with `bun apps/cli/src/main.ts <command>`, after
`sbx login http://127.0.0.1:5173`. Deploying your own sbx to Cloudflare is described in
[deploy/cloudflare/README.md](deploy/cloudflare/README.md).

## Architecture

sbx is TypeScript on [Effect](https://effect.website), running as a Cloudflare Worker with
Postgres. One typed HTTP API serves the web app, the CLI and agents alike.

```
 web app (React) ─┐
 sbx CLI ─────────┼─► Worker: Api (Effect HttpApi) ──► Postgres (Drizzle)
 agents, GitHub ──┘     │  writes a row and its job        │
                        ▼  in one transaction               ▼
                    outbox ──► Cloudflare Workflows ──► providers (VMs), services,
                               journaled, retried steps    secret store (Infisical), GitHub
```

| Path                | What it is                                                       |
| ------------------- | ---------------------------------------------------------------- |
| `apps/server`       | the API, the preview proxy and the outbox's jobs, by feature     |
| `apps/web`          | the web app: React 19, TanStack Router and Query, Tailwind 4     |
| `apps/cli`          | the `sbx` CLI                                                    |
| `apps/controllers`  | the coding agents' runner controllers and their supervisor       |
| `packages/contract` | the HTTP API's definition, shared by the server and every client |
| `packages/ui`       | shadcn/ui components and the theme                               |
| `packages/email`    | the emails sbx sends                                             |
| `deploy/`           | Docker Compose for local services, and the Cloudflare deployment |

[docs/design.md](docs/design.md) explains what sbx does and why each piece is shaped the way it
is, with a diagram for each. [docs/ontology.md](docs/ontology.md) defines the words.

## Documentation

- [Design](docs/design.md): how sbx works, piece by piece.
- [Ontology](docs/ontology.md): providers, connections, services, resources and the rest.
- [Deploying to Cloudflare](deploy/cloudflare/README.md): stages, variables and secrets.
- [AGENTS.md](AGENTS.md): how the code is laid out and the rules it follows.

## Contributing

Issues and pull requests are welcome. Read [AGENTS.md](AGENTS.md) first: it says where code goes
and how a change is verified. Run `bun run check` (format, lint, typecheck and tests) before you
open a pull request, and keep each pull request to one idea a reviewer can hold.

## Security

Please report a vulnerability privately through
[GitHub's security advisories](https://github.com/sbxhq/sbx/security/advisories/new), not in a
public issue.

## License

[MIT](LICENSE).
