import * as Path from "node:path";

import { AgentVendorId, SANDBOX_HOME, SANDBOX_USER } from "@sbx/contract";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { agentRunnerOf } from "../../agent/runner/agentRunnerOf.ts";
import { shellQuote } from "./shell.ts";

/**
 * One step of an image, the same for every provider: what a recipe's `RUN`, `ENV` and `WORKDIR`
 * say. A provider that builds images turns them into its own build steps; one that can't replays
 * them in a running provider sandbox and saves it. `Run` names who runs it: sbx's base image sets
 * up the system as `root`, a recipe's steps run as the sandbox user.
 */
export const ImageStep = Schema.TaggedUnion({
  Run: { command: Schema.String, user: Schema.Literals(["root", SANDBOX_USER]) },
  Env: { name: Schema.String, value: Schema.String },
  Workdir: { path: Schema.String },
});
export type ImageStep = typeof ImageStep.Type;

/** The process-compose release a sandbox's processes run under. */
const PROCESS_COMPOSE_VERSION = "1.124.0";

/** The GitHub CLI release in every sandbox, run with the sandbox's token by `sbx-github`. */
const GH_VERSION = "2.106.1";

/** The websocat release that carries SSH connections from sbx's relay to sshd in the VM. */
const WEBSOCAT_VERSION = "1.14.2";

/** Its binaries' SHA-256, as GitHub lists them for the release. */
const WEBSOCAT_SHA256 = {
  amd64: "cd26f92cb507f620e2d54fe6e126f4dc191f3eee90f2b53bccf07eac0645ec84",
  arm64: "cdd6b0bee24c81c537cb9ef257b433625355e0bbe002235f8df1e70acbd2c1dd",
};

/** The Node.js release on every PATH, for the tools coding agents and their setup scripts install. */
const NODE_VERSION = "24.23.0";

/** Its tarballs' SHA-256, from the release's `SHASUMS256.txt`. */
const NODE_SHA256 = {
  x64: "2fc22187ff0f84142061112bb34fa8e1f5161172f0735b8aa98ba45917fa2369",
  arm64: "2887a787e600588c0bac69748f8544b5627aff1e6957634225e6f59940297d7b",
};

/** The Chrome for Testing release a coding agent drives headless to see the app it changed. */
const CHROME_VERSION = "159.0.8154.59";

/** Its zips' SHA-256; Google publishes none. */
const CHROME_SHA256 = {
  linux64: "90a50ae501264dcba9ebacf3986475a8ca4fc42c455d06e431da85bea4cca423",
  "linux-arm64": "fe56e982b4c76a71884a0ebc624ad8c0e47a8b64675bca90e588036adfac3fe9",
};

/** The agent-browser release coding agents drive Chrome with. */
const AGENT_BROWSER_VERSION = "0.45.0";

/** Its npm packages' SHA-512, as npm lists them: the CLI's, and each platform's binary. */
const AGENT_BROWSER_SHA512 = {
  cli: "97376d6d1c13b612f2ff6172c58056a6223bae0e821a88e8563ca6d543f9f615b07536031923b5dd7c3342212f61a227bc3b2d1e6342e54056eeb5e9eaf31730",
  x64: "dc4a7e043c451cb12a3c4970ffaf30d4e58936cfbfb9c43d46f278ecedb07aab1708bbe3883176a66561b5e5dc3206c7d21508dd02baf8b1b7ff6648b82da305",
  arm64:
    "0a9605b7741a2ad9caa32b605c7b7fa5d4233796520b5efd62b5d784b013106c4d8722607ee4b21c63eb02d7d227510a0c45b085c7fb2e6d729fb50a0624fc5d",
};

const asRoot = (command: string): ImageStep => ImageStep.cases.Run.make({ command, user: "root" });

/**
 * sbx's base image, `FROM sbx` in a recipe: Ubuntu 24.04 with git, curl, jq, mise, process-compose
 * (which runs a sandbox's processes), the GitHub CLI, OpenSSH's server and websocat (which the
 * `StartSsh` step starts), the CLIs that coding agents' runners need in an agent session's sandbox,
 * Node.js with npm and a headless Chrome, which agents expect of any machine, and the sandbox user.
 * Every step is safe to run again, so a provider that replays steps on its own Ubuntu 24.04 (where
 * the sandbox user already exists) gets the same result.
 */
