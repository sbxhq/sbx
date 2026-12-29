# sbx — Ontology

The words sbx uses, each for one thing. Code, the API, the web app and the docs follow them;
_Avoid_ lists words that mean the same and aren't used. When a change introduces a term or
changes what one means, it changes this file too.

## Sandboxes

- **Sandbox** — Where an app runs for one branch or agent, as sbx records it: a
  `sandboxes` row and its state. It belongs to a repository and starts from its template, or, while none is built from the
  current recipe, from its connection's base image with the recipe run first. _Avoid:_ environment, box, instance.
- **External id** — The id of a sandbox's VM at its provider (`external_id`); at most one at
  a time, and the VM is labelled with the sandbox's id. _Avoid:_ provider sandbox id, VM id.
- **Operation** — One change to a sandbox that talks to its provider (create, pause, resume,
  restart, update, delete), run as a workflow and identified by its operation id.
- **Sandbox state** — Where a sandbox is in its machine (`SandboxMachine`): stable states and
  the transient states an operation holds.
- **Branch** — The git branch a sandbox checks out when it is created (`branch`): its
  repository's default branch unless the create names one.
- **Pull request sandbox** — A sandbox sbx keeps for an open pull request
  (`pull_request_number`): created, moved to each new head and deleted with it, its previews linked
  on the pull request. _Avoid:_ PR preview (a preview is one port), preview deployment.
- **Process** — A long-running command a recipe names (`processes`, and its `start` task), with the
  ports it listens on, started in the sandbox after `setup` and run there by process-compose. _Avoid:_ service (that word is for shared services).
- **Health check** — Waiting, inside the sandbox once it runs, until every process is running and
  every port they list answers (its health path with a success status, when it has one); it sets
  the application state.
- **Leak** — A VM at a provider labelled with a sandbox whose external id isn't its id, or a tunnel at
  Cloudflare named with a label no `tunnels` row has.
- **Preview** — A port of a sandbox's VM that the recipe names (`previews`) and sbx serves at its
  own address under the preview domain (`<name>-<id>`), waking the sandbox when it is paused.
  _Avoid:_ port URL, endpoint (for sbx's address; a provider's own address for a port is its port
  endpoint), tunnel (that is how a preview may reach the port).
- **Preview access** — Who may open a repository's previews (`preview_access`): `public`, anyone
  with the link (the default), or `organization`, its members, signed in. _Avoid:_ shared, visibility.
- **SSH host** — A sandbox as one `Host` entry in a person's `~/.ssh/config`
  (`<repository>-<branch>-<six characters of its id>.sbx`), written by `sbx ssh-config`, whose
  `ProxyCommand` reaches the sandbox through the SSH relay. _Avoid:_ machine, devbox, workspace.
- **SSH relay** — sbx's part of an SSH connection to a sandbox: it checks the person, wakes the
  sandbox, counts the use and passes the encrypted bytes to sshd in the VM without reading them.
  _Avoid:_ tunnel (that word is for previews' Cloudflare Tunnel), gateway (sbx doesn't end the SSH
  connection), connection on its own (that word is for providers).
- **Tunnel** — A running sandbox's Cloudflare Tunnel (`tunnels`), which its VM's connector dials out
  to and previews reach the app's ports through once it is up, at a hostname per previewed port named
  after its random `label`; its id at Cloudflare is its `cloudflare_tunnel_id`. _Avoid:_ external id
  (that is a VM's), relay.

## Repositories

- **Repository** — A GitHub repository the organization builds sandboxes for: owner, name,
  default branch, GitHub's id for it, the GitHub installation sbx reaches it through (none for a
  public repository no installation covers), and optionally the connection its sandboxes run on.
  One row in `repositories`. _Avoid:_ repo (in code), project, app.
- **Recipe** — How sbx builds and runs a repository: `.sbx/Dockerfile` (the image, from
  `FROM sbx` with `RUN`, `ENV`, `WORKDIR`) and `.sbx/sbx.yaml` (size, prepare, setup,
  processes and their ports, env). One per repository, in `recipes`, until the GitHub
  connector reads `.sbx/` from the repository. _Avoid:_ config, manifest, spec.
