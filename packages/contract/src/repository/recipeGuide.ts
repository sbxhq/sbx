import * as SchemaAST from "effect/SchemaAST";

import { CLI_RELEASES_REPOSITORY } from "../account/cli.ts";
import { SBX_PORTS_IN_WORDS } from "../sandbox/vm.ts";
import { type ServiceId, ServiceRecipes, Services } from "../service/fields.ts";
import {
  DEFAULT_SANDBOX_SIZE,
  type RecipeFiles,
  recipeSettingsJsonSchema,
  SANDBOX_SIZES,
  SETUP_TIMEOUT_MINUTES,
} from "./recipe.ts";
import type { RepositoryDetails, RepositoryRecipe } from "./RepositoryApi.ts";

const sizeList = Object.entries(SANDBOX_SIZES)
  .map(
    ([size, { cpu, memoryMegabytes }]) => `\`${size}\` (${cpu} vCPU, ${memoryMegabytes / 1024} GB)`,
  )
  .join(", ");

const servicesSettingsUrl = (appOrigin: string) => `${appOrigin}/?settings=services`;

const cliSection = (appOrigin: string) => [
  "## Before you start: the sbx CLI",
  "",
  "Steps 2 and 4 run sbx's CLI, `sbx`.",
  "",
  `1. **Install or update it.** Where \`sbx\` is found, run \`sbx update\`: it replaces sbx with the newest release, or says it already is that one, and says what to do instead when sbx is a link or was built from a checkout. Where \`sbx\` isn't found, or doesn't know \`sbx update\` yet, install it. It is one file per platform, released on GitHub in ${CLI_RELEASES_REPOSITORY}; downloading it needs the GitHub CLI, signed in with access to that repository. On macOS or Linux:`,
  "",
  "   ```sh",
  "   os=$(uname -s | tr '[:upper:]' '[:lower:]')",
  '   arch=$(uname -m); case "$arch" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; esac',
  "   mkdir -p ~/.local/bin",
  `   gh release download --repo ${CLI_RELEASES_REPOSITORY} --pattern "sbx-$os-$arch" --output ~/.local/bin/sbx --clobber`,
  "   chmod +x ~/.local/bin/sbx",
  "   ```",
  "",
  "   `~/.local/bin` has to be on `PATH`. On Windows the file is `sbx-windows-x64.exe` (or `-arm64`).",
  "",
  "   Then check that `sbx recipe --help`, `sbx env --help` and `sbx service --help` each list their commands. An sbx that doesn't know one is older than this guide: put the release in its place with the commands above, after `rm` of a `sbx` that is a link (`ls -l $(command -v sbx)` shows one).",
  `2. **Sign in.** Run \`sbx whoami\`; when it names a person on ${appOrigin}, sbx is signed in and you can start. Otherwise \`sbx login ${appOrigin}\` prints a link and a code and waits. You can't approve it yourself: show the person the link and the code, ask them to approve it, and let the command finish. Where nobody can approve one, the person makes an API key under Settings → Account (${appOrigin}/?settings=account) and sets \`SBX_URL=${appOrigin}\` and \`SBX_API_KEY\` in your environment instead.`,
  "3. Run `sbx whoami` again; it names the person once you are signed in.",
  "",
];

const secretNote = (secret: boolean) => {
  if (secret) return " (secret)";
  return "";
};

const optionNote = (option: string, description: string | undefined) => {
  if (description === undefined) return `    - \`${option}\``;
  return `    - \`${option}\`: ${description}`;
};

const accountNote = (hasAccount: boolean) => {
  if (hasAccount) return "The organization has an account.";
  return "The organization has no account yet.";
};

const serviceEntry = (serviceId: ServiceId, hasAccount: boolean) => {
  const recipeDefinition = ServiceRecipes[serviceId];
  return [
    `- \`${serviceId}\`: ${recipeDefinition.description}. ${accountNote(hasAccount)}`,
    "  - Options under `with:`, each optional:",
    ...Object.entries(recipeDefinition.options.fields).map(([option, schema]) =>
      optionNote(option, SchemaAST.resolveDescription(schema.ast)),
    ),
    "  - Outputs:",
    ...Object.entries(recipeDefinition.outputs).map(
      ([output, { secret, description }]) =>
        `    - \`${output}\`: ${description}${secretNote(secret)}`,
    ),
  ].join("\n");
};

/** Shared by the prompt and `sbx service list`, so both describe the services alike. */
export const servicesGuideOf = (
  offeredServiceIds: ReadonlyArray<ServiceId>,
  accountServiceIds: ReadonlyArray<ServiceId>,
  appOrigin: string,
) =>
  [
    `Each service makes a resource of its own for every sandbox, such as a database branch, from the organization's account, before \`setup\` runs; its outputs reach the app through \`env\`. A sandbox whose recipe names a service the organization has no account for fails to start until a person adds one under Settings → Services (${servicesSettingsUrl(appOrigin)}).`,
    "",
    ...offeredServiceIds.map((serviceId) =>
      serviceEntry(serviceId, accountServiceIds.includes(serviceId)),
    ),
  ].join("\n");

