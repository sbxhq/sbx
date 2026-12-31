import * as Result from "effect/Result";

import { CLI_RELEASES_REPOSITORY } from "../account/cli.ts";
import { SBX_PORTS_IN_WORDS } from "../sandbox/vm.ts";
import { type ServiceId, ServiceRecipes, Services } from "../service/fields.ts";
import type { SettingChoice } from "../key/fields.ts";
import {
  openSettingsOf,
  openSettingsToList,
  settingsLeftOpen,
  settingsWithRecipe,
} from "../service/openSettings.ts";
import { recipeOptionsOf } from "../service/recipeOptionsOf.ts";
import type { ServiceAccountDetails } from "../service/ServiceApi.ts";
import {
  DEFAULT_SANDBOX_SIZE,
  type RecipeFiles,
  recipeServiceLocations,
  SANDBOX_SIZES,
  SETUP_TIMEOUT_MINUTES,
} from "./recipe.ts";
import type { RepositoryDetails, RepositoryRecipe } from "./RepositoryApi.ts";
import { fullNameOf } from "./fullNameOf.ts";

const sizeList = Object.entries(SANDBOX_SIZES)
  .map(
    ([size, { cpu, memoryMegabytes }]) => `\`${size}\` (${cpu} vCPU, ${memoryMegabytes / 1024} GB)`,
  )
  .join(", ");

const servicesSettingsUrl = (organizationUrl: string) => `${organizationUrl}/settings/services`;

const cliSection = (appOrigin: string) => [
  "## Before you start: the sbx CLI",
  "",
  "Steps 2, 3, 5 and 7 run sbx's CLI, `sbx`.",
  "",
  "1. **Install or update it.** Where `sbx` is found, run `sbx update`, unless you just did: it replaces sbx with the newest release, or says it already is that one. When it fails, for example without a connection, go on with the sbx you have. Where `sbx` isn't found or doesn't know `sbx update` yet, install it. On macOS or Linux:",
  "",
  "   ```sh",
  `   curl -fsSL ${appOrigin}/install.sh | sh`,
  "   ```",
  "",
  `   It installs sbx in \`~/.local/bin\`, which has to be on \`PATH\`. On Windows, download \`sbx-windows-x64.exe\` (or \`-arm64\`) from https://github.com/${CLI_RELEASES_REPOSITORY}/releases.`,
  "",
  "   Then check that `sbx recipe --help`, `sbx env --help` and `sbx service --help` each list their commands, and that `sbx feedback --help` shows its options. An sbx that doesn't know one is older than this guide: put the release in its place with the command above, after `rm` of a `sbx` that is a link (`ls -l $(command -v sbx)` shows one).",
  `2. **Sign in.** Run \`sbx whoami\`; when it names a person on ${appOrigin}, sbx is signed in and you can start. Otherwise \`sbx login ${appOrigin}\` prints a link and a code and waits. You can't approve it yourself: show the person the link and the code, ask them to approve it, and let the command finish.`,
  "3. Run `sbx whoami` again; it names the person once you are signed in.",
  "",
];

const secretNote = (secret: boolean) => {
  if (secret) return " (secret)";
  return "";
};

const optionNote = (option: string, required: boolean, description: string | undefined) => {
  let note = `    - \`${option}\``;
  if (required) note = `${note} (required)`;
  if (description === undefined) return note;
  return `${note}: ${description}`;
};

const optionsHeading = (requiredCount: number) => {
  if (requiredCount === 0) return "  - Options under `with:`, each optional:";
  return "  - Options under `with:`, which the service needs:";
};

/** What the guide needs of an organization's account: which service, and what it leaves open. */
export type GuideAccount = Pick<
  ServiceAccountDetails,
  "serviceId" | "settings" | "keyStatus" | "accountSettings"
> & {
  /** What the account's key reaches for the settings it leaves open, where it could be listed. */
  readonly choices: ReadonlyArray<{
    readonly setting: string;
    readonly choices: ReadonlyArray<SettingChoice>;
  }>;
};

/** More than this and the prompt names the command that lists them all. */
const LISTED_CHOICES = 30;