export const BASE_IMAGE: { readonly from: string; readonly steps: ReadonlyArray<ImageStep> } = {
  /** What a provider that builds from images starts from. */
  from: "ubuntu:24.04",
  steps: [
    asRoot(
      [
        "apt-get update",
        "DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl git jq sudo build-essential procps unzip xz-utils",
        "rm -rf /var/lib/apt/lists/*",
      ].join(" && "),
    ),
    asRoot(
      [
        `(id -u ${SANDBOX_USER} >/dev/null 2>&1 || useradd --create-home --shell /bin/bash ${SANDBOX_USER})`,
        `echo '${SANDBOX_USER} ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/${SANDBOX_USER}`,
        `chmod 440 /etc/sudoers.d/${SANDBOX_USER}`,
        // Ubuntu's `.bash_logout` runs `clear_console`, which fails without a terminal; under
        // `set -e`, a login shell's `exit 0` would then end with 1.
        `rm -f /etc/skel/.bash_logout ${SANDBOX_HOME}/.bash_logout`,
      ].join(" && "),
    ),
    // Downloaded first: piped into sh, a failed download would end the step with sh's 0.
    asRoot(
      "curl -fsSL https://mise.run -o /tmp/mise-install.sh && MISE_INSTALL_PATH=/usr/local/bin/mise sh /tmp/mise-install.sh && rm /tmp/mise-install.sh",
    ),
    asRoot(
      [
        'case "$(uname -m)" in aarch64) architecture=arm64 ;; *) architecture=amd64 ;; esac',
        `curl -fsSL "https://github.com/F1bonacc1/process-compose/releases/download/v${PROCESS_COMPOSE_VERSION}/process-compose_linux_$architecture.tar.gz" -o /tmp/process-compose.tar.gz`,
        "tar -xzf /tmp/process-compose.tar.gz -C /usr/local/bin process-compose",
        "rm /tmp/process-compose.tar.gz",
      ].join(" && "),
    ),
    // In /usr/bin: /usr/local/bin/gh, earlier on the PATH, is sbx-github, which runs it.
    asRoot(
      [
        'case "$(uname -m)" in aarch64) architecture=arm64 ;; *) architecture=amd64 ;; esac',
        `curl -fsSL "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_$architecture.tar.gz" -o /tmp/gh.tar.gz`,
        "mkdir -p /tmp/gh && tar -xzf /tmp/gh.tar.gz -C /tmp/gh --strip-components 1",
        "install -m 755 /tmp/gh/bin/gh /usr/bin/gh",
        "rm -rf /tmp/gh /tmp/gh.tar.gz",
      ].join(" && "),
    ),
    // A VM whose provider runs its own sshd keeps it, and nothing here starts one as a service:
    // `StartSsh` runs sbx's own on its own port.
    asRoot(
      [
        "(command -v sshd >/dev/null || (apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server && rm -rf /var/lib/apt/lists/*))",
        'case "$(uname -m)" in aarch64) architecture=arm64 target=aarch64 ;; *) architecture=amd64 target=x86_64 ;; esac',
        `curl -fsSL "https://github.com/vi/websocat/releases/download/v${WEBSOCAT_VERSION}/websocat.$target-unknown-linux-musl" -o /tmp/websocat`,
        `case "$architecture" in arm64) expected=${WEBSOCAT_SHA256.arm64} ;; *) expected=${WEBSOCAT_SHA256.amd64} ;; esac`,
        'echo "$expected  /tmp/websocat" | sha256sum -c -',
        "install -m 755 /tmp/websocat /usr/local/bin/websocat",
        "rm /tmp/websocat",
      ].join(" && "),
    ),
    // In /usr/local/bin, on every user's PATH in every shell. `npm install -g` goes to the user's
    // own ~/.local, which login shells have on the PATH, so it needs no sudo.
    asRoot(
      [
        `case "$(uname -m)" in aarch64) architecture=arm64 expected=${NODE_SHA256.arm64} ;; *) architecture=x64 expected=${NODE_SHA256.x64} ;; esac`,
        `curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-$architecture.tar.xz" -o /tmp/node.tar.xz`,
        'echo "$expected  /tmp/node.tar.xz" | sha256sum -c -',
        "tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components 1 --exclude CHANGELOG.md --exclude LICENSE --exclude README.md",
        "rm /tmp/node.tar.xz",
        "mkdir -p /usr/local/etc && echo 'prefix=${HOME}/.local' > /usr/local/etc/npmrc",
      ].join(" && "),
    ),
    // A VM whose provider's image has Chrome keeps it: the provider's own tools may run it. Chrome for
    // Testing goes where Google's package puts Chrome, which Playwright's and Puppeteer's `chrome`
    // channel look for; `google-chrome` is the name other tools try first. `apt-get satisfy`
    // resolves its `deb.deps` as Google's package would: Ubuntu 24.04 renamed several of them.
    asRoot(
      [
        "apt-get update",
        `(command -v google-chrome >/dev/null || (${[
          `case "$(uname -m)" in aarch64) platform=linux-arm64 expected=${CHROME_SHA256["linux-arm64"]} ;; *) platform=linux64 expected=${CHROME_SHA256.linux64} ;; esac`,
          `curl -fsSL "https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}/$platform/chrome-$platform.zip" -o /tmp/chrome.zip`,
          'echo "$expected  /tmp/chrome.zip" | sha256sum -c -',
          'rm -rf "/tmp/chrome-$platform" && unzip -q /tmp/chrome.zip -d /tmp',
          `DEBIAN_FRONTEND=noninteractive apt-get satisfy -y --no-install-recommends "$(paste -sd, "/tmp/chrome-$platform/deb.deps")"`,
          'rm -rf /opt/google/chrome && mkdir -p /opt/google && mv "/tmp/chrome-$platform" /opt/google/chrome',
          "ln -sfn /opt/google/chrome/chrome /usr/local/bin/google-chrome",
          "rm /tmp/chrome.zip",
        ].join(" && ")}))`,
        "DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends fonts-noto-color-emoji",
        "rm -rf /var/lib/apt/lists/*",
      ].join(" && "),
    ),
    // Unpacked from npm's tarballs rather than `npm install -g`, which would resolve the platform's
    // binary from the registry unpinned. The binary sits in the package's own bin/, where it finds
    // the skills/ and skill-data/ that `agent-browser skills` reads.
    asRoot(
      [
        `case "$(uname -m)" in aarch64) architecture=arm64 expected=${AGENT_BROWSER_SHA512.arm64} ;; *) architecture=x64 expected=${AGENT_BROWSER_SHA512.x64} ;; esac`,
        `curl -fsSL "https://registry.npmjs.org/agent-browser/-/agent-browser-${AGENT_BROWSER_VERSION}.tgz" -o /tmp/agent-browser.tgz`,
        `echo "${AGENT_BROWSER_SHA512.cli}  /tmp/agent-browser.tgz" | sha512sum -c -`,
        `curl -fsSL "https://registry.npmjs.org/@agent-browser/cli-linux-$architecture-gnu/-/cli-linux-$architecture-gnu-${AGENT_BROWSER_VERSION}.tgz" -o /tmp/agent-browser-binary.tgz`,
        'echo "$expected  /tmp/agent-browser-binary.tgz" | sha512sum -c -',
        "rm -rf /usr/local/lib/agent-browser && mkdir -p /usr/local/lib/agent-browser",
        "tar -xzf /tmp/agent-browser.tgz -C /usr/local/lib/agent-browser --strip-components 1",
        "tar -xzf /tmp/agent-browser-binary.tgz -C /tmp package/bin/agent-browser",
        'install -m 755 /tmp/package/bin/agent-browser "/usr/local/lib/agent-browser/bin/agent-browser-linux-$architecture"',
        'ln -sfn "/usr/local/lib/agent-browser/bin/agent-browser-linux-$architecture" /usr/local/bin/agent-browser',
        "rm -rf /tmp/agent-browser.tgz /tmp/agent-browser-binary.tgz /tmp/package",
      ].join(" && "),
    ),
    ...AgentVendorId.literals.flatMap((agentVendorId) =>
      agentRunnerOf(agentVendorId).installCommands.map(asRoot),
    ),
    // Login shells (`bash -lc`, as `exec` runs commands) find the tools mise installed.
    asRoot(
      `echo 'export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"' > /etc/profile.d/mise.sh`,
    ),
    ImageStep.cases.Env.make({ name: "MISE_YES", value: "1" }),
    // A repository's mise.toml under the home is trusted, so its tools and tasks run unasked.
    ImageStep.cases.Env.make({ name: "MISE_TRUSTED_CONFIG_PATHS", value: SANDBOX_HOME }),
    ImageStep.cases.Workdir.make({ path: SANDBOX_HOME }),
  ],
};