// The example's database comes from a service the organization has where it can, since agents copy it.
const exampleServiceOf = (serviceIds: ReadonlyArray<ServiceId>) =>
  [...serviceIds, ...Object.values(Services)].find(
    (serviceId) => "url" in ServiceRecipes[serviceId].outputs,
  );

const exampleOf = (exampleServiceId: ServiceId | undefined) => {
  const dockerfile = ["```dockerfile", "FROM sbx", "RUN mise use --global node@22 pnpm@9", "```"];
  const processes = [
    "processes:",
    "  web:",
    "    run: pnpm dev",
    "    ports:",
    "      app: { port: 3000, health: / }",
  ];
  if (exampleServiceId === undefined) {
    return [
      "A Node app with pnpm, as an illustration of the shape, not a template to copy:",
      "",
      ...dockerfile,
      "",
      "```yaml",
      "prepare: pnpm install --frozen-lockfile",
      ...processes,
      "```",
    ];
  }
  return [
    `A Node app with pnpm whose database comes from the \`${exampleServiceId}\` service and is migrated by \`setup\`, as an illustration of the shape, not a template to copy:`,
    "",
    ...dockerfile,
    "",
    "```yaml",
    "prepare: pnpm install --frozen-lockfile",
    "setup: pnpm db:migrate",
    ...processes,
    "services:",
    "  db:",
    `    service: ${exampleServiceId}`,
    "env:",
    "  DATABASE_URL: ${services.db.url}",
    "```",
  ];
};

/**
 * What an agent needs beyond the repository: how sbx runs a recipe and every service it offers.
 * `serviceIds` are the organization's accounts; `appOrigin` is sbx's web app, for its settings link.
 */
export const recipeGuideOf = (serviceIds: ReadonlyArray<ServiceId>, appOrigin: string) =>
  [
    "## How sbx builds and runs a recipe",
    "",
    "A recipe is two files: `.sbx/Dockerfile` (what to install) and `.sbx/sbx.yaml` (how to prepare, set up and run the app).",
    "",
    "- A sandbox is a Linux VM from sbx's base image: Ubuntu 24.04 with git, curl, jq, unzip, xz-utils, build-essential, procps, sudo, the GitHub CLI, mise and process-compose. Nothing else is installed: no language runtimes, no databases, no Docker. Every command runs as the sandbox user `user` (home `/home/user`, sudo without a password) in a login shell (`bash -lc`).",
    "- sbx builds a template per repository: the base image, then the Dockerfile's steps, then the repository cloned into `/home/user/<repository name>` on its default branch, `mise install` in the checkout, then `prepare` in the checkout. A sandbox starts from the template, makes its service resources, checks out its own branch (keeping the ignored files `prepare` made, such as `node_modules/`), runs `setup`, starts the processes and waits until their ports answer.",
    "- A restart or a resume that lost the processes runs `setup` again in the same VM, so `prepare` and `setup` must be safe to run more than once.",
    "",
    "### .sbx/Dockerfile",
    "",
    "- The first line is `FROM sbx`. After it come only `RUN`, `ENV` and `WORKDIR`: no `COPY` or `ADD` (the repository is cloned after these steps), no heredocs, no escape directive. Continue a long line with `\\`.",
    "- `RUN` runs as `user`: install system packages with sudo, after updating the package lists, which the base image doesn't keep: `RUN sudo apt-get update && sudo apt-get install -y --no-install-recommends libvips-dev && sudo rm -rf /var/lib/apt/lists/*`.",
    "- Language runtimes and tools come from mise. Tools the repository pins in `mise.toml` or `.tool-versions` are installed by `mise install` in the checkout, with no step. A tool the repository names only elsewhere (`.nvmrc`, `.node-version`, `package.json`'s `engines` or `packageManager`, `.python-version`, `go.mod`, `rust-toolchain.toml`) is installed globally at that version: `RUN mise use --global node@22 pnpm@9`.",
    "- `ENV` sets a variable for the later steps and for every command in the sandbox. Every member of the organization can read the recipe, so no secrets.",
    "",
    "### .sbx/sbx.yaml",
    "",
    `- \`size\`: ${sizeList}; \`${DEFAULT_SANDBOX_SIZE}\` when left out.`,
    "- `prepare`: one shell command, run from the repository's root when the template is built. It installs dependencies and builds what needs no services (`pnpm install --frozen-lockfile`, `bundle install`, `cargo build`), and what it makes is in every sandbox. It runs without services, secrets or the processes.",
    `- \`setup\`: one shell command, run from the repository's root before the processes start, with \`env\`. It does what needs the services or the VM itself: migrations and seeds that are safe to repeat (\`db:migrate\`, never a reset). The processes aren't running yet, so something \`setup\` needs that runs in the VM is started by \`setup\` itself, not as a process. It runs on every sandbox's start and must finish within ${SETUP_TIMEOUT_MINUTES} minutes, or the start fails.`,
    "- `processes`: the long-running commands, by name, each a shell command or `run:` with the `ports` it listens on. process-compose runs each from the repository's root with `env`, in the foreground (no `&`, no daemon flags), and restarts one that crashes. Use the repository's own development commands.",
    `- \`ports\`: by name, each a port number or \`{ port, health, preview }\`. Every port must answer within \`health_timeout\` seconds (120 when left out): its \`health\` path with a success status, or else a connection. Each port is a preview at its own address, named after it (lowercase letters, digits and dashes, at most 36 characters); \`preview: false\` keeps a port that isn't for people (a cache, a queue) out of the previews. Ports ${SBX_PORTS_IN_WORDS} are sbx's. A preview reaches a port through sbx's relay in the sandbox, which asks for it as \`localhost:<port>\`, so a server bound to 127.0.0.1, or a dev server that checks \`Host\` (Vite's \`server.allowedHosts\`), answers it with no change. The app sees no \`X-Forwarded-Host\`: an absolute URL it builds from the request says \`http://localhost:<port>\`, and sbx turns a redirect there into the preview's address.`,
    "- `env`: values for `setup` and the processes. Write no secret value here; `${services.<name>.<output>}` in a value is that service's output, secret ones included, filled in inside the VM.",
    "- The repository's **environment variables** (`sbx env`, and the Environment Variables tab of its page in sbx) reach `setup` and the processes too, under `env`: the recipe's `env` wins over a variable of the same name. They hold what is the same in every sandbox but can't be in the recipe, such as a payment provider's test key. They never reach the Dockerfile or `prepare`, so no template holds one, and a sandbox gets a changed one when it next starts or restarts. A Secret one's value is never shown again; a Config one's members can read back.",
    "- `services`: by name, the services below that the app uses, each `service:` with its options under `with:`.",
    "- Any other key is refused.",
    "",
    "### Services",
    "",
    servicesGuideOf(Object.values(Services), serviceIds, appOrigin),
    "",
    "### An example",
    "",
    ...exampleOf(exampleServiceOf(serviceIds)),
    "",
    "### sbx.yaml's JSON Schema",
    "",
    "```json",
    JSON.stringify(recipeSettingsJsonSchema(), null, 2),
    "```",
  ].join("\n");

