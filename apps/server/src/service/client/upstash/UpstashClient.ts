import {
  KEY_PART_SEPARATOR,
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
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { CREATE_TIMEOUT, type CallGuards } from "../../../external/calls.ts";
import {
  type ServiceClient,
  ResourceStatusAtService,
  type ServiceLocation,
} from "../ServiceClient.ts";
import { ServiceError, answerExcerpt, serviceCalls } from "../ServiceError.ts";

const DEFAULT_BASE_URL = "https://api.upstash.com/v2";

/** The primary regions Upstash's Developer API takes, each on its cloud. */
const UPSTASH_REGIONS = {
  "us-east-1": { platform: "aws", label: "AWS US East (N. Virginia)" },
  "us-east-2": { platform: "aws", label: "AWS US East (Ohio)" },
  "us-west-1": { platform: "aws", label: "AWS US West (N. California)" },
  "us-west-2": { platform: "aws", label: "AWS US West (Oregon)" },
  "ca-central-1": { platform: "aws", label: "AWS Canada (Central)" },
  "eu-central-1": { platform: "aws", label: "AWS Europe (Frankfurt)" },
  "eu-west-1": { platform: "aws", label: "AWS Europe (Ireland)" },
  "eu-west-2": { platform: "aws", label: "AWS Europe (London)" },
  "sa-east-1": { platform: "aws", label: "AWS South America (São Paulo)" },
  "ap-south-1": { platform: "aws", label: "AWS Asia Pacific (Mumbai)" },
  "ap-northeast-1": { platform: "aws", label: "AWS Asia Pacific (Tokyo)" },
  "ap-southeast-1": { platform: "aws", label: "AWS Asia Pacific (Singapore)" },
  "ap-southeast-2": { platform: "aws", label: "AWS Asia Pacific (Sydney)" },
  "af-south-1": { platform: "aws", label: "AWS Africa (Cape Town)" },
  "us-central1": { platform: "gcp", label: "GCP US Central (Iowa)" },
  "us-east4": { platform: "gcp", label: "GCP US East (Virginia)" },
  "europe-west1": { platform: "gcp", label: "GCP Europe (Belgium)" },
  "asia-northeast1": { platform: "gcp", label: "GCP Asia Pacific (Tokyo)" },
} as const;

const UpstashRegion = Schema.Literals(Record.keys(UPSTASH_REGIONS));

/** An Upstash account's one setting: the primary region each sandbox's database is made in. */
const UpstashSettings = Schema.Struct({ region: UpstashRegion });
type UpstashSettings = typeof UpstashSettings.Type;

const UpstashLocation = Schema.Struct({ databaseId: Schema.String });
type UpstashLocation = typeof UpstashLocation.Type;

/** The states sbx acts on; any other (one Upstash is still setting up) reads as `other`. */
const DatabaseState = Schema.Literals(["active", "suspended", "other"]).pipe(
  Schema.catchDecoding(() => Effect.succeedSome<"other">("other")),
);

/**
 * A database as the Developer API answers it. Its password and REST token are left out while the
 * account's credential protection is on or the key is read-only.
 */
const Database = Schema.Struct({
  database_id: Schema.String,
  database_name: Schema.String,
  state: Schema.optionalKey(DatabaseState),
  endpoint: Schema.optionalKey(Schema.String),
  port: Schema.optionalKey(Schema.Finite),
  password: Schema.optionalKey(Schema.String),
  rest_token: Schema.optionalKey(Schema.String),
});
type Database = typeof Database.Type;

/** A database is named `sbx-` and its resource id's random part, which nothing else is called. */
const databaseNameOf = (serviceResourceId: ServiceResourceId) =>
  `sbx-${serviceResourceId.slice(serviceResourceId.lastIndexOf("_") + 1)}`;

const isNamedBySbx = (databaseName: string) =>
  /^sbx-[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(databaseName);

const failure = (
  operation: string,
  failureDetails: Pick<ServiceError, "failure" | "retryable" | "message">,
) => new ServiceError({ serviceId: Services.Upstash, operation, ...failureDetails });

/**
 * Upstash answers a wrong email or key with a 401. A 403 refuses this call, not the key: a read-only
 * key writing, or an account (made through a marketplace) the Developer API doesn't serve.
 */
const failureOfStatus = (operation: string, status: number, body: string) => {
  if (status === 401) {
    return failure(operation, {
      failure: "unauthorized",
      retryable: false,
      message: "Upstash refused the email and API key.",
    });
  }
  if (status === 404) {
    return failure(operation, { failure: "not-found", retryable: false, message: body });
  }
  if (status === 429 || status >= 500) {
    return failure(operation, { failure: "unavailable", retryable: true, message: body });
  }
  return ServiceError.refused(Services.Upstash, operation, body);
};

const settingsOf = (operation: string, serviceAccountSettings: AccountSettings) =>
  Schema.decodeUnknownEffect(UpstashSettings)(serviceAccountSettings).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Upstash,
        operation,
        "Choose the region sbx makes databases in.",
        "region",
      ),
    ),
  );

const decoded =
  <A, I>(operation: string, answer: Schema.Codec<A, I>) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    HttpClientResponse.schemaBodyJson(answer)(response).pipe(
      Effect.mapError(() =>
        failure(operation, {
          failure: "unknown",
          retryable: false,
          message: "Upstash answered in a shape sbx doesn't know.",
        }),
      ),
    );

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(UpstashLocation)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.Upstash,
        operation,
        "The resource's recorded location isn't an Upstash database.",
      ),
    ),
  );

