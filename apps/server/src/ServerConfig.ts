import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

export class ServerConfig extends Context.Service<ServerConfig>()("@sbx/server/ServerConfig", {
  make: Effect.gen(function* () {
    const port = yield* Config.Port("SBX_PORT").pipe(Config.withDefault(8080));
    const databaseUrl = yield* Config.Redacted("SBX_DATABASE_URL");
    const authSecret = yield* Config.Redacted("BETTER_AUTH_SECRET");
    const authUrl = yield* Config.URL("BETTER_AUTH_URL");
    /** The public origin providers send webhooks to (a tunnel in local development). */
    const apiUrl = yield* Config.URL("SBX_API_URL").pipe(
      Config.orElse(() => Config.succeed(authUrl)),
    );
    /**
     * Where previews are served: each one at `<label>.<host>` with this scheme. Locally every
     * `*.localhost` name reaches this machine, so the server's own port serves them.
     */
    const previewUrl = yield* Config.URL("SBX_PREVIEW_URL").pipe(
      Config.orElse(() => Config.succeed(new URL(`http://localhost:${port}`))),
    );
    /** sbx's GitHub App (`bun run github:app` registers one). Without it, GitHub is off. */
    const githubApp = yield* Config.all({
      slug: Config.NonEmptyString("SBX_GITHUB_APP_SLUG"),
      clientId: Config.NonEmptyString("SBX_GITHUB_CLIENT_ID"),
      clientSecret: Config.NonEmptyString("SBX_GITHUB_CLIENT_SECRET").pipe(
        Config.map(Redacted.make),
      ),
      /** The App's private key as GitHub issues it (PEM), base64 so it fits on one line. */
      privateKey: Config.NonEmptyString("SBX_GITHUB_PRIVATE_KEY").pipe(Config.map(Redacted.make)),
      /** Signs the App's webhook deliveries; empty for an App registered without a webhook. */
      webhookSecret: Config.String("SBX_GITHUB_WEBHOOK_SECRET").pipe(
        Config.withDefault(""),
        Config.map((webhookSecret) => {
          if (webhookSecret === "") return Option.none<Redacted.Redacted>();
          return Option.some(Redacted.make(webhookSecret));
        }),
      ),
    }).pipe(Config.option);
    /**
     * What the controllers' supervisor shows to get the agent accounts it runs, and what each
     * account's dispatch key is derived from (`bun run infra:up`).
     */
    const controllersKey = yield* Config.NonEmptyString("SBX_CONTROLLERS_KEY").pipe(
      Config.map(Redacted.make),
    );
    /**
     * The addresses that may make an account, comma-separated; empty lets everyone. An invitation
     * lets its address in either way.
     */
    const signUpAllowlist = yield* Config.String("SBX_SIGN_UP_ALLOWLIST").pipe(
      Config.withDefault(""),
      Config.map((allowlist) =>
        allowlist
          .split(",")
          .map((address) => address.trim().toLowerCase())
          .filter((address) => address !== ""),
      ),
    );
    /**
     * Origins Better Auth accepts besides `BETTER_AUTH_URL`'s, comma-separated: a page served from
     * another address than that, such as a coding agent's own preview of the web app.
     */
    const authTrustedOrigins = yield* Config.String("BETTER_AUTH_TRUSTED_ORIGINS").pipe(
      Config.withDefault(""),
      Config.map((trustedOrigins) =>
        trustedOrigins
          .split(",")
          .map((trustedOrigin) => trustedOrigin.trim())
          .filter((trustedOrigin) => trustedOrigin !== ""),
      ),
    );
    return {
      port,
      databaseUrl,
      authSecret,
      authUrl,
      authTrustedOrigins,
      apiUrl,
      previewUrl,
      githubApp,
      controllersKey,
      signUpAllowlist,
    };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