/**
 * The steps as a Dockerfile, for a provider that builds from one: each `RUN` under the user it
 * names, and the sandbox user last, so sandboxes started from it run commands as that user.
 */
export const dockerfileOf = (from: string, steps: ReadonlyArray<ImageStep>) => {
  const lines = [`FROM ${from}`];
  // Unknown until the first RUN names one: `from` may not start as root.
  let currentUser: string | undefined;
  for (const imageStep of steps) {
    if (ImageStep.guards.Run(imageStep) && imageStep.user !== currentUser) {
      lines.push(`USER ${imageStep.user}`);
      currentUser = imageStep.user;
    }
    lines.push(describeImageStep(imageStep));
  }
  if (currentUser !== SANDBOX_USER) lines.push(`USER ${SANDBOX_USER}`);
  return lines.join("\n");
};

/** A step as a Dockerfile line, for a build's log. */
const describeImageStep = ImageStep.match({
  Run: (run) => `RUN ${run.command}`,
  Env: (env) => `ENV ${env.name}=${JSON.stringify(env.value)}`,
  Workdir: (workdir) => `WORKDIR ${workdir.path}`,
});

/** A template's `prepare` as a build prints it: its script in base64 (`loginShellCommand`). */
const PREPARE_STEP = /(?:RUN )?bash -lc "\$\(echo [\w+/=]+ \| base64 -d\)"/gu;

