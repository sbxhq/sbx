import { fullNameOf } from "@sbx/contract";
import { Argument, Command } from "effect/cli";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { SbxClient } from "../SbxClient.ts";

/** What the scripts of `sbx --completions` run on a tab: one name per line. */
export const completionNamesCommand = Command.make(
  "completion-names",
  { names: Argument.Literals("names", ["repositories", "sandboxes"]) },
  Effect.fn("completion-names")(
    function* ({ names }) {
      const sbx = yield* SbxClient;
      if (names === "repositories") {
        const repositories = yield* sbx.call(sbx.client.repository.list());
        yield* Effect.forEach(repositories, (repositoryDetails) =>
          Console.log(fullNameOf(repositoryDetails)),
        );
        return;
      }
      const sandboxes = yield* sbx.call(sbx.client.sandbox.list());
      yield* Effect.forEach(sandboxes, (sandboxDetails) => Console.log(sandboxDetails.sshHost));
    },
    // The shell's prompt is stuck until this answers.
    Effect.timeoutOption(Duration.seconds(3)),
  ),
).pipe(Command.unlisted, Command.provide(SbxClient.layer));
