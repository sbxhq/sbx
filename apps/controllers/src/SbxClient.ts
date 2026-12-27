import { Api } from "@sbx/contract";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

export class SbxClient extends Context.Service<SbxClient>()("@sbx/controllers/SbxClient", {
  make: Effect.gen(function* () {
    const url = yield* Config.URL("SBX_URL");
    const controllersKey = yield* Config.Redacted("SBX_DISPATCH_KEY").pipe(
      Config.orElse(() => Config.Redacted("SBX_CONTROLLERS_KEY")),
    );
    const httpClient = yield* HttpClient.HttpClient;
    const agentRunner = yield* HttpApiClient.group(Api, {
      group: "agentRunner",
      baseUrl: url,
      httpClient: httpClient.pipe(
        HttpClient.mapRequest(HttpClientRequest.bearerToken(Redacted.value(controllersKey))),
      ),
    });
    return { agentRunner };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(FetchHttpClient.layer));
}