/** What a build printed, with `prepare` under the name it has in the recipe. */
export const withPrepareNamed = (text: string) => text.replaceAll(PREPARE_STEP, "prepare");

/**
 * Where an `ENV` is also written: every login shell (`bash -lc`, as `exec` runs commands) reads it,
 * on providers that don't hand an image's environment to the commands they run.
 */
export const ENV_PROFILE_FILE = "/etc/profile.d/sbx-env.sh";

/**
 * `value` double-quoted for a shell, with only `$NAME` and `${…}` left to expand, as a Dockerfile's
 * `ENV` and `WORKDIR` expand them (`PATH=/opt/bin:$PATH`); everything else, `$(…)` included, stays
 * literal.
 */
const expandingQuoted = (value: string) =>
  `"${value.replaceAll(/[\\"`]|\$(?![A-Za-z_{])/gu, (character) => `\\${character}`)}"`;

/**
 * A command that prints the line `ENV_PROFILE_FILE` gets for a variable: its value expanded once,
 * when the step runs, as a Dockerfile's `ENV` expands it, and quoted as a literal (bash's
 * `printf %q`), so a login shell reading it later gets that value whatever changed since.
 */
export const envProfileCommand = (name: string, value: string) =>
  `bash -c ${shellQuote(`printf 'export %s=%q\\n' ${shellQuote(name)} ${expandingQuoted(value)}`)}`;

/** A RUN in exec form (`["printf", "%s", "ok"]`), whose words no shell may read. */
const decodeExecForm = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.NonEmptyArray(Schema.String)),
);

/** A RUN's command as a shell runs it: an exec-form one with each word quoted, as Docker runs it. */
export const shellFormOf = (command: string) =>
  Option.match(decodeExecForm(command), {
    onNone: () => command,
    onSome: (words) => words.map(shellQuote).join(" "),
  });