- **Prepare** — The recipe's command that readies the checkout without services (installs,
  builds): run when the repository's template is built, so every sandbox from it starts with the
  result, and in a sandbox that starts without one. `setup` runs after it, in every sandbox, with
  the services. _Avoid:_ install, build, prebuild (for the key).
- **Base image** — sbx's own starting point, `FROM sbx` in a recipe: Ubuntu 24.04 with git,
  curl, mise and the sandbox user `user`, written once as image steps (`BASE_IMAGE`).
  _Avoid:_ base template, golden image.
- **Image step** — One `RUN`, `ENV` or `WORKDIR` of an image, the same for every provider
  (`ImageStep`). _Avoid:_ layer, instruction (in code).
- **Recipe issue** — One problem in a recipe, with its file and line. A recipe with issues
  isn't saved.

## Connections

- **Provider** — A service that runs sandboxes' VMs: E2B, Boat, Daytona, Modal, Instabox, Superserve or Sprites. One row in `providers`,
  shared by every organization; `ProviderId` in code. Some are **self-hostable**: an
  organization can point its connection at its own install. _Avoid:_ runtime provider, provider
  type, vendor (in code), backend.
- **Connection** — An organization's link to one provider: its API key (in the secret store),
  its optional API URL and the key's status. One row in `connections`; at most one per
  organization and provider. A sandbox stores the connection it runs on (`connection_id`).
  _Avoid:_ runtime, integration, account, configuration.
- **API URL** — Where a self-hosted provider's API answers; empty means the provider's own
  service. _Avoid:_ domain, API base, address (in code).
- **Provider client** — The code that calls one provider's API with a connection's key
  (`ProviderClient`, one per provider in `connection/provider/<id>/`). _Avoid:_ adapter, driver,
  connector.
- **Key parts** — What a person enters as a provider's key, one labelled input per part
  (`providers.key_parts`). Most keys have one part; a key in several (Modal's token id and token
  secret) crosses the API as one key, its parts joined by `KEY_PART_SEPARATOR` (`:`), and its
  provider client splits it. _Avoid:_ credential fields, sub-keys.
- **Key status** — What the provider last said about a connection's key: `unchecked`,
  `accepted` or `rejected`.
- **Provider event** — What a provider's webhook says about one of its VMs, translated by its
  provider client into `{ eventId, sandboxId, externalId, state }`. A reason for sbx to read the
  VM, never the truth on its own. _Avoid:_ notification, callback, hook event.
- **Webhook** — A connection's subscription to its provider's events, at most one per connection:
  registered by sbx (`automatic`) or by the operator (`manual`), sent to its endpoint URL, which
  names its connection (`/api/webhooks/connections/<connection id>/events`).
- **Signing secret** — The secret a provider signs a webhook's deliveries with; kept in the secret
  store under the webhook's id. _Avoid:_ webhook key, webhook token.

## Coding agents

- **Harness** — An agent app or CLI that does coding work (Claude Code, Codex, Amp, OpenCode, T3
  Code). sbx knows none of them on the SSH path: the recipe installs one, and it signs in its own
  way. _Avoid:_ connector, extension, integration.
- **Self-hosted runner** — A vendor's way to hand its agent's sessions to machines someone else
  runs (Amp's orbs, Claude Code's self-hosted environments, Cursor's pools, Devin's outposts). sbx
  gives each session a sandbox.
  _Avoid:_ connector, BYOC.
- **Controller** — The vendor's long-running process that takes its runner's work for one agent
  account (`amp orb provider`), run in sbx's controllers container; Devin has none, so sbx runs its
  own (`sbx-devin-outposts`). _Avoid:_ orchestrator, daemon,
  host service (except when quoting a vendor).
- **Agent account** — An account at a vendor whose runner hands sbx work: its key (in the secret
  store) and its member, or none when it is the organization's (Claude's, Cursor's). One row in
  `agent_accounts`. _Avoid:_ provider (that word is for compute), connection, integration.