/**
 * An empty Redis database per sandbox, in the region the account names. The Developer API is called
 * directly, through the same call layer as every service: distilled has no Upstash SDK.
 */
export const UpstashClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.Upstash, UpstashSettings, UpstashLocation> => {
  const asServiceCall = serviceCalls(Services.Upstash, Context.empty(), configuration.callGuards);
  const baseUrl = configuration.baseUrl ?? DEFAULT_BASE_URL;
  const [email = "", apiKey = ""] = Redacted.value(configuration.apiKey).split(KEY_PART_SEPARATOR);

  /** Sends one request with the key; a status other than 2xx is a `ServiceError`. */
  const send = (operation: string, request: HttpClientRequest.HttpClientRequest) =>
    configuration.httpClient
      .execute(HttpClientRequest.basicAuth(request, email, Redacted.make(apiKey)))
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

  const databases = (operation: string) =>
    send(operation, HttpClientRequest.get(`${baseUrl}/redis/databases`)).pipe(
      Effect.flatMap(decoded(operation, Schema.Array(Database))),
      asServiceCall(operation),
    );

  const databaseOf = (operation: string, { databaseId }: UpstashLocation) =>
    send(operation, HttpClientRequest.get(`${baseUrl}/redis/database/${databaseId}`)).pipe(
      Effect.flatMap(decoded(operation, Database)),
      Effect.asSome,
      Effect.catchIf(
        (serviceError) => serviceError.failure === "not-found",
        () => Effect.succeedNone,
      ),
      asServiceCall(operation),
    );

  const check = () => databases("check").pipe(Effect.asVoid);

  const find = Effect.fnUntraced(function* (
    _anyUpstashSettings: UpstashSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const name = databaseNameOf(serviceResourceId);
    const listed = yield* databases("find");
    return Option.fromNullishOr(listed.find(({ database_name }) => database_name === name)).pipe(
      Option.map(({ database_id }) => ({ databaseId: database_id })),
    );
  });

  const create = Effect.fnUntraced(function* (
    { region }: UpstashSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const created = yield* send(
      "create",
      HttpClientRequest.post(`${baseUrl}/redis/database`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          database_name: databaseNameOf(serviceResourceId),
          platform: UPSTASH_REGIONS[region].platform,
          primary_region: region,
          tls: true,
        }),
      ),
    ).pipe(Effect.flatMap(decoded("create", Database)), asServiceCall("create", CREATE_TIMEOUT));
    return { databaseId: created.database_id };
  });

  const status = Effect.fnUntraced(function* (upstashLocation: UpstashLocation) {
    const database = yield* databaseOf("status", upstashLocation);
    if (Option.isNone(database)) return ResourceStatusAtService.Gone();
    if (database.value.state === "suspended") {
      return ResourceStatusAtService.Failed({ message: "Upstash suspended the database." });
    }
    if (database.value.state === "active") return ResourceStatusAtService.Ready();
    return ResourceStatusAtService.Creating();
  });

  const credentials = Effect.fnUntraced(function* (upstashLocation: UpstashLocation) {
    const database = yield* databaseOf("credentials", upstashLocation);
    if (Option.isNone(database)) {
      return yield* ServiceError.refused(Services.Upstash, "credentials", "The database is gone.");
    }
    const { endpoint, port, password, rest_token }: Database = database.value;
    if (password === undefined || rest_token === undefined) {
      return yield* ServiceError.refused(
        Services.Upstash,
        "credentials",
        "Upstash withheld the database's password: turn off credential protection, or use a key that isn't read-only.",
      );
    }
    if (endpoint === undefined || endpoint === "") {
      return yield* ServiceError.refused(
        Services.Upstash,
        "credentials",
        "Upstash answered no endpoint for the database.",
      );
    }
    // The endpoint is a host, or only its first label.
    let host = endpoint;
    if (!endpoint.includes(".")) host = `${endpoint}.upstash.io`;
    const redisPort = String(port ?? 6379);
    return {
      url: Redacted.make(`rediss://default:${encodeURIComponent(password)}@${host}:${redisPort}`),
      host: Redacted.make(host),
      port: Redacted.make(redisPort),
      password: Redacted.make(password),
      restUrl: Redacted.make(`https://${host}`),
      restToken: Redacted.make(rest_token),
    };
  });

  const deleteDatabase = Effect.fnUntraced(function* (upstashLocation: UpstashLocation) {
    const database = yield* databaseOf("delete", upstashLocation);
    if (Option.isNone(database)) return;
    if (!isNamedBySbx(database.value.database_name)) {
      return yield* ServiceError.refused(
        Services.Upstash,
        "delete",
        `sbx didn't make the database ${database.value.database_name}, so it doesn't delete it.`,
      );
    }
    yield* send(
      "delete",
      HttpClientRequest.delete(`${baseUrl}/redis/database/${upstashLocation.databaseId}`),
    ).pipe(
      Effect.catchIf(
        (serviceError) => serviceError.failure === "not-found",
        () => Effect.void,
      ),
      asServiceCall("delete"),
    );
  });

  return {
    serviceId: Services.Upstash,
    settingsOf,
    locationOf,
    check,
    detect: Effect.succeed({}),
    settingChoices: () => Effect.succeed([]),
    find,
    create,
    status,
    credentials,
    delete: deleteDatabase,
  };
};
