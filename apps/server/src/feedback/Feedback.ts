import {
  type CurrentUser,
  FeedbackNotSent,
  fullNameOf,
  type NewFeedback,
  type OrganizationId,
} from "@sbx/contract";
import { feedbackEmail } from "@sbx/email";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { AuthStore } from "../auth/AuthStore.ts";
import { MailError, Mailer, SUPPORT_ADDRESS } from "../email/Mailer.ts";
import { SandboxStore } from "../sandbox/SandboxStore.ts";
import { ServerConfig } from "../ServerConfig.ts";

/** Who a note is from: a person, or a sandbox nobody created (a pull request's), with no person. */
type FeedbackSender = {
  readonly name: string;
  readonly email: string | null;
  readonly userId: string | null;
  readonly organizationId: OrganizationId;
};

export class Feedback extends Context.Service<Feedback>()("@sbx/server/feedback/Feedback", {
  make: Effect.gen(function* () {
    const authStore = yield* AuthStore;
    const sandboxStore = yield* SandboxStore;
    const mailer = yield* Mailer;
    const appUrl = (yield* ServerConfig).authUrl.origin;

    const mailFeedback = Effect.fnUntraced(function* (
      feedbackSender: FeedbackSender,
      newFeedback: typeof NewFeedback.Type,
    ) {
      const organizationName = Option.getOrElse(
        yield* authStore.organizationName(feedbackSender.organizationId),
        () => feedbackSender.organizationId,
      );
      const sentAt = DateTime.toDate(yield* DateTime.now);
      const renderedEmail = yield* Effect.tryPromise({
        try: () =>
          feedbackEmail({
            appUrl,
            ...feedbackSender,
            organizationName,
            note: newFeedback.note,
            fields: newFeedback.fields,
            at: sentAt,
          }),
        catch: (cause) => new MailError({ cause }),
      }).pipe(Effect.orDie);
      yield* mailer
        .send({ to: SUPPORT_ADDRESS, replyTo: feedbackSender.email ?? undefined, ...renderedEmail })
        .pipe(
          Effect.tapError((mailError) => Effect.logError("Feedback wasn't mailed", mailError)),
          Effect.mapError(
            () =>
              new FeedbackNotSent({
                message: `sbx couldn't pass your feedback on just now. Try again in a moment, or email it to ${SUPPORT_ADDRESS}.`,
              }),
          ),
        );
    });

    const sendFeedback = Effect.fn("Feedback.sendFeedback")(function* (
      currentUser: CurrentUser["Service"],
      newFeedback: typeof NewFeedback.Type,
    ) {
      yield* mailFeedback(
        {
          name: currentUser.name,
          email: currentUser.email,
          userId: currentUser.userId,
          organizationId: currentUser.organizationId,
        },
        newFeedback,
      );
    });

    /**
     * A note from inside a sandbox, from the person who created it; what sbx knows of the sandbox
     * goes with it and wins over the VM's own fields.
     */
    const sendSandboxFeedback = Effect.fn("Feedback.sendSandboxFeedback")(function* (
      authorization: string,
      newFeedback: typeof NewFeedback.Type,
    ) {
      const credentialSandbox = yield* sandboxStore.credentialSandbox(authorization);
      const repository = fullNameOf(credentialSandbox);
      const { createdByUserId, organizationId } = credentialSandbox;
      const feedbackSender: FeedbackSender = yield* Effect.gen(function* () {
        // A pull request's sandbox has no creator, so nobody to reply to.
        if (createdByUserId === null) {
          return {
            name: `a pull request sandbox of ${repository}`,
            email: null,
            userId: null,
            organizationId,
          };
        }
        const creator = yield* authStore.personOf(createdByUserId);
        // Its creator's account is gone while it still runs: keep the id for support to look up.
        if (Option.isNone(creator)) {
          return {
            name: `a sandbox of ${repository} whose creator is gone`,
            email: null,
            userId: createdByUserId,
            organizationId,
          };
        }
        return { ...creator.value, userId: createdByUserId, organizationId };
      });
      yield* mailFeedback(feedbackSender, {
        note: newFeedback.note,
        fields: {
          ...newFeedback.fields,
          source: "sandbox",
          sandbox: credentialSandbox.id,
          repository,
          branch: credentialSandbox.branch ?? "the default branch",
        },
      });
    });

    return { sendFeedback, sendSandboxFeedback };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(AuthStore.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(Mailer.layer),
    Layer.provide(ServerConfig.layer),
  );
}
