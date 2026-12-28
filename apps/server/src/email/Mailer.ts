import * as Resend from "@distilled.cloud/resend";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient } from "effect/http";

/** Resend's API key and the address mail is sent from. */
const MailerConfig = Config.all({
  resendApiKey: Config.Redacted("RESEND_API_KEY"),
  mailFrom: Config.String("SBX_MAIL_FROM"),
});

/** sbx's support inbox: replies to sbx's mail, and feedback, reach it. */
export const SUPPORT_ADDRESS = "support@getsbx.com";

export class MailError extends Schema.TaggedError<MailError>()("MailError", {
  cause: Schema.Defect(),
}) {}

export type Mail = {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  /** The same message for clients that don't show HTML. */
  readonly text: string;
  /** Where a reply goes; the support inbox when left out. */
  readonly replyTo?: string | undefined;
};

export class Mailer extends Context.Service<Mailer>()("@sbx/server/email/Mailer", {
  make: Effect.gen(function* () {
    const config = yield* MailerConfig;
    // A send is never retried: Resend may have taken a mail it answered with an error.
    const resendContext = Context.make(HttpClient.HttpClient, yield* HttpClient.HttpClient).pipe(
      Context.add(
        Resend.Credentials,
        Effect.succeed({
          apiKey: config.resendApiKey,
          apiBaseUrl: Resend.DEFAULT_API_BASE_URL,
        }),
      ),
      Context.add(Resend.Retry.Retry, {}),
    );
    const send = Effect.fn("Mailer.send")(function* (mail: Mail) {
      yield* Resend.createEmail({
        from: config.mailFrom,
        to: [mail.to],
        // getsbx.com's catch-all route delivers replies to the support inbox.
        reply_to: mail.replyTo ?? SUPPORT_ADDRESS,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
      }).pipe(
        Effect.provideContext(resendContext),
        Effect.mapError((cause) => new MailError({ cause })),
      );
    });
    return { send };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(FetchHttpClient.layer));
}
