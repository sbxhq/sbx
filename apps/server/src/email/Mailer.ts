import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

/** Resend's API key and the address mail is sent from. */
const MailerConfig = Config.all({
  resendApiKey: Config.Redacted("RESEND_API_KEY"),
  mailFrom: Config.String("SBX_MAIL_FROM"),
});

export class MailError extends Schema.TaggedError<MailError>()("MailError", {
  cause: Schema.Defect(),
}) {}

export interface Mail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export class Mailer extends Context.Service<Mailer>()("@sbx/server/email/Mailer", {
  make: Effect.gen(function* () {
    const config = yield* MailerConfig;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    const send = Effect.fn("Mailer.send")(function* (mail: Mail) {
      yield* client
        .execute(
          HttpClientRequest.post("https://api.resend.com/emails").pipe(
            HttpClientRequest.bearerToken(config.resendApiKey),
            HttpClientRequest.bodyJsonUnsafe({
              from: config.mailFrom,
              to: [mail.to],
              subject: mail.subject,
              text: mail.text,
            }),
          ),
        )
        .pipe(Effect.mapError((cause) => new MailError({ cause })));
    });
    return { send };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(FetchHttpClient.layer));
}
