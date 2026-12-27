import { Api } from "@sbx/contract";
import { Context, Layer, ManagedRuntime } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";

/** The typed client of sbx's API, in the one runtime every call runs on. */
export class ApiClient extends Context.Service<ApiClient>()("@sbx/web/shared/ApiClient", {
  make: HttpApiClient.make(Api),
}) {
  static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(FetchHttpClient.layer));
  static readonly runtime = ManagedRuntime.make(this.layer);
}