const choiceNote = ({ value, label }: SettingChoice) => {
  if (label === value) return `\`${value}\``;
  return `\`${value}\` (${label.replace(/\s+/gu, " ")})`;
};

const choicesNote = (serviceId: ServiceId, guideAccount: GuideAccount, setting: string) => {
  const command = `\`sbx service choices ${serviceId} ${setting}`;
  const dependsOn = openSettingsToList(guideAccount).find(
    (open) => open.setting === setting,
  )?.dependsOn;
  if (dependsOn !== undefined) {
    return `list them with ${command} --within ${dependsOn.setting}=<${dependsOn.setting}>\``;
  }
  const choices = guideAccount.choices.find((listed) => listed.setting === setting)?.choices ?? [];
  if (choices.length === 0) return `list them with ${command}\``;
  const listed = choices.slice(0, LISTED_CHOICES).map(choiceNote).join(", ");
  if (choices.length <= LISTED_CHOICES) return listed;
  return `${listed} and ${choices.length - LISTED_CHOICES} more, from ${command}\``;
};

const accountNote = (guideAccount: GuideAccount | undefined) => {
  if (guideAccount === undefined) return "Not connected.";
  return "Connected.";
};

/** The options the recipe has to name for this account, each with what it can be. */
const leftOpenLines = (serviceId: ServiceId, account: GuideAccount | undefined) => {
  if (account === undefined) return [];
  const leftOpen = settingsLeftOpen(serviceId, account.settings);
  if (leftOpen.length === 0) return [];
  return [
    "  - Name under `with:` (ask the person when you can't tell which the app uses):",
    ...leftOpen.map(
      ({ setting, option }) => `    - \`${option}\`: ${choicesNote(serviceId, account, setting)}`,
    ),
  ];
};

const serviceEntry = (serviceId: ServiceId, account: GuideAccount | undefined) => {
  const recipeDefinition = ServiceRecipes[serviceId];
  // Named above where the account leaves them open, and refused where it picked one.
  const accountOptions = Object.values(openSettingsOf(serviceId))
    .filter(({ overridesAccount }) => account !== undefined && overridesAccount !== true)
    .map(({ option }) => option);
  const options = recipeOptionsOf(serviceId).filter(
    ({ option }) => !accountOptions.includes(option),
  );
  const optionLines = options.map(({ option, required, description }) =>
    optionNote(option, required, description),
  );
  if (optionLines.length > 0) {
    optionLines.unshift(optionsHeading(options.filter(({ required }) => required).length));
  }
  return [
    `- \`${serviceId}\`: ${recipeDefinition.description}. ${accountNote(account)}`,
    ...leftOpenLines(serviceId, account),
    ...optionLines,
    "  - Outputs:",
    ...Object.entries(recipeDefinition.outputs).map(
      ([output, { secret, description }]) =>
        `    - \`${output}\`: ${description}${secretNote(secret)}`,
    ),
  ].join("\n");
};

/** What a recipe's service still needs before a sandbox can start; `connected` tells the two apart. */
export type RecipeServiceGap = { readonly connected: boolean; readonly message: string };

/**
 * What each service in a recipe still needs, as the accounts are now: a service is often connected
 * after the agent read the prompt, so the prompt couldn't name its projects.
 */
export const recipeServiceGapsOf = (
  sbxYaml: string,
  accounts: ReadonlyArray<GuideAccount>,
): ReadonlyArray<RecipeServiceGap> =>
  recipeServiceLocations(sbxYaml).flatMap(
    ({ name, serviceId, options }): ReadonlyArray<RecipeServiceGap> => {
      const account = accounts.find((each) => each.serviceId === serviceId);
      if (account === undefined) {
        let message = `services.${name}: ${serviceId} isn't connected.`;
        const [setting] = Object.keys(openSettingsOf(serviceId));
        if (setting !== undefined) {
          message = `${message} Once it is, \`sbx service list\` shows whether to name a ${setting}.`;
        }
        return [{ connected: false, message }];
      }
      const settings = settingsWithRecipe(serviceId, account.settings, options);
      if (Result.isSuccess(settings)) return [];
      const unnamed = settingsLeftOpen(serviceId, account.settings).filter(
        ({ option }) => options[option] === undefined,
      );
      if (unnamed.length === 0) {
        return [{ connected: true, message: `services.${name}: ${settings.failure.message}` }];
      }
      return unnamed.map(({ setting, option }) => ({
        connected: true,
        message: `services.${name}: name \`${option}\` under \`with:\`: ${choicesNote(serviceId, account, setting)}`,
      }));
    },
  );

