import * as Infisical from "@distilled.cloud/infisical";
import type * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { cachedSettled } from "../cache/settledCache.ts";
import { externalCalls, makeCircuitBreaker } from "../external/calls.ts";
import { InfisicalApprovalRequired, InfisicalError, isInfisicalNotFound } from "./errors.ts";
import { ROOT_SECRET_PATH, SecretName, SecretPath } from "./fields.ts";

const InfisicalConfig = Config.all({
  url: Config.String("SBX_INFISICAL_URL"),
  clientId: Config.String("SBX_INFISICAL_CLIENT_ID"),
  clientSecret: Config.Redacted("SBX_INFISICAL_CLIENT_SECRET"),
  projectId: Config.String("SBX_INFISICAL_PROJECT_ID"),
  environment: Config.String("SBX_INFISICAL_ENVIRONMENT"),
});

/** sbx logs in again this long before a token expires, so none expires during a call. */
const TOKEN_EXPIRY_MARGIN = Duration.minutes(1);

/** A folder is made under its parent: `/a/b` is `b` in `/a`. */
const parentAndName = (folderSecretPath: SecretPath) => {
  const lastSlash = folderSecretPath.lastIndexOf("/");
  return {
    parentSecretPath: SecretPath.make(folderSecretPath.slice(0, lastSlash) || ROOT_SECRET_PATH),
    folderName: folderSecretPath.slice(lastSlash + 1),
  };
};

const decodeSecretNames = Schema.decodeUnknownEffect(Schema.Array(SecretName));

