import { Argument, Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

import { cliVersion } from "../cliBuild.ts";
import { FeedbackNoteMissing } from "../errors.ts";
import { SbxClient } from "../SbxClient.ts";

export const feedbackCommand = Command.make(
  "feedback",
  {
    note: Argument.String("note").pipe(
      Argument.withDescription(
        "What went wrong, was confusing or is missing; - reads it from stdin",
      ),
      Argument.optional,
    ),
    fields: Flag.KeyValuePair("field").pipe(
      Flag.withAlias("f"),
      Flag.withDescription(
        "What it is about, as key=value, repeatable: type, repository, model, expected, actual",
      ),
      Flag.optional,
    ),
  },
  Effect.fn("feedback")(function* ({ note, fields }) {
    let feedbackNote = Option.getOrElse(note, () => "-");
    const stdio = yield* Stdio.Stdio;
    // No note and nothing piped in: say how, instead of waiting on the terminal.
    if (Option.isNone(note) && (yield* stdio.stdinIsTerminal)) feedbackNote = "";
    if (feedbackNote === "-") {
      feedbackNote = yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString);
    }
    if (feedbackNote.trim() === "") return yield* new FeedbackNoteMissing();
    const sbx = yield* SbxClient;
    yield* sbx.call(
      sbx.client.feedback.sendFeedback({
        payload: {
          note: feedbackNote,
          fields: {
            ...Option.getOrElse(fields, () => ({})),
            source: "cli",
            version: cliVersion,
            os: `${process.platform}-${process.arch}`,
          },
        },
      }),
    );
    yield* Console.log(
      "Sent to sbx's team. Thank you! They reply by email when there's more to say.",
    );
  }),
).pipe(
  Command.withDescription(
    "Send sbx's team feedback: a bug, something confusing, something missing",
  ),
  Command.provide(SbxClient.layer),
);
