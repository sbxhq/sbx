import { Api } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";

import {
  ApiKeyRefused,
  httpFailure,
  NotSignedIn,
  RequestRefused,
  UnexpectedAnswer,
} from "./errors.ts";
import { Credentials } from "./login/Credentials.ts";

export class SbxClient extends Context.Service<SbxClient>()("@sbx/cli/SbxClient", {
  make: Effect.gen(function* () {
    const signedIn = yield* (yield* Credentials).current;
    if (Option.isNone(signedIn)) return yield* new NotSignedIn();
    const { url, apiKey } = signedIn.value;
    const client = yield* HttpApiClient.make(Api, {
      baseUrl: url,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.setHeader("x-api-key", Redacted.value(apiKey)),
      ),
    });

    const call = <A, E extends { readonly _tag: string; readonly message: string }, R>(
      request: Effect.Effect<A, E, R>,
    ) =>
      request.pipe(
        Effect.mapError((error) => {
          if (Predicate.isTagged(error, "Unauthorized"))
            return new ApiKeyRefused({ url: url.origin });
          if (HttpClientError.isHttpClientError(error)) return httpFailure(url, error);
          if (Predicate.isTagged(error, "SchemaError")) {
            return new UnexpectedAnswer({ url: url.origin, reason: error.message });
          }
          if (error.message === "") return new RequestRefused({ reason: error._tag });
          return new RequestRefused({ reason: error.message });
        }),
      );

    /** The web app's pages of the organization the key is in: `https://<app>/<slug>`. */
    const organizationUrl = call(client.account.me()).pipe(
      Effect.map((me) => `${url.origin}/${me.currentOrganization.slug}`),
    );

    return { client, url, apiKey, call, organizationUrl };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(Credentials.layer));
}