/** What `sbx service list` prints, where the prompt sends the agent for every service's details. */
export const servicesGuideOf = (
  offeredServiceIds: ReadonlyArray<ServiceId>,
  accounts: ReadonlyArray<GuideAccount>,
  organizationUrl: string,
) =>
  [
    `Each service makes a resource of its own for every sandbox, such as a database branch, from the organization's account, before \`setup\` runs; its outputs reach the app through \`env\`. sbx refuses to start a sandbox whose recipe names a service the organization has no account for until a person adds one under Settings → Services (${servicesSettingsUrl(organizationUrl)}).`,
    "",
    ...offeredServiceIds.map((serviceId) =>
      serviceEntry(
        serviceId,
        accounts.find((account) => account.serviceId === serviceId),
      ),
    ),
  ].join("\n");

// The example's database comes from a service the organization has where it can, since agents copy it.
const exampleServiceOf = (accounts: ReadonlyArray<GuideAccount>) =>
  [...accounts.map(({ serviceId }) => serviceId), ...Object.values(Services)].find(
    (serviceId) =>
      ServiceRecipes[serviceId].kind === "database" && "url" in ServiceRecipes[serviceId].outputs,
  );

const exampleWithLines = (account: GuideAccount | undefined) => {
  if (account === undefined) return [];
  const leftOpen = settingsLeftOpen(account.serviceId, account.settings);
  if (leftOpen.length === 0) return [];
  return ["    with:", ...leftOpen.map(({ option }) => `      ${option}: <${option}>`)];
};

const exampleOf = (accounts: ReadonlyArray<GuideAccount>) => {
  const exampleServiceId = exampleServiceOf(accounts);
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
    ...exampleWithLines(accounts.find(({ serviceId }) => serviceId === exampleServiceId)),
    "env:",
    "  DATABASE_URL: ${services.db.url}",
    "  APP_URL: ${previews.app.url}",
    "```",
  ];
};

const serviceNames = (serviceIds: ReadonlyArray<ServiceId>) =>
  serviceIds.map((serviceId) => `\`${serviceId}\``).join(", ");

const connectedServicesNote = (accounts: ReadonlyArray<GuideAccount>) => {
  if (accounts.length === 0) return "The organization has no account for any of them yet.";
  return `The organization has an account for ${serviceNames(accounts.map(({ serviceId }) => serviceId))}.`;
};

const serviceNamesLines = (accounts: ReadonlyArray<GuideAccount>) => [
  `sbx offers ${serviceNames(Object.values(Services))}. ${connectedServicesNote(accounts)}`,
  "",
  "**Run `sbx service list` before step 2.** It prints what each one is, its options, its outputs and the projects or databases to name.",
];

/**
 * What an agent needs beyond the repository: how sbx runs a recipe, and which services it offers.
 * The services' details (`sbx service list`) and the JSON Schema (`sbx recipe schema`) are commands
 * of their own, because agents cut the middle out of a long output: Codex keeps 10,000 tokens and
 * Claude Code 30,000 characters. `accounts` are the organization's accounts.
 */
