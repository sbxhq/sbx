import { Completions, GlobalFlag } from "effect/cli";
import * as Console from "effect/Console";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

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

/** Effect's `--completions`, whose scripts also complete the organization's repositories and sandboxes. */
export const completionsFlag: typeof GlobalFlag.Completions = GlobalFlag.Action({
  flag: GlobalFlag.Completions.flag,
  run: Effect.fnUntraced(function* (chosenShell, { builtIns, command }) {
    if (Option.isNone(chosenShell)) return;
    const shell = chosenShell.value;
    const commandDescriptor = Completions.fromCommand(command, { builtIns });
    if (shell === "powershell") {
      yield* Console.log(Completions.generate(command.name, shell, commandDescriptor));
      return;
    }
    yield* Console.log(
      Object.values(NAMES_OF_ARGUMENT).reduce(
        (script, names) => nameScriptOf(shell, script, names),
        Completions.generate(command.name, shell, withPlaceholders(commandDescriptor)),
      ),
    );
  }),
});
