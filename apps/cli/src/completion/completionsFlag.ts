import { GlobalFlag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { completionScriptOf } from "./completionScriptOf.ts";

/** Effect's `--completions`, with sbx's scripts. */
export const completionsFlag: typeof GlobalFlag.Completions = GlobalFlag.Action({
  flag: GlobalFlag.Completions.flag,
  run: Effect.fnUntraced(function* (chosenShell, { builtIns, command }) {
    if (Option.isNone(chosenShell)) return;
    yield* Console.log(completionScriptOf(command, chosenShell.value, builtIns));
  }),
});
