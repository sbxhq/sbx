import {
  type OpenRouterOptions,
  type AccountSettings,
  type ServiceResourceId,
  Services,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { CREATE_TIMEOUT, type CallGuards } from "../../../external/calls.ts";
import {
  type ServiceClient,
  ResourceStatusAtService,
  type ServiceLocation,
} from "../ServiceClient.ts";
import { ServiceError, answerExcerpt, serviceCalls } from "../ServiceError.ts";

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
/** The list answers this many keys a page, the newest first. */
const PAGE_SIZE = 100;

const OpenRouterLocation = Schema.Struct({ name: Schema.String });
type OpenRouterLocation = typeof OpenRouterLocation.Type;

const Key = Schema.Struct({ hash: Schema.String, name: Schema.String });
const Keys = Schema.Struct({ data: Schema.Array(Key) });
const CreatedKey = Schema.Struct({ data: Key, key: Schema.String });

/** A key is named `sbx-` and its resource id's random part, which nothing else is called. */
const keyNameOf = (serviceResourceId: ServiceResourceId) =>
  `sbx-${serviceResourceId.slice(serviceResourceId.lastIndexOf("_") + 1)}`;

const isNamedBySbx = (keyName: string) => /^sbx-[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(keyName);

const failure = (
  operation: string,
  failureDetails: Pick<ServiceError, "failure" | "retryable" | "message">,
) => new ServiceError({ serviceId: Services.OpenRouter, operation, ...failureDetails });

const decodeErrorAnswer = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.Struct({ message: Schema.String }) })),
);

/**
 * OpenRouter answers a key it doesn't know with a 401, and an API key (not a management key) with a
 * 403 saying only management keys may, which no call with it can change. Any other 403 is the
 * management key's own access refusing this call: read-only, or scoped to another workspace.
 */
const isKeyRefusal = (body: string) =>
  Option.exists(decodeErrorAnswer(body), ({ error }) =>
    error.message.startsWith("Only management keys"),
  );

const failureOfStatus = (operation: string, status: number, body: string) => {
  if (status === 401 || (status === 403 && isKeyRefusal(body))) {
    return failure(operation, {
      failure: "unauthorized",
      retryable: false,
      message: "OpenRouter refused the key: use a management key that can write, not an API key.",
    });
  }
  if (status === 404) {
    return failure(operation, { failure: "not-found", retryable: false, message: body });
  }
  if (status === 429 || status >= 500) {
    return failure(operation, { failure: "unavailable", retryable: true, message: body });
  }
  return ServiceError.refused(Services.OpenRouter, operation, body);
};

const decoded =
  <A, I>(operation: string, answer: Schema.Codec<A, I>) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    HttpClientResponse.schemaBodyJson(answer)(response).pipe(
      Effect.mapError(() =>
        failure(operation, {
          failure: "unknown",
          retryable: false,
          message: "OpenRouter answered in a shape sbx doesn't know.",
        }),
      ),
    );

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(OpenRouterLocation)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.OpenRouter,
        operation,
        "The resource's recorded location isn't an OpenRouter key.",
      ),
    ),
  );

/**
 * An API key per sandbox, with its own credit limit, made with the account's management key. The
 * API is called directly, through the same call layer as every service: distilled has no OpenRouter
 * SDK. OpenRouter shows a key's value only when it makes it, so `credentials` makes a new one under
 * the resource's name and deletes the others; the resource is the keys of that name.
 */
