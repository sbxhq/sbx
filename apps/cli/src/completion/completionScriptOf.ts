import { type Command, Completions, type GlobalFlag } from "effect/cli";
import * as Data from "effect/Data";

/** What a tab after an argument lists, by the argument's name, as `sbx completion-names` takes it. */
const NAMES_OF_ARGUMENT: Readonly<Record<string, "repositories" | "sandboxes">> = {
  repository: "repositories",
  sandbox: "sandboxes",
};

const { Choice } = Data.taggedEnum<Completions.ArgumentType>();

// PowerShell's script would read the names once, as the shell starts, so it offers none.
type ShellWithNames = Exclude<Completions.Shell, "powershell">;

/** Effect's scripts hold fixed choices only, so a choice stands where the names go. */
const placeholderOf = (names: string) => `__sbx_${names}__`;

const withPlaceholders = (
  commandDescriptor: Completions.CommandDescriptor,
): Completions.CommandDescriptor => ({
  ...commandDescriptor,
  arguments: commandDescriptor.arguments.map((argumentDescriptor) => {
    const names = NAMES_OF_ARGUMENT[argumentDescriptor.name];
    if (names === undefined) return argumentDescriptor;
    return {
      ...argumentDescriptor,
      // fish would repeat it beside every name.
      description: undefined,
      type: Choice({ values: [placeholderOf(names)] }),
    };
  }),
  subcommands: commandDescriptor.subcommands.map(withPlaceholders),
});

const nameScriptOf = (shellWithNames: ShellWithNames, script: string, names: string) => {
  const placeholder = placeholderOf(names);
  const listNames = `sbx completion-names ${names} 2>/dev/null`;
  if (shellWithNames === "bash")
    return script.replaceAll(`'${placeholder}'`, () => `$(${listNames})`);
  if (shellWithNames === "fish")
    return script.replaceAll(`'${placeholder}'`, () => `'(${listNames})'`);
  const zshFunction = `_sbx_names_${names}`;
  return script.replaceAll(`(${placeholder})`, zshFunction).replace(
    "\n",
    // After the first line, which has to stay `#compdef`.
    () => `
${zshFunction}() {
  local -a names
  names=(\${(f)"$(${listNames})"})
  compadd "$@" -a names
}
`,
  );
};

/** Effect's completion script, which also completes the organization's repositories and sandboxes. */
export const completionScriptOf = (
  command: Command.Command.Any,
  shell: Completions.Shell,
  builtIns: ReadonlyArray<GlobalFlag.BuiltIn>,
) => {
  const commandDescriptor = Completions.fromCommand(command, { builtIns });
  if (shell === "powershell") return Completions.generate(command.name, shell, commandDescriptor);
  const script = Object.values(NAMES_OF_ARGUMENT).reduce(
    (namedScript, names) => nameScriptOf(shell, namedScript, names),
    Completions.generate(command.name, shell, withPlaceholders(commandDescriptor)),
  );
  if (shell !== "zsh") return script;
  // A plain zsh, as on a new Mac, starts without its completion system.
  return script.replace(
    "\n",
    () => "\n(( $+functions[compdef] )) || { autoload -Uz compinit && compinit -i }\n",
  );
};