const savedRecipeSection = (recipeFiles: RecipeFiles) => [
  "## The recipe sbx has now",
  "",
  "Start from it where it is right; saving replaces it.",
  "",
  "```dockerfile",
  recipeFiles.dockerfile.trimEnd(),
  "```",
  "",
  "```yaml",
  recipeFiles.sbxYaml.trimEnd(),
  "```",
  "",
];

/** For a coding agent in a checkout: learn how the app runs, then write, check and save its recipe. */
export const recipePromptOf = (
  repositoryDetails: RepositoryDetails,
  repositoryRecipe: RepositoryRecipe,
  serviceIds: ReadonlyArray<ServiceId>,
  appOrigin: string,
) => {
  const fullName = `${repositoryDetails.owner}/${repositoryDetails.name}`;
  let savedRecipe: ReadonlyArray<string> = [];
  if (repositoryRecipe.updatedAt !== null) savedRecipe = savedRecipeSection(repositoryRecipe);
  return [
    `# Write the sbx recipe for ${fullName}`,
    "",
    `You are in a checkout of ${fullName}; if you aren't, stop and say so. sbx gives every branch and every coding agent a full copy of this app in a sandbox VM, and the recipe, \`.sbx/Dockerfile\` and \`.sbx/sbx.yaml\`, tells it how to build and run the app. Aim for a sandbox where the app runs the way its developers run it day to day: every part of it up, resources of its own (its own database branch, never a shared database), data to look at, and its ports answering. It should start fast, because what is the same for every branch is built once into the template.`,
    "",
    ...cliSection(appOrigin),
    "## 1. Learn how the app runs in development",
    "",
    "Work it out as a developer joining the project would, from the repository's own files: the README and contributing docs, the package manifests and lock files, tool version files, the dev command and everything it starts (scripts, task runners, Procfile, Compose files, dev proxies), example env files, migrations and seeds, and the CI workflows, which show what a test run needs. The README often leaves out what the dev scripts and manifests show, such as a native build or a container the dev command starts. Find:",
    "",
    "- the runtimes and tools at the versions the repository pins, and the system packages and native builds it needs;",
    "- the dev command, every process it starts, the port each listens on, and whether those ports are fixed;",
    "- every dependency outside the code: databases, analytics stores, caches, queues, containers the dev setup runs, outside APIs;",
    "- every setting the app reads, from the environment or from a file such as `.env.local`, and where each value comes from today;",
    "- how a developer gets data to look at: a seed, demo data, fixtures.",
    "",
    "A repository with no app to run, such as a library, still gets a recipe: a sandbox is where an agent works on it, so `prepare` installs and builds what its tests need, and the processes are what its developers run while working (a docs site, a playground), or none.",
    "",
    "## 2. Give each dependency a source",
    "",
    "- **A service below**, when one offers it, so each sandbox gets its own: a database comes from a service with the same engine, an analytics store from the service that hosts it. Its outputs reach the app through `env`, and `setup` brings the resource to the branch's schema (migrations, a schema deploy). Name the service even when the organization has no account for it yet; the person adds one before the first sandbox. `sbx service list` lists them as they are now, with the accounts the organization has.",
    "- **The VM**, for the rest: system packages in the Dockerfile and a process for each server. Containers the dev setup runs (a sync engine, a cloud emulator) need Docker, which the base image doesn't have: install it in the Dockerfile where it isn't there already, add `user` to the `docker` group, and run each container as a process that waits until `docker info` answers.",
    "- **The app's own development mode**, for outside accounts: where the app can run without one (its own sign-in instead of an OAuth provider, a local mail catcher), use that. ",
    `- **A repository variable**, for a credential only the person has and the app can't run without (a payment provider's test key, a development OAuth app's secret): every sandbox gets it in its env, and it never sits in the recipe. \`sbx env list ${fullName}\` shows the ones the repository has. Set one only with the person's go-ahead, and never print its value: \`sbx env import ${fullName} <file> --type secret\` for values the checkout already has (an \`.env.local\`; import a file that holds only the names the app needs), or leave it to the person, with \`sbx env set ${fullName} <NAME>\`, which reads the value from stdin. A value that isn't secret and is the same in every sandbox belongs in the recipe's \`env\` instead.`,
    "",
    "Every setting gets a value: a fixed development value in `env`, a service's output, a repository variable, or, for a secret the app only needs to be random and stable (a session secret, an encryption key), one `setup` generates once (`openssl rand`) into the file the app reads, so it survives a restart and never sits in the recipe.",
    "",
    "## 3. Write the recipe",
    "",
    "Put each step where it belongs, by the rules below:",
    "",
    "- `.sbx/Dockerfile`: system packages, and tools the repository doesn't pin in `mise.toml` or `.tool-versions`.",
    "- `prepare`: installs and builds that need no services, so every sandbox starts with them.",
    "- `setup`: what each sandbox needs, safe to run again: catching up installs and builds with its branch, writing the app's env file, migrations and schema deploys, a seed that is safe to repeat, and starting what it needs in the VM. Every sandbox waits for it, so data that is slow to make and the same for every branch, such as a large demo dataset, belongs on what a service's resources are made from, where they start with its data (each service below says so): `setup` makes it only where it is missing, and the report tells the person to load it there once.",
    "- `processes`: the dev servers and what runs beside them, each with its ports and a `health` path that answers only when that part works. Where the dev setup picks its ports itself, pin them, so the health checks and previews find them. Something that keeps sending demo data can be a process too.",
    "- `size`: a dev stack that runs containers or native builds needs `large`; one has run out of memory on `medium`.",
    "",
    "## 4. Check and save it",
    "",
    "1. Run `sbx recipe check` in the repository's root and fix every issue it lists, until it lists none.",
    `2. Run \`sbx recipe save ${fullName}\` to save the recipe in sbx.`,
    "",
    "sbx keeps the recipe you saved, so leave `.sbx/` uncommitted: whether the files also go into the repository is the person's choice.",
    "",
    `The recipe runs in sbx's VM, not on this machine, so don't try to run it here. Building the repository's template in sbx shows whether it builds, and a sandbox whether the app comes up: once a person has built it, \`sbx recipe template ${fullName} --log\` shows whether it built and what the build printed.`,
    "",
    "## 5. Report",
    "",
    `Give a table of the dependencies: each one, the file that shows it, and where it comes from in the recipe. Then say what you assumed, what you couldn't tell, what doesn't work without the person's own credentials, and what they still have to do, such as adding a service account under Settings → Services (${servicesSettingsUrl(appOrigin)}) or setting the repository variables you named, each with where its value comes from (${appOrigin}/repositories/${repositoryDetails.id}?tab=environment-variables).`,
    "",
    ...savedRecipe,
    recipeGuideOf(serviceIds, appOrigin),
  ].join("\n");
};
