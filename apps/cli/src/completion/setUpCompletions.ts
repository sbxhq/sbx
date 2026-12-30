import { homedir, platform } from "node:os";

import type { Command, Completions } from "effect/cli";
import { CliConfig } from "effect/cli";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { cliVersion } from "../cliBuild.ts";
import { completionScriptOf } from "./completionScriptOf.ts";

const LoginShell = Schema.Literals(["bash", "zsh", "fish"]);
type LoginShell = typeof LoginShell.Type;

/** The file the shell reads by itself, relative to the home folder. */
const startupFileOf = Effect.fnUntraced(function* (loginShell: LoginShell) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (loginShell === "zsh") {
    const directory = yield* Config.String("ZDOTDIR").pipe(Config.withDefault(homedir()));
    return path.join(directory, ".zshrc");
  }
  if (loginShell === "fish") {
    const directory = yield* Config.String("XDG_CONFIG_HOME").pipe(
      Config.withDefault(path.join(homedir(), ".config")),
    );
    return path.join(directory, "fish", "completions", "sbx.fish");
  }
  // macOS's terminals start login shells, which skip ~/.bashrc. Making the file would hide a
  // ~/.profile from bash, so it is used only where it is.
  const loginFile = path.join(homedir(), ".bash_profile");
  if (platform() === "darwin" && (yield* fileSystem.exists(loginFile))) return loginFile;
  return path.join(homedir(), ".bashrc");
});

const hookOf = (shell: Completions.Shell) => {
  const script = `"$HOME/.config/sbx/completion.${shell}"`;
  if (shell === "fish") return `if test -f ${script}\n  source ${script}\nend\n`;
  return `\n# sbx's tab completion\nif [ -f ${script} ]\nthen . ${script}\nfi\n`;
};

const hasHook = (startupText: string) =>
  startupText.includes(".config/sbx/completion.") || startupText.includes("sbx --completions");

/**
 * Turns on tab completion in the person's shell: the script in `~/.config/sbx`, and once, a line in
 * the shell's own file that reads it. Answers the file when it added the line. With the script
 * there already, only a script of another version is written again, so a line the person took out
 * stays out, unless they ask (`always`).
 */
export const setUpCompletions = Effect.fn("setUpCompletions")(function* (
  command: Command.Command.Any,
  always: boolean,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const shellPath = yield* Config.String("SHELL").pipe(Config.withDefault(""));
  const loginShell = Schema.decodeUnknownOption(LoginShell)(path.basename(shellPath));
  if (Option.isNone(loginShell)) return Option.none<string>();
  const shell = loginShell.value;

  const scriptFile = path.join(homedir(), ".config", "sbx", `completion.${shell}`);
  const versionLine = `# sbx v${cliVersion}\n`;
  const isSetUp = yield* fileSystem.exists(scriptFile);
  if (!isSetUp || !(yield* fileSystem.readFileString(scriptFile)).endsWith(versionLine)) {
    const { builtIns } = yield* CliConfig.CliConfig;
    yield* fileSystem.makeDirectory(path.dirname(scriptFile), { recursive: true, mode: 0o700 });
    // Renamed into place, since a shell may be starting.
    const temporaryFile = `${scriptFile}.${process.pid}`;
    yield* fileSystem.writeFileString(
      temporaryFile,
      `${completionScriptOf(command, shell, builtIns)}\n${versionLine}`,
    );
    yield* fileSystem.rename(temporaryFile, scriptFile);
  }
  if (isSetUp && !always) return Option.none<string>();

  const startupFile = yield* startupFileOf(shell);
  if (yield* fileSystem.exists(startupFile)) {
    if (hasHook(yield* fileSystem.readFileString(startupFile))) return Option.none<string>();
  }
  yield* fileSystem.makeDirectory(path.dirname(startupFile), { recursive: true });
  yield* fileSystem.writeFileString(startupFile, hookOf(shell), { flag: "a" });
  return Option.some(startupFile);
});
