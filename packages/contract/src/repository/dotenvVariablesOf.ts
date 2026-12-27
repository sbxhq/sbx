import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { EnvName } from "./recipe.ts";

const isEnvName = Schema.is(EnvName);
const DOTENV_LINE = /^\s*(?:export\s+)?([^=\s]+)\s*=(.*)$/u;

/** Its quotes taken off: a single-quoted value as written, a double-quoted one with `\n` read. */
const unquoted = (writtenValue: string) => {
  const value = writtenValue.trim();
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replaceAll("\\n", "\n").replaceAll('\\"', '"');
  }
  const comment = value.search(/\s#/u);
  if (comment === -1) return value;
  return value.slice(0, comment).trimEnd();
};

export type DotenvVariable = {
  readonly name: string;
  readonly value: string;
};

export type DotenvIssue = {
  /** Counted from 1. */
  readonly line: number;
  readonly message: string;
};

/**
 * The variables a `.env` file sets, in order, a later one replacing an earlier one of the same
 * name; blank lines and `#` comments are skipped. A value spans one line.
 */
export const dotenvVariablesOf = (
  dotenv: string,
): Result.Result<ReadonlyArray<DotenvVariable>, DotenvIssue> => {
  const variables = new Map<string, string>();
  const lines = dotenv.split(/\r?\n/u);
  for (const [index, text] of lines.entries()) {
    if (text.trim() === "" || text.trimStart().startsWith("#")) continue;
    const match = DOTENV_LINE.exec(text);
    const name = match?.[1];
    if (match === null || name === undefined) {
      return Result.fail({ line: index + 1, message: "Write NAME=value" });
    }
    if (!isEnvName(name)) {
      return Result.fail({
        line: index + 1,
        message: "Name it with letters, digits and underscores, not starting with a digit",
      });
    }
    variables.set(name, unquoted(match[2] ?? ""));
  }
  return Result.succeed([...variables].map(([name, value]) => ({ name, value })));
};
