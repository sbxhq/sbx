import { hostname } from "node:os";

import { CLI_CLIENT_ID, formatUserCode } from "@sbx/contract";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import { ChildProcessSpawner } from "effect/process";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { httpFailure, SignInFailed, UnexpectedAnswer } from "../errors.ts";
import { openCommandOf } from "../openCommandOf.ts";
import type { SavedLogin } from "./Credentials.ts";

const DeviceAuthorization = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri: Schema.String,
  verification_uri_complete: Schema.String,
  interval: Schema.Finite,
});
type DeviceAuthorization = typeof DeviceAuthorization.Type;

const DeviceToken = Schema.Struct({ access_token: Schema.RedactedFromValue(Schema.String) });

const DeviceTokenRefusal = Schema.Struct({
  error: Schema.String,
  error_description: Schema.optional(Schema.String),
});

const SessionOfToken = Schema.Struct({
  user: Schema.Struct({ name: Schema.String, email: Schema.String }),
});

const CreatedApiKey = Schema.Struct({
  id: Schema.String,
  key: Schema.RedactedFromValue(Schema.String),
});

/** Polling faster than the server's interval earns a `slow_down` and five more seconds (RFC 8628). */
const SLOW_DOWN = Duration.seconds(5);

/** An API key's name, at most 32 characters in Better Auth: the machine it signs in. */
const machineName = () =>
  hostname()
    .replace(/\.local$/u, "")
    .slice(0, 32);

const answerOf =
  <S extends Schema.Top>(url: URL, schema: S) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    HttpClientResponse.schemaBodyJson(schema)(response).pipe(
      Effect.mapError(
        (error) =>
          new UnexpectedAnswer({
            url: url.origin,
            reason: `${response.request.url} answered ${response.status}: ${error.message}`,
          }),
      ),
    );

const okAnswerOf =
  <S extends Schema.Top>(url: URL, schema: S) =>
  (response: HttpClientResponse.HttpClientResponse) => {
    if (response.status === 200) return answerOf(url, schema)(response);
    return Effect.fail(
      new UnexpectedAnswer({
        url: url.origin,
        reason: `${response.request.url} answered ${response.status}`,
      }),
    );
  };

const postJson = (url: URL, path: string, body: object) =>
  HttpClientRequest.post(new URL(path, url)).pipe(HttpClientRequest.bodyJsonUnsafe(body));

/**
 * The session an approved device code gets makes an API key named after the machine, then signs
 * out, so only the key stays.
 */
export class Login extends Context.Service<Login>()("@sbx/cli/login/Login", {
  make: Effect.gen(function* () {
    const httpClient = yield* HttpClient.HttpClient;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const send = (url: URL, request: HttpClientRequest.HttpClientRequest) =>
      httpClient.execute(request).pipe(Effect.mapError((error) => httpFailure(url, error)));

    const awaitApproval = Effect.fn("Login.awaitApproval")(function* (
      url: URL,
      deviceAuthorization: DeviceAuthorization,
    ) {
      let interval = Duration.seconds(deviceAuthorization.interval);
      for (;;) {
        yield* Effect.sleep(interval);
        const response = yield* send(
          url,
          postJson(url, "/api/auth/device/token", {
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            device_code: deviceAuthorization.device_code,
            client_id: CLI_CLIENT_ID,
          }),
        );
        if (response.status === 200) {
          return (yield* answerOf(url, DeviceToken)(response)).access_token;
        }
        const refusal = yield* answerOf(url, DeviceTokenRefusal)(response);
        if (refusal.error === "slow_down") interval = Duration.sum(interval, SLOW_DOWN);
        if (refusal.error === "access_denied") {
          return yield* new SignInFailed({ reason: "The sign-in was denied in the browser." });
        }
        if (refusal.error === "expired_token") {
          return yield* new SignInFailed({
            reason: "The code expired before it was approved. Run sbx login again.",
          });
        }
        if (refusal.error !== "authorization_pending" && refusal.error !== "slow_down") {
          return yield* new SignInFailed({
            reason: `Signing in failed: ${refusal.error_description ?? refusal.error}`,
          });
        }
      }
    });

    const signIn = Effect.fn("Login.signIn")(function* (url: URL) {
      const deviceAuthorization = yield* send(
        url,
        postJson(url, "/api/auth/device/code", { client_id: CLI_CLIENT_ID }),
      ).pipe(Effect.flatMap(okAnswerOf(url, DeviceAuthorization)));
      yield* Console.log(
        `Open ${deviceAuthorization.verification_uri} and approve the code ${formatUserCode(deviceAuthorization.user_code)}.`,
      );
      yield* spawner
        .exitCode(openCommandOf(deviceAuthorization.verification_uri_complete))
        .pipe(Effect.timeout(Duration.seconds(5)), Effect.ignore);

      const accessToken = yield* awaitApproval(url, deviceAuthorization);
      const asSession = HttpClientRequest.bearerToken(accessToken);
      const session = yield* send(
        url,
        HttpClientRequest.get(new URL("/api/auth/get-session", url)).pipe(asSession),
      ).pipe(Effect.flatMap(okAnswerOf(url, SessionOfToken)));
      const createdApiKey = yield* send(
        url,
        postJson(url, "/api/auth/api-key/create", { name: machineName() }).pipe(asSession),
      ).pipe(Effect.flatMap(okAnswerOf(url, CreatedApiKey)));
      yield* send(url, postJson(url, "/api/auth/sign-out", {}).pipe(asSession));

      const savedLogin: SavedLogin = {
        url: url.origin,
        apiKeyId: createdApiKey.id,
        apiKey: createdApiKey.key,
      };
      return { savedLogin, user: session.user, apiKeyName: machineName() };
    });

    const deleteApiKey = Effect.fn("Login.deleteApiKey")(function* (
      url: URL,
      apiKey: Redacted.Redacted,
      apiKeyId: string,
    ) {
      const response = yield* send(
        url,
        postJson(url, "/api/auth/api-key/delete", { keyId: apiKeyId }).pipe(
          HttpClientRequest.setHeader("x-api-key", Redacted.value(apiKey)),
        ),
      );
      if (response.status === 200) return;
      // A key the server refuses or doesn't know is gone already.
      if (response.status === 401 || response.status === 403 || response.status === 404) return;
      return yield* new UnexpectedAnswer({
        url: url.origin,
        reason: `deleting the API key answered ${response.status}`,
      });
    });

    return { signIn, deleteApiKey };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