- **Agent session** — One of a vendor's sessions that sbx runs in a sandbox, such as an Amp orb:
  the vendor's id for it and its sandbox. One row in `agent_sessions`. _Avoid:_ orb (except for
  Amp's own), thread, task, job.
- **Session type** — The name a vendor's job gives for what kind of session it is, which tells sbx
  its repository: each repository's is `<owner>-<repository>`, added on the vendor's side (Amp's orb
  types). _Avoid:_ template, image (those are sbx's), orb type (except for Amp's own).
- **Creator-only sandbox** — A sandbox the relay lets only its creator into, so what they sign in
  to there stays theirs: every sandbox a person creates. Nobody can share one; a pull request's
  sandbox has no creator and lets in every member. _Avoid:_ private, personal sandbox.

## Services

- **Service** — An outside service where sbx makes a resource for each sandbox, such as Neon or
  PlanetScale, where the resource is a database branch. One row in `services`; `ServiceId` in code.
  _Avoid:_ package, catalog entry, add-on, integration.
- **Service account** — An organization's link to one service: its key (in the secret store) and
  its settings, such as the Neon project to branch from, or left open for each recipe to name. One row in `service_accounts`; at most one
  per organization and service. _Avoid:_ connection (that word is for providers), credentials,
  integration.
- **Service resource** — What sbx made at a service for one sandbox, such as its Neon branch:
  recorded before the service is called, kept until a person deletes it or its sandbox. One row in
  `service_resources`. A recipe that no longer names it **detaches** it: kept, and out of the app's
  env. _Avoid:_ attachment, instance, branch (in code), copy.
- **Location** — The ids that address a service resource at its service, recorded when it is made
  (Neon: project and branch). _Avoid:_ external id (for services), path.
- **Service client** — The code that calls one service's API with a service account's key
  (`ServiceClient`, one per service). _Avoid:_ package, provider (that word is for compute).

## Secrets

- **Secret store** — Where secret values live (Infisical), reached only through `SecretStore`.
  _Avoid:_ vault, KMS.
- **Repository variable** — Env that every sandbox of a repository gets without the recipe naming
  it, as a Vercel project's environment variables. Its value is in the secret store and its
  type says who reads it back: **Config** (members, on the page and the CLI) or **Secret** (nobody:
  never shown again). One row in `repository_variables`. _Avoid:_ secret (for the record),
  env var, setting.
- **Organization folder** — The secret store folder holding one organization's secrets,
  `/<organization id>`; each secret is named after the record it belongs to.

## GitHub

- **GitHub App** — sbx's App on GitHub, one per sbx installation (the managed one is public), set
  in server config: what sbx authenticates as, the permissions every token is bounded by, and where
  GitHub's webhooks go. _Avoid:_ integration, connector, OAuth app.
- **GitHub installation** — The GitHub App installed on one GitHub account, with all or some of
  its repositories. A repository records the one that reaches it (`github_installation_id`);
  organizations have no GitHub connection of their own. _Avoid:_ installation on its own (an sbx
  installation is a server), GitHub connection, Git namespace.
- **Linked GitHub account** — A person's GitHub account linked to sbx, by signing in with it or
  linking it from their account: a row of Better Auth's `accounts` holding their user token.
  _Avoid:_ login connection, GitHub identity.
- **Installation token** — An hour-long token the GitHub App mints for one installation, named to
  repositories and permissions; it acts as the App. _Avoid:_ app token, bot token.
- **User token** — A person's token through the GitHub App, eight hours long and refreshed by sbx;
  it acts as the person, with the App's badge. _Avoid:_ OAuth token, personal token (that is
  GitHub's personal access token, which sbx never asks for).
- **Sandbox credential** — What a sandbox's VM shows sbx to get a GitHub token for its git and `gh`:
  the sandbox id and an HMAC of it, written into the VM, never into an image. _Avoid:_ sandbox
  token, git token.
