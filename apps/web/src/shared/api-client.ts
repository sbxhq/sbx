import { Api, ORGANIZATION_HEADER } from "@sbx/contract";
import { Context, Layer, ManagedRuntime } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";

import { fetchWithEarlyReads } from "./early-reads.ts";
import { viewedOrganization } from "./viewed-organization.ts";

const inViewedOrganization = (request: HttpClientRequest.HttpClientRequest) => {
  const organizationId = viewedOrganization();
  if (organizationId === undefined) return request;
  return HttpClientRequest.setHeader(request, ORGANIZATION_HEADER, organizationId);
};

/** The typed client of sbx's API, in the one runtime every call runs on. */
export class ApiClient extends Context.Service<ApiClient>()("@sbx/web/shared/ApiClient", {
  make: HttpApiClient.make(Api, { transformClient: HttpClient.mapRequest(inViewedOrganization) }),
}) {
  static readonly layer = Layer.effect(this, this.make).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchWithEarlyReads)),
  );
  static readonly runtime = ManagedRuntime.make(this.layer);
}