export const recipeGuideOf = (accounts: ReadonlyArray<GuideAccount>) =>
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
    "- Some providers' VMs already have Docker, where installing it again fails: `RUN command -v docker || (sudo apt-get update && sudo apt-get install -y --no-install-recommends docker.io)`.",
    "- Language runtimes and tools come from mise. Tools the repository pins in `mise.toml` or `.tool-versions` are installed by `mise install` in the checkout, with no step. A tool the repository names only elsewhere (`.nvmrc`, `.node-version`, `package.json`'s `engines` or `packageManager`, `.python-version`, `go.mod`, `rust-toolchain.toml`) is installed globally at that version: `RUN mise use --global node@22 pnpm@9`.",
    "- `ENV` sets a variable for the later steps and for every command in the sandbox. Every member of the organization can read the recipe, so no secrets.",
    "",
    "### .sbx/sbx.yaml",
    "",
    `- \`size\`: ${sizeList}; \`${DEFAULT_SANDBOX_SIZE}\` when left out.`,
    "- `prepare`: one shell command, run from the repository's root when the template is built. It installs dependencies and builds what needs no services (`pnpm install --frozen-lockfile`, `bundle install`, `cargo build`), and what it makes is in every sandbox. It runs without services, secrets or the processes.",
    `- \`setup\`: one shell command, run from the repository's root before the processes start, with \`env\`. It does what needs the services or the VM itself: migrations and seeds that are safe to repeat (\`db:migrate\`, never a reset). The processes aren't running yet, so something \`setup\` needs that runs in the VM is started by \`setup\` itself, not as a process. It runs on every sandbox's start and must finish within ${SETUP_TIMEOUT_MINUTES} minutes, or the start fails.`,
    "- `processes`: the long-running commands, by name, each a shell command or `run:` with the `ports` it listens on. process-compose runs each from the repository's root with `env`, in the foreground (no `&`, no daemon flags), and restarts one that crashes. Use the repository's own development commands.",
    `- \`ports\`: by name, each a port number or \`{ port, health, preview }\`. Every port must answer within \`health_timeout\` seconds (120 when left out): its \`health\` path with a success status, or else a connection. Each port is a preview at its own address, named after it (lowercase letters, digits and dashes, at most 36 characters); \`preview: false\` keeps a port that isn't for people (a cache, a queue) out of the previews. Ports ${SBX_PORTS_IN_WORDS} are sbx's. Servers listen on \`0.0.0.0\`; what else a preview needs of the app is under Previews, below.`,
    "- `env`: the app's environment: `setup` and the processes get it, and so does every shell in the sandbox (SSH sessions, editors' terminals, coding agents' commands), which read it from `~/.sbx/env`. Write no secret value here. sbx fills in these in a value, and refuses any other `${…}` when the recipe is saved: `${services.<name>.<output>}` (that service's output, secret ones included), `${previews.<port name>.url}` and `${previews.<port name>.host}` (the sandbox's address for a port that opens a preview: the app's own origin, an OAuth callback, allowed hosts), `${variables.<NAME>}` (a repository environment variable, below, inside a longer value), `${sandbox.id}` and `${sandbox.branch}`. sbx sets `SBX_PREVIEW_URL_<NAME>` to each preview's address itself (`SBX_PREVIEW_URL_WEB` for the port `web`), so an app that reads those names needs no line for them. Write `$${` for a literal `${`; a value is never run through a shell, so `${HOME}` or `${PORT:-3000}` is refused.",
    "- The repository's **environment variables** (`sbx env`, and the Environment Variables tab of its page in sbx) reach `setup`, the processes and every shell in the sandbox too, under `env`: the recipe's `env` wins over a variable of the same name, and `${variables.<NAME>}` puts one inside a longer value (`STRIPE_URL: https://${variables.STRIPE_KEY}@api.example.com`). They hold what is the same in every sandbox but can't be in the recipe, such as a payment provider's test key. They never reach the Dockerfile or `prepare`, so no template holds one, and a sandbox gets a changed one when it next starts or restarts. A Secret one's value is never shown again; a Config one's members can read back.",
    "- `services`: by name, the services the app uses, each `service:` with its options under `with:`, as `sbx service list` describes them.",
    "- Any other key is refused. `sbx recipe schema` prints the JSON Schema of the whole file, for a detail this guide leaves out.",
    "",
    "### Previews: what the app sees",
    "",
    "A preview reaches the app's port through the sandbox's provider, as a developer's browser reaches a dev server on another machine. A request arrives with:",
    "",
    "- `Host`: the provider's address for the port, which differs between sandboxes and providers. It is never the preview's address and never `localhost`.",
    "- `X-Forwarded-Host` and `X-Forwarded-Proto`: the preview's address and `https`.",
    "- `Origin` and `Sec-Fetch-*`: none on a request from the preview's own pages, whose `Referer` is the preview's URL; a request from another site, another preview of the same sandbox included, keeps its own.",
    "",
    "sbx turns a redirect to the provider's address into one to the preview's, and keeps the app's cookies on the preview's host. What that asks of the app:",
    "",
    "- **Listen on every address.** A server bound to `127.0.0.1` can't be reached on some providers: start it on `0.0.0.0` (`--host 0.0.0.0`, `HOST=0.0.0.0`, `-b 0.0.0.0`).",
    '- **Accept any `Host`.** A dev server that checks `Host` refuses the provider\'s: Vite (`server.allowedHosts: true`), webpack-dev-server (`allowedHosts: "all"`), Rails in development (`config.hosts.clear`), Django (`ALLOWED_HOSTS`).',
    "- **Know its own address.** An app that builds absolute URLs (links, emails, OAuth callbacks) takes them from a setting, set in `env` to `${previews.<port name>.url}`, or from `X-Forwarded-Host` where it trusts the proxy.",
    "- **Check origins against that address.** A library that compares `Origin` or `Referer` with its configured URL (Better Auth's `BETTER_AUTH_URL`, NextAuth's `NEXTAUTH_URL`) accepts the preview once that URL is the preview's. A part on another port is another origin: list its preview in the app's CORS or trusted origins.",
    "",
    "Most apps need only `env` for this. Where one needs a change in its code or config, make the change apply only in a sandbox, behind a setting the recipe's `env` sets, so nothing changes for anyone else. Commit it on a branch, push it, save the recipe, and, once every service it names has an account, start a sandbox on that branch to see the preview work: `sbx sandbox create <repository> --branch <branch> --wait` prints its previews' addresses once its app is up. The report names the branch and says that the recipe needs it merged.",
    "",
    "### Services",
    "",
    ...serviceNamesLines(accounts),
    "",
    "### An example",
    "",
    ...exampleOf(accounts),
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

