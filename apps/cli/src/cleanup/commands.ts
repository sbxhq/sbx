import type { DeadLetterDetails } from "@sbx/contract";
import { Argument, Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";

import { NoSuchCleanup } from "../errors.ts";
import { SbxClient } from "../SbxClient.ts";
import { textTable } from "../textTable.ts";

/** A failed cleanup on the command line: its id, or the start of it. */
const cleanupNamed = (name: string, deadLetters: ReadonlyArray<DeadLetterDetails>) => {
  const matching = deadLetters.filter((deadLetterDetails) => deadLetterDetails.id.startsWith(name));
  const [onlyMatch] = matching;
  if (onlyMatch === undefined || matching.length > 1) {
    return Effect.fail(new NoSuchCleanup({ cleanupName: name }));
  }
  return Effect.succeed(onlyMatch);
};

const cleanupArgument = Argument.String("cleanup").pipe(
  Argument.withDescription("Its id, or enough of its start to name one"),
);

const listCommand = Command.make(
  "list",
  {},
  Effect.fn("cleanup list")(function* () {
    const sbx = yield* SbxClient;
    const deadLetters = yield* sbx.call(sbx.client.deadLetter.list());
    if (deadLetters.length === 0) {
      yield* Console.log("No failed cleanups.");
      return;
    }
    yield* Console.log(
      textTable([
        ["CLEANUP", "WHERE", "WHAT", "STATE", "ERROR"],
        ...deadLetters.map((deadLetterDetails) => {
          let state = `failed ${deadLetterDetails.attempts} times`;
          if (deadLetterDetails.retrying) state = "retrying";
          return [
            deadLetterDetails.id,
            deadLetterDetails.target.name,
            deadLetterDetails.subject,
            state,
            deadLetterDetails.error,
          ];
        }),
      ]),
    );
  }),
).pipe(
  Command.withDescription("List the cleanups sbx couldn't finish, such as a VM it couldn't delete"),
  Command.withAlias("ls"),
  Command.provide(SbxClient.layer),
);

const retryCommand = Command.make(
  "retry",
  { cleanup: cleanupArgument },
  Effect.fn("cleanup retry")(function* ({ cleanup }) {
    const sbx = yield* SbxClient;
    const deadLetterDetails = yield* cleanupNamed(
      cleanup,
      yield* sbx.call(sbx.client.deadLetter.list()),
    );
    yield* sbx.call(
      sbx.client.deadLetter.retry({ params: { deadLetterId: deadLetterDetails.id } }),
    );
    yield* Console.log(
      `Trying ${deadLetterDetails.subject} again. This can take a few minutes. Run sbx cleanup list to see when it's done.`,
    );
  }),
).pipe(Command.withDescription("Try a failed cleanup again"), Command.provide(SbxClient.layer));

const dismissCommand = Command.make(
  "dismiss",
  {
    cleanup: cleanupArgument,
    yes: Flag.Boolean("yes").pipe(
      Flag.withDescription("Dismiss it. Without this flag nothing changes"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("cleanup dismiss")(function* ({ cleanup, yes }) {
    const sbx = yield* SbxClient;
    const deadLetterDetails = yield* cleanupNamed(
      cleanup,
      yield* sbx.call(sbx.client.deadLetter.list()),
    );
    if (!yes) {
      yield* Console.log(
        `sbx will stop trying to clean up ${deadLetterDetails.subject}. Anything left at ${deadLetterDetails.target.name} stays there. Add --yes to do it.`,
      );
      return;
    }
    yield* sbx.call(
      sbx.client.deadLetter.dismiss({ params: { deadLetterId: deadLetterDetails.id } }),
    );
    yield* Console.log(`Dismissed the cleanup of ${deadLetterDetails.subject}.`);
  }),
).pipe(
  Command.withDescription("Stop trying a failed cleanup, after cleaning up by hand"),
  Command.provide(SbxClient.layer),
);

export const cleanupCommand = Command.make("cleanup").pipe(
  Command.withDescription("Cleanups sbx couldn't finish: a VM or a service's resource left behind"),
  Command.withSubcommands([listCommand, retryCommand, dismissCommand]),
);
