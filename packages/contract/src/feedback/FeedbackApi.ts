import * as Effect from "effect/Effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication } from "../account/AccountApi.ts";
import { SandboxCredentialRefused } from "../sandbox/errors.ts";
import { FeedbackNotSent } from "./errors.ts";

export const FeedbackNote = Schema.String.check(
  Schema.isPattern(/\S/, { message: "Write your feedback" }),
  Schema.isMaxLength(20_000, { message: "Keep it under 20,000 characters" }),
);

const FeedbackFieldName = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_-]{0,39}$/, { message: "Name a field in lowercase" }),
);

// The support email shows `replay` as its main button, so only a PostHog recording may be one.
const isPostHogReplay = (replay: string) => {
  if (!URL.canParse(replay)) return false;
  const replayUrl = new URL(replay);
  return replayUrl.protocol === "https:" && replayUrl.hostname.endsWith(".posthog.com");
};

/**
 * What the note is about, by name (`type`, `repository`, `version`). A name out of pattern is
 * refused, not dropped: a Record's key schema alone would drop it without a word.
 */
export const FeedbackFields = Schema.Record(
  Schema.String,
  Schema.String.check(Schema.isMaxLength(2_000)),
).check(
  Schema.isPropertyNames(FeedbackFieldName),
  Schema.isMaxProperties(20),
  Schema.makeFilter(
    (fields: Readonly<Record<string, string>>) =>
      fields.replay === undefined ||
      isPostHogReplay(fields.replay) ||
      "replay is a PostHog recording's link",
  ),
);

export const NewFeedback = Schema.Struct({
  note: FeedbackNote,
  fields: FeedbackFields.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
});

export class FeedbackApi extends HttpApiGroup.make("feedback")
  .add(HttpApiEndpoint.post("sendFeedback", "/", { payload: NewFeedback, error: FeedbackNotSent }))
  .middleware(Authentication)
  // After the middleware, so no session: the sandbox's credential, which its VM holds, is the
  // bearer token. Sent by `sbx-app feedback` in the VM.
  .add(
    HttpApiEndpoint.post("sendSandboxFeedback", "/sandbox", {
      headers: { authorization: Schema.String },
      payload: NewFeedback,
      error: [FeedbackNotSent, SandboxCredentialRefused],
    }),
  )
  .prefix("/api/feedback") {}