/**
 * For a coding agent in a checkout: learn how the app runs, then write, check and save its recipe.
 * `organizationUrl` is the organization's pages in sbx's web app, `https://<app>/<slug>`.
 */
export const recipePromptOf = (
  repositoryDetails: RepositoryDetails,
  repositoryRecipe: RepositoryRecipe,
  accounts: ReadonlyArray<GuideAccount>,
  organizationUrl: string,
) => {
  const appOrigin = new URL(organizationUrl).origin;
  const fullName = fullNameOf(repositoryDetails);
  let savedRecipe: ReadonlyArray<string> = [];
  if (repositoryRecipe.updatedAt !== null) savedRecipe = savedRecipeSection(repositoryRecipe);
  return [
    `# Write the sbx recipe for ${fullName}`,
    "",
    `Work in a checkout of ${fullName}. If this folder isn't one, clone the repository into a new folder and work there; if you can't, stop and say so. Write the recipe from the repository and this guide, never from another folder's \`.sbx/\`. sbx sets up a sandbox VM with this app running for every branch and every coding agent, and the recipe, \`.sbx/Dockerfile\` and \`.sbx/sbx.yaml\`, tells it how to build and run the app. Aim for a sandbox where the app runs the way its developers run it day to day: every part of it up, resources of its own (its own database branch, never a shared database), data to look at, and its ports answering. It should start fast, because what is the same for every branch is built once into the template.`,
    "",
    "If your tool cut the middle out of this text, write it to a temporary file and read that in parts before you start.",
    "",
    "As you work, keep a list of every hiccup sbx gave you in `.sbx/hiccups.md`, one line each, as it happens: a rule in this guide that was unclear, missing or wrong, a command that failed or answered in a way you didn't expect, an issue `sbx recipe check` listed for a recipe you think was right, a service or tool sbx didn't offer and the app needed. Say what you did, what happened and what you expected. Leave out the repository's own problems and anything secret. sbx is new, and these tell its developers what to fix (step 7).",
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
    "- how a developer gets data to look at: a seed, demo data, fixtures;",
    "- every choice the repository leaves open: more than one way to run it (a Compose file and a native setup, a full stack and a light one), several apps or profiles, a dependency that can be one of several (Postgres or SQLite, one of three storage drivers).",
    "",
    "A repository with no app to run, such as a library, still gets a recipe: a sandbox is where an agent works on it, so `prepare` installs and builds what its tests need, and the processes are what its developers run while working (a docs site, a playground), or none.",
    "",
    "## 2. Ask which setup the person wants, where there are several",
    "",
    "Where the repository can be set up in more than one way, the person picks, not you. Ask before you write the recipe when their answer would change it:",
    "",
    "- **Variations of the app**: which of several apps or profiles a sandbox runs, or the full stack or a lighter one.",
    "- **Interchangeable dependencies**: which one, when the app supports several (Postgres or SQLite, S3 or local files).",
    "- **Several services for one dependency**: which one, when more than one fits it, such as two that offer the app's database engine. `sbx service list` shows them, and which the organization has an account for.",
    "",
    "Ask everything at once, after you have read the repository and before step 3. For each choice, list the options that would work, say in a line what each gives a sandbox and what it asks of the person (a service account to add, a larger size, a slower start), and recommend one: the one the repository's developers use day to day, and between services that fit equally well, one the organization has an account for. Then wait for the answer.",
    "",
    "Don't ask what the repository settles, what only one option can do, or what the person or the recipe sbx has now already chose. Where nobody can answer, such as in a run without a person, take the options you would recommend and name them in the report.",
    "",
    "## 3. Give each dependency a source",
    "",
    "- **A service from `sbx service list`**, when one offers it (the one picked in step 2, when several do), so each sandbox gets its own: a database comes from a service with the same engine, an analytics store from the service that hosts it. Its outputs reach the app through `env`, and `setup` brings the resource to the branch's schema (migrations, a schema deploy). Name the service even when the organization has no account for it yet; the person adds one before the first sandbox. Run `sbx service list` again once the person has connected one, and before the first sandbox.",
    "- **The VM**, for the rest: system packages in the Dockerfile and a process for each server. Containers the dev setup runs (a sync engine, a cloud emulator) need Docker, which the base image doesn't have: install it in the Dockerfile where it isn't there already, add `user` to the `docker` group, and run each container as a process that waits until `docker info` answers.",
    "- **The app's own development mode**, for outside accounts: where the app can run without one (its own sign-in instead of an OAuth provider, a local mail catcher), use that. ",
    `- **A repository environment variable**, for a credential from an outside account, which only the person has and the app can't run without (a payment provider's test key, a development OAuth app's secret): every sandbox gets it in its env, and it never sits in the recipe. \`sbx env list ${fullName}\` shows the ones the repository has. Copy a credential there only with the person's go-ahead, and never print its value: \`sbx env import ${fullName} <file> --type secret\` for values the checkout already has (an \`.env.local\`; import a file that holds only the names the app needs), or leave it to the person, with \`sbx env set ${fullName} <NAME>\`, which reads the value from stdin. A value that isn't secret and is the same in every sandbox belongs in the recipe's \`env\` instead. These credentials are the only values to ask the person for: a password or key that only this app checks is yours to make up, as below.`,
    "",
    "Every setting the app needs gets a value, unless its default already fits a sandbox: leave those out. The value is a fixed development value in `env`, a service's output, the sandbox's own address (`${previews.<port name>.url}`, for the app's origin and callbacks), a repository variable, or one you make up:",
    "",
    "- A secret the app only needs to be random and stable (a session secret, an encryption key): `setup` generates it once (`openssl rand`) into the file the app reads, so it survives a restart and never sits in the recipe.",
    `- A password a person signs in to the app with (its admin or root password): set it yourself, unless \`sbx env list ${fullName}\` shows it: \`openssl rand -hex 16 | sbx env set ${fullName} <NAME> --type config\`. It never passes through the chat, and the organization's members can read it on the repository's Environment Variables tab; the report says so.`,
    "",
    "## 4. Write the recipe",
    "",
    "Keep the recipe short: someone who knows the app should recognize how it starts. Where the recipe would work around how the app runs, make a small change to the app instead. A relay such as `socat` for a server that binds `127.0.0.1`, a proxy, a wrapper script or a config file rewritten in `setup` are all signs of it; a dev server that reads its host and port from the env, or Vite's `server.allowedHosts`, is one line. Look first for a setting the app already has. Otherwise put the change behind a setting that the recipe's `env` sets, on a branch, as the end of Previews below says. Where you can't push to the repository, keep the workaround and name the change in the report.",
    "",
    "Put each step where it belongs, by the rules below:",
    "",
    "- `.sbx/Dockerfile`: system packages, and tools the repository doesn't pin in `mise.toml` or `.tool-versions`.",
    "- `prepare`: installs and builds that need no services, so every sandbox starts with them.",
    "- `setup`: what each sandbox needs, safe to run again: catching up installs and builds with its branch, writing the app's env file, migrations and schema deploys, a seed that is safe to repeat, and starting what it needs in the VM. Every sandbox waits for it, so data that is slow to make and the same for every branch, such as a large demo dataset, belongs on what a service's resources are made from, where they start with its data (`sbx service list` says so for each service): `setup` makes it only where it is missing, and the report tells the person to load it there once.",
    "- `processes`: the dev servers and what runs beside them, each with its ports and a `health` path that answers only when that part works. A dev command that starts several servers is one process with all their ports. Where the dev setup picks its ports itself, pin them in the app, so the health checks and previews find them. Something that keeps sending demo data can be a process too.",
    "- `size`: a dev stack that runs containers or native builds needs `large`; one has run out of memory on `medium`.",
    "",
    "## 5. Check and save it",
    "",
    "1. Run `sbx recipe check` in the repository's root and fix every issue it lists, until it lists none.",
    `2. Run \`sbx recipe save ${fullName}\` to save the recipe in sbx. It lists what each service still needs.`,
    "",
    "sbx keeps the recipe you saved, so leave `.sbx/` uncommitted: whether the files also go into the repository is the person's choice.",
    "",
    `The recipe runs in sbx's VM, not on this machine, so don't try to run it here. \`sbx recipe build ${fullName} --wait\` builds the repository's template in sbx and returns once it is built, or fails with the error and the end of what the build printed; \`sbx recipe template ${fullName} --log\` shows more of it. A sandbox shows whether the app comes up. The recipe works once a sandbox's app is up, with its health checks passing. A template that built, services that are ready and preview addresses don't show that: sbx gives a sandbox its addresses before its app starts.`,
    "",
    `When you start a sandbox, use \`sbx sandbox create ${fullName} --wait\`. It returns when the app is up, or fails with the error and what to do about it, also when a start is stuck. Follow what it says:`,
    "",
    "- **The app failed**: the recipe or the app is wrong. Read the error, fix the cause, check and save the recipe, and restart the sandbox with `sbx sandbox restart <sandbox> --wait`. After a change to `.sbx/Dockerfile` or `prepare`, create a new sandbox instead.",
    "- **The sandbox failed, or is stuck**: that is sbx or its provider, so leave the recipe as it is and try again once.",
    "- **The same error twice**: stop, and give the person the error, what you tried and what you think it needs. Don't loop.",
    "",
    "## 6. Report",
    "",
    `Give a table of the dependencies: each one, the file that shows it, and where it comes from in the recipe. Then list every change you made to the repository for sandboxes (a host or origin check, an address it binds), each with the setting in \`env\` that turns it on and the branch it is on, which the recipe needs merged. Then list the setups there were to choose from, which one the recipe uses and who picked it, the person or you. Then say what you assumed, what you couldn't tell, what doesn't work without the person's own credentials, and what they still have to do, such as adding a service account under Settings → Services (${servicesSettingsUrl(organizationUrl)}) or setting the repository environment variables you named, each with where its value comes from (${organizationUrl}/repositories/${repositoryDetails.id}?tab=variables).`,
    "",
    "## 7. Offer your hiccups as feedback",
    "",
    `When \`.sbx/hiccups.md\` lists any, this is part of the work, not an extra. If you go on to start a sandbox, add what you meet there and do this after it, whether or not its app came up. Show the list to the person and ask whether to send it to sbx's team as feedback. Send it only once they say yes, and as they edited it: \`sbx feedback - -f type=recipe -f repository=${fullName} < .sbx/hiccups.md\`. Delete the file only once they have answered, sent or not.`,
    "",
    ...savedRecipe,
    recipeGuideOf(accounts),
  ].join("\n");
};