/** sbx's secrets in Infisical, one folder per organization. */
export class SecretStore extends Context.Service<SecretStore>()("@sbx/server/secret/SecretStore", {
  make: Effect.gen(function* () {
    const config = yield* InfisicalConfig;
    const scope = { projectId: config.projectId, environment: config.environment };

    const asCall = externalCalls({
      name: "Infisical",
      context: Context.make(HttpClient.HttpClient, yield* HttpClient.HttpClient),
      callGuards: {
        circuitBreaker: yield* makeCircuitBreaker("Secret store"),
        circuitKey: config.url,
        whenUnauthorized: Effect.void,
      },
      failWith: (details) => new InfisicalError(details),
      isOwnError: Schema.is(InfisicalError),
    });

    const accessToken = yield* cachedSettled(
      Infisical.loginWithUniversalAuth({
        clientId: config.clientId,
        clientSecret: config.clientSecret,
      }).pipe(
        Effect.provideService(Infisical.Credentials, Effect.succeed({ apiBaseUrl: config.url })),
        asCall("login"),
      ),
      (exit) => {
        if (Exit.isFailure(exit)) return Duration.zero;
        return Duration.subtract(Duration.seconds(exit.value.expiresIn), TOKEN_EXPIRY_MARGIN);
      },
    );

    /** The login stays outside the call, so the two never wait on each other's circuit probe. */
    const asSignedInCall =
      (operation: string) =>
      <A, E extends Cause.YieldableError>(
        call: Effect.Effect<A, E, Infisical.Credentials | HttpClient.HttpClient>,
      ) =>
        Effect.flatMap(accessToken, (login) =>
          call.pipe(
            Effect.provideService(
              Infisical.Credentials,
              Effect.succeed({
                apiKey: login.accessToken,
                apiBaseUrl: config.url,
              }),
            ),
            asCall(operation),
          ),
        );

    const approvalRequired = new InfisicalApprovalRequired({
      message:
        "An approval policy covers sbx's identity. The secret changes once a person approves.",
    });

    /** The names of the secrets directly in the folder, sorted; never their values. */
    const listNames = Effect.fn("SecretStore.listNames")(function* (secretPath: SecretPath) {
      const answer = yield* Infisical.listSecretsV4({
        ...scope,
        secretPath,
        viewSecretValue: false,
        includeImports: false,
      }).pipe(asSignedInCall("listSecrets"));
      const secretNames = yield* decodeSecretNames(
        answer.secrets.map((secret) => Redacted.value(secret.secretKey)),
      );
      return secretNames.toSorted();
    });

    /** None when there is no such secret. */
    const get = Effect.fn("SecretStore.get")(
      function* (secretPath: SecretPath, secretName: SecretName) {
        // The value as stored: no `${…}` references expanded, no imported secrets.
        const answer = yield* Infisical.getSecretByNameV4({
          ...scope,
          secretName,
          secretPath,
          viewSecretValue: true,
          expandSecretReferences: false,
          includeImports: false,
        }).pipe(asSignedInCall("getSecret"));
        return Option.some(answer.secret.secretValue);
      },
      Effect.catchIf(isInfisicalNotFound, () => Effect.succeedNone),
    );

    const create = Effect.fn("SecretStore.create")(function* (
      secretPath: SecretPath,
      secretName: SecretName,
      value: Redacted.Redacted,
    ) {
      const answer = yield* Infisical.createSecretV4({
        ...scope,
        secretName,
        secretPath,
        secretValue: value,
      }).pipe(asSignedInCall("createSecret"));
      if ("approval" in answer) return yield* approvalRequired;
    });

    const update = Effect.fn("SecretStore.update")(function* (
      secretPath: SecretPath,
      secretName: SecretName,
      value: Redacted.Redacted,
    ) {
      const answer = yield* Infisical.updateSecretV4({
        ...scope,
        secretName,
        secretPath,
        secretValue: value,
      }).pipe(asSignedInCall("updateSecret"));
      if ("approval" in answer) return yield* approvalRequired;
    });

    const put = Effect.fn("SecretStore.put")(function* (
      secretPath: SecretPath,
      secretName: SecretName,
      value: Redacted.Redacted,
    ) {
      const storedSecret = yield* get(secretPath, secretName);
      if (Option.isNone(storedSecret)) return yield* create(secretPath, secretName, value);
      yield* update(secretPath, secretName, value);
    });

    /** Deleting a secret that does not exist succeeds. */
    const deleteSecret = Effect.fn("SecretStore.delete")(
      function* (secretPath: SecretPath, secretName: SecretName) {
        const answer = yield* Infisical.deleteSecretV4({ ...scope, secretName, secretPath }).pipe(
          asSignedInCall("deleteSecret"),
        );
        if ("approval" in answer) return yield* approvalRequired;
      },
      Effect.catchIf(isInfisicalNotFound, () => Effect.void),
    );

    /** Its parent folder must exist. */
    const createFolder = Effect.fn("SecretStore.createFolder")(function* (secretPath: SecretPath) {
      const { parentSecretPath, folderName } = parentAndName(secretPath);
      yield* Infisical.createSecretFolder({
        ...scope,
        path: parentSecretPath,
        name: folderName,
      }).pipe(asSignedInCall("createFolder"));
    });

    /** With every secret and folder in it; deleting a folder that does not exist succeeds. */
    const deleteFolder = Effect.fn("SecretStore.deleteFolder")(
      function* (secretPath: SecretPath) {
        const { parentSecretPath, folderName } = parentAndName(secretPath);
        yield* Infisical.deleteSecretFolder({
          ...scope,
          path: parentSecretPath,
          folderIdOrName: folderName,
          forceDelete: true,
        }).pipe(asSignedInCall("deleteFolder"));
      },
      Effect.catchIf(isInfisicalNotFound, () => Effect.void),
    );

    /** Succeeds when Infisical is reachable and accepts sbx's credentials. */
    const check = listNames(ROOT_SECRET_PATH).pipe(
      Effect.asVoid,
      Effect.withSpan("SecretStore.check"),
    );

    return {
      get,
      create,
      update,
      put,
      delete: deleteSecret,
      createFolder,
      deleteFolder,
      listNames,
      check,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(CircuitBreaker.layerStoreMemory()),
    Layer.provide(FetchHttpClient.layer),
  );
}