/** The command that does a step in a running provider sandbox, as the sandbox user. */
const replayCommand = ImageStep.match({
  Run: (run) => {
    const command = shellFormOf(run.command);
    if (run.user === "root") return `sudo -H bash -lc ${shellQuote(command)}`;
    return command;
  },
  // root's umask can be strict (027 at some providers), and every login shell must read the file.
  Env: (env) =>
    `${envProfileCommand(env.name, env.value)} | sudo tee -a ${ENV_PROFILE_FILE} >/dev/null && sudo chmod 644 ${ENV_PROFILE_FILE}`,
  Workdir: (workdir) =>
    `sudo mkdir -p ${shellQuote(workdir.path)} && sudo chown ${SANDBOX_USER}: ${shellQuote(workdir.path)}`,
});

/** How often a step's output so far is logged. */
const STEP_LOG_INTERVAL = Duration.seconds(3);

/** What `output` adds to `logged`, each the last part of one command's output when it was read. */
const newOutputOf = (logged: string, output: string) => {
  for (let length = Math.min(logged.length, output.length); length > 0; length -= 1) {
    if (logged.endsWith(output.slice(0, length))) return output.slice(length);
  }
  return output;
};

/**
 * Does the steps one by one in a running provider sandbox, for a provider that can't build
 * images: `ENV` is written where login shells read it, `WORKDIR` is where the next steps run. Ends
 * at the first step that exits non-zero, with why; none when every step worked. A `run` that hears
 * from its command before the end passes the last part of its output so far to `onOutput`, so a long
 * step's output is logged while it runs.
 */
export const replayImageSteps = Effect.fnUntraced(function* <E, R>(
  steps: ReadonlyArray<ImageStep>,
  run: (
    command: string,
    cwd: string | undefined,
    onOutput: (outputTail: string) => void,
  ) => Effect.Effect<{ readonly exitCode: number; readonly outputTail: string }, E, R>,
  log: (text: string) => Effect.Effect<void>,
) {
  let cwd: string | undefined;
  for (const [index, step] of steps.entries()) {
    const description = withPrepareNamed(describeImageStep(step));
    yield* log(`▸ [${index + 1}/${steps.length}] ${description}\n`);
    let imageStep = step;
    if (ImageStep.guards.Workdir(step)) {
      // Variables expand from the ENV steps before it, and a relative WORKDIR is relative to the
      // one before, as Docker resolves them.
      let path = step.path;
      if (path.includes("$")) {
        const expanded = yield* run(`printf %s ${expandingQuoted(path)}`, cwd, () => {});
        if (expanded.exitCode !== 0) {
          return Option.some(`${description} could not be expanded: ${expanded.outputTail}`);
        }
        path = expanded.outputTail;
      }
      imageStep = ImageStep.cases.Workdir.make({ path: Path.posix.resolve(cwd ?? "/", path) });
    }
    let outputSoFar = "";
    let logged = "";
    const logNew = (output: string) =>
      Effect.suspend(() => {
        const newOutput = newOutputOf(logged, output);
        logged = output;
        return log(newOutput);
      });
    // Whole lines only: a secret cut in two would pass the log's redaction.
    const logWhileRunning = Effect.sleep(STEP_LOG_INTERVAL).pipe(
      Effect.andThen(
        Effect.suspend(() => logNew(outputSoFar.slice(0, outputSoFar.lastIndexOf("\n") + 1))),
      ),
      Effect.forever,
    );
    const commandResult = yield* run(replayCommand(imageStep), cwd, (outputTail) => {
      outputSoFar = outputTail;
    }).pipe(Effect.raceFirst(logWhileRunning));
    yield* logNew(commandResult.outputTail);
    // The next step's line starts a line of its own.
    if (!/(?:^|\n)$/u.test(commandResult.outputTail)) yield* log("\n");
    if (commandResult.exitCode !== 0) {
      return Option.some(`${description} exited with ${commandResult.exitCode}.`);
    }
    if (ImageStep.guards.Workdir(imageStep)) cwd = imageStep.path;
  }
  return Option.none<string>();
});
