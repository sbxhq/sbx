# Contributing to sbx

Thanks for helping. Issues and pull requests are both welcome.

## Before you start

- **A bug:** open an issue with what you ran, what you expected and what happened. Include the
  output of `sbx --version`.
- **A feature or a larger change:** open an issue first, so we can agree on the design before you
  write the code.
- **A vulnerability:** don't open an issue; see [SECURITY.md](SECURITY.md).

## Setting up

You need Bun, Node 24 (`.nvmrc`) and Docker.

```sh
bun install
bun run infra:up   # Postgres and a local Infisical, and writes apps/server/.env
bun run dev        # the server on http://localhost:8080 and the web app on http://127.0.0.1:5173
```

[AGENTS.md](AGENTS.md) is the guide for people and coding agents alike: where code goes, the
names we use and how a change is verified. [docs/design.md](docs/design.md) explains what sbx
does and why. Read both before adding a feature.

## Making a change

- **One idea per pull request**, complete enough to review on its own. A larger feature is a stack
  of such pull requests, split where the design has a seam.
- **Run `bun run check`** (format, lint, typecheck and tests) and make it pass.
  `bunx vp check --fix` fixes format and most lint.
- **Show it working** the way a person reaches it: the CLI, the API or the web app. Say what you
  verified, and what you didn't, in the pull request.
- **Changes to the web app:** add screenshots of each screen and state you touched, light and
  dark.
- **Changes to the architecture:** add a plain-text diagram to the pull request and to
  `docs/design.md`.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