export const OpenRouterClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.OpenRouter, AccountSettings, OpenRouterLocation> => {
  const asServiceCall = serviceCalls(
    Services.OpenRouter,
    Context.empty(),
    configuration.callGuards,
  );
  const baseUrl = configuration.baseUrl ?? DEFAULT_BASE_URL;

  /** Sends one request with the key; a status other than 2xx is a `ServiceError`. */
  const send = (operation: string, request: HttpClientRequest.HttpClientRequest) =>
    configuration.httpClient
      .execute(HttpClientRequest.bearerToken(request, configuration.apiKey))
      .pipe(
        Effect.mapError(({ message }) =>
          failure(operation, { failure: "unavailable", retryable: true, message }),
        ),
        Effect.filterOrElse(
          (response) => response.status >= 200 && response.status < 300,
          (response) =>
            response.text.pipe(
              Effect.orElseSucceed(() => ""),
              Effect.flatMap((body) =>
                Effect.fail(failureOfStatus(operation, response.status, answerExcerpt(body))),
              ),
            ),
        ),
      );

  const keysNamed = Effect.fnUntraced(function* (operation: string, name: string) {
    const named: Array<typeof Key.Type> = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data: page } = yield* send(
        operation,
        HttpClientRequest.get(`${baseUrl}/keys`).pipe(
          HttpClientRequest.setUrlParams({ include_disabled: "true", offset: String(offset) }),
        ),
      ).pipe(Effect.flatMap(decoded(operation, Keys)), asServiceCall(operation));
      named.push(...page.filter((key) => key.name === name));
      if (page.length < PAGE_SIZE) return named;
    }
  });

  const makeKey = (operation: string, name: string, openRouterOptions: OpenRouterOptions) =>
    send(
      operation,
      HttpClientRequest.post(`${baseUrl}/keys`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          name,
          limit: openRouterOptions.limit,
          limit_reset: openRouterOptions.limitReset ?? null,
        }),
      ),
    ).pipe(
      Effect.flatMap(decoded(operation, CreatedKey)),
      asServiceCall(operation, CREATE_TIMEOUT),
    );

  const deleteKey = (operation: string, hash: string) =>
    send(operation, HttpClientRequest.delete(`${baseUrl}/keys/${hash}`)).pipe(
      Effect.catchIf(
        (serviceError) => serviceError.failure === "not-found",
        () => Effect.void,
      ),
      Effect.asVoid,
      asServiceCall(operation),
    );

  const check = () =>
    send("check", HttpClientRequest.get(`${baseUrl}/keys`)).pipe(
      Effect.asVoid,
      asServiceCall("check"),
    );

  const find = Effect.fnUntraced(function* (
    _anyServiceAccountSettings: AccountSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const name = keyNameOf(serviceResourceId);
    const named = yield* keysNamed("find", name);
    if (named.length === 0) return Option.none();
    return Option.some({ name });
  });

  // Its value is thrown away: `credentials` makes the one the sandbox gets.
  const create = Effect.fnUntraced(function* (
    _anyServiceAccountSettings: AccountSettings,
    serviceResourceId: ServiceResourceId,
    openRouterOptions: OpenRouterOptions,
  ) {
    const name = keyNameOf(serviceResourceId);
    yield* makeKey("create", name, openRouterOptions);
    return { name };
  });

  const status = Effect.fnUntraced(function* ({ name }: OpenRouterLocation) {
    const named = yield* keysNamed("status", name);
    if (named.length === 0) return ResourceStatusAtService.Gone();
    return ResourceStatusAtService.Ready();
  });

  const credentials = Effect.fnUntraced(function* (
    { name }: OpenRouterLocation,
    openRouterOptions: OpenRouterOptions,
  ) {
    const earlier = yield* keysNamed("credentials", name);
    const made = yield* makeKey("credentials", name, openRouterOptions);
    yield* Effect.forEach(earlier, ({ hash }) => deleteKey("credentials", hash), {
      discard: true,
    });
    return {
      key: Redacted.make(made.key),
      baseUrl: Redacted.make(DEFAULT_BASE_URL),
    };
  });

  const deleteKeys = Effect.fnUntraced(function* ({ name }: OpenRouterLocation) {
    if (!isNamedBySbx(name)) {
      return yield* ServiceError.refused(
        Services.OpenRouter,
        "delete",
        `sbx didn't make the key ${name}, so it doesn't delete it.`,
      );
    }
    const named = yield* keysNamed("delete", name);
    yield* Effect.forEach(named, ({ hash }) => deleteKey("delete", hash), { discard: true });
  });

  return {
    serviceId: Services.OpenRouter,
    settingsOf: (_operation, serviceAccountSettings) => Effect.succeed(serviceAccountSettings),
    locationOf,
    check,
    detect: Effect.succeed({}),
    settingChoices: () => Effect.succeed([]),
    find,
    create,
    status,
    credentials,
    delete: deleteKeys,
  };
};
