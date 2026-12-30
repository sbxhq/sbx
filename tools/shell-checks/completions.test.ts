import { execFileSync } from "node:child_process";
import * as Path from "node:path";

import { describe, expect, it } from "vite-plus/test";

/*
 * `sbx --completions` puts the calls that list names into the scripts Effect generates, by their
 * text. An Effect whose scripts read otherwise fails here instead of offering the placeholder.
 */

const main = Path.resolve(import.meta.dirname, "../../apps/cli/src/main.ts");

const completionsOf = (shell: string) =>
  execFileSync("bun", [main, "--completions", shell], { encoding: "utf8" });

/** What bash offers for the last word, with an `sbx` that answers each list with its own name. */
const bashOffers = (words: ReadonlyArray<string>) =>
  execFileSync(
    "bash",
    [
      "--norc",
      "-c",
      `sbx() { [ "$1" = completion-names ] && echo "acme/$2"; }
eval "$(cat)"
COMP_WORDS=("$@"); COMP_CWORD=$(($# - 1)); COMP_LINE="$*"
_sbx sbx "\${@: -1}"
printf '%s\\n' "\${COMPREPLY[@]}"`,
      "bash",
      ...words,
    ],
    { encoding: "utf8", input: completionsOf("bash") },
  ).trim();

describe("sbx --completions", () => {
  it.each(["bash", "zsh", "fish"])("lists names in %s's script, with no placeholder", (shell) => {
    const script = completionsOf(shell);
    expect(script).toContain("sbx completion-names repositories");
    expect(script).toContain("sbx completion-names sandboxes");
    expect(script).not.toContain("__sbx_");
  });

  it("completes repositories and sandboxes in bash", () => {
    expect(bashOffers(["sbx", "sandbox", "create", ""])).toBe("acme/repositories");
    expect(bashOffers(["sbx", "ssh", "ac"])).toBe("acme/sandboxes");
    expect(bashOffers(["sbx", "repository", "add", ""])).toBe("");
  });
});
