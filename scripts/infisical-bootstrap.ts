import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

export class InfisicalBootstrapError extends Schema.TaggedError<InfisicalBootstrapError>()(
  "InfisicalBootstrapError",
  { step: Schema.String, message: Schema.String },
) {}

const ErrorResponse = Schema.Struct({ message: Schema.optional(Schema.String) });

const describe = (status: number, detail: string) => {
  if (detail === "") return `Infisical answered ${status}`;
  return `Infisical answered ${status}: ${detail}`;
};

const fail = (step: string, response: HttpClientResponse.HttpClientResponse) =>
  HttpClientResponse.schemaBodyJson(ErrorResponse)(response).pipe(
    Effect.map((body) => body.message ?? ""),
    Effect.orElseSucceed(() => ""),
    Effect.flatMap((detail) =>
      Effect.fail(
        new InfisicalBootstrapError({
          step,
          message: describe(response.status, detail),
        }),
      ),
    ),
  );

const decode =
  <S extends Schema.Constraint>(step: string, schema: S) =>
  (response: HttpClientResponse.HttpClientResponse) => {
    if (response.status !== 200) return fail(step, response);
    return HttpClientResponse.schemaBodyJson(schema)(response).pipe(
      Effect.mapError(
        () =>
          new InfisicalBootstrapError({
            step,
            message: "Infisical's answer did not have the expected shape",
          }),
      ),
    );
  };

const makeClient = Effect.fnUntraced(function* (url: string, token?: Redacted.Redacted) {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.mapRequest(
      flow(
        HttpClientRequest.prependUrl(url.replace(/\/$/u, "")),
        HttpClientRequest.acceptJson,
        (request) => {
          if (token === undefined) return request;
          return HttpClientRequest.bearerToken(request, token);
        },
      ),
    ),
  );

  const send = (step: string, request: HttpClientRequest.HttpClientRequest) =>
    client.execute(request).pipe(
      Effect.mapError(
        (error) =>
          new InfisicalBootstrapError({
            step,
            message: `Could not reach Infisical: ${error.message}`,
          }),
      ),
    );

  const call = <S extends Schema.Constraint>(
    step: string,
    request: HttpClientRequest.HttpClientRequest,
    schema: S,
  ) => Effect.flatMap(send(step, request), decode(step, schema));

  return { send, call };
});

export const isInitialized = Effect.fn("InfisicalBootstrap.isInitialized")(function* (url: string) {
  const { call } = yield* makeClient(url);
  const body = yield* call(
    "read instance state",
    HttpClientRequest.get("/api/v1/admin/config"),
    Schema.Struct({ config: Schema.Struct({ initialized: Schema.Boolean }) }),
  );
  return body.config.initialized;
});

/** Only works once per instance. */
export const bootstrapInstance = Effect.fn("InfisicalBootstrap.bootstrapInstance")(function* (
  url: string,
  admin: { email: string; password: Redacted.Redacted; organization: string },
) {
  const { call } = yield* makeClient(url);
  const body = yield* call(
    "create the instance admin",
    HttpClientRequest.post("/api/v1/admin/bootstrap").pipe(
      HttpClientRequest.bodyJsonUnsafe({
        email: admin.email,
        password: Redacted.value(admin.password),
        organization: admin.organization,
      }),
    ),
    Schema.Struct({
      organization: Schema.Struct({ id: Schema.String }),
      identity: Schema.Struct({ credentials: Schema.Struct({ token: Schema.String }) }),
    }),
  );
  return {
    organizationId: body.organization.id,
    adminToken: Redacted.make(body.identity.credentials.token),
  };
});

const Project = Schema.Struct({
  id: Schema.String,
  environments: Schema.Array(Schema.Struct({ slug: Schema.String })),
});

const UniversalAuth = Schema.Struct({
  identityUniversalAuth: Schema.Struct({ clientId: Schema.String }),
});

export const ensureServerAccess = Effect.fn("InfisicalBootstrap.ensureServerAccess")(function* (
  url: string,
  adminToken: Redacted.Redacted,
  options: {
    organizationId: string;
    projectName: string;
    projectSlug: string;
    environment: string;
    identityName: string;
  },
) {
  const { send, call } = yield* makeClient(url, adminToken);

  const existingProject = yield* send(
    "find the project",
    HttpClientRequest.get(`/api/v1/projects/slug/${options.projectSlug}`),
  );
  const createProject = call(
    "create the project",
    HttpClientRequest.post("/api/v1/projects").pipe(
      HttpClientRequest.bodyJsonUnsafe({
        projectName: options.projectName,
        slug: options.projectSlug,
        type: "secret-manager",
        shouldCreateDefaultEnvs: false,
      }),
    ),
    Schema.Struct({ project: Project }),
  ).pipe(Effect.map((created) => created.project));
  let project: typeof Project.Type;
  if (existingProject.status === 404) {
    project = yield* createProject;
  } else {
    project = yield* decode("find the project", Project)(existingProject);
  }

  if (!project.environments.some((environment) => environment.slug === options.environment)) {
    yield* call(
      "create the environment",
      HttpClientRequest.post(`/api/v1/projects/${project.id}/environments`).pipe(
        HttpClientRequest.bodyJsonUnsafe({ name: options.environment, slug: options.environment }),
      ),
      Schema.Struct({ environment: Schema.Struct({ id: Schema.String }) }),
    );
  }

  const identities = yield* call(
    "find the identity",
    HttpClientRequest.get("/api/v1/identities").pipe(
      HttpClientRequest.setUrlParams({ orgId: options.organizationId }),
    ),
    Schema.Struct({
      identities: Schema.Array(
        Schema.Struct({ identity: Schema.Struct({ id: Schema.String, name: Schema.String }) }),
      ),
    }),
  );
  const existingIdentity = identities.identities.find(
    ({ identity }) => identity.name === options.identityName,
  );
  const createIdentity = call(
    "create the identity",
    HttpClientRequest.post("/api/v1/identities").pipe(
      HttpClientRequest.bodyJsonUnsafe({
        name: options.identityName,
        organizationId: options.organizationId,
        role: "no-access",
      }),
    ),
    Schema.Struct({ identity: Schema.Struct({ id: Schema.String }) }),
  ).pipe(Effect.map((created) => created.identity.id));
  const identityId = existingIdentity?.identity.id ?? (yield* createIdentity);

  const existingAuth = yield* send(
    "find Universal Auth",
    HttpClientRequest.get(`/api/v1/auth/universal-auth/identities/${identityId}`),
  );
  const attachUniversalAuth = call(
    "attach Universal Auth",
    HttpClientRequest.post(`/api/v1/auth/universal-auth/identities/${identityId}`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ accessTokenTTL: 3600, accessTokenMaxTTL: 3600 }),
    ),
    UniversalAuth,
  );
  let universalAuth: typeof UniversalAuth.Type;
  if (existingAuth.status === 200) {
    universalAuth = yield* decode("find Universal Auth", UniversalAuth)(existingAuth);
  } else {
    universalAuth = yield* attachUniversalAuth;
  }

  const membership = yield* send(
    "find the project membership",
    HttpClientRequest.get(`/api/v1/projects/${project.id}/memberships/identities/${identityId}`),
  );
  if (membership.status !== 200) {
    yield* call(
      "add the identity to the project",
      HttpClientRequest.post(
        `/api/v1/projects/${project.id}/memberships/identities/${identityId}`,
      ).pipe(HttpClientRequest.bodyJsonUnsafe({ role: "member" })),
      Schema.Struct({ identityMembership: Schema.Struct({ id: Schema.String }) }),
    );
  }

  const secret = yield* call(
    "issue a client secret",
    HttpClientRequest.post(
      `/api/v1/auth/universal-auth/identities/${identityId}/client-secrets`,
    ).pipe(HttpClientRequest.bodyJsonUnsafe({ description: "sbx server" })),
    Schema.Struct({ clientSecret: Schema.String }),
  );

  return {
    projectId: project.id,
    clientId: universalAuth.identityUniversalAuth.clientId,
    clientSecret: Redacted.make(secret.clientSecret),
  };
});

export const canSignIn = Effect.fn("InfisicalBootstrap.canSignIn")(function* (
  url: string,
  clientId: string,
  clientSecret: Redacted.Redacted,
) {
  const { send } = yield* makeClient(url);
  const response = yield* send(
    "sign in",
    HttpClientRequest.post("/api/v1/auth/universal-auth/login").pipe(
      HttpClientRequest.bodyJsonUnsafe({ clientId, clientSecret: Redacted.value(clientSecret) }),
    ),
  );
  return response.status === 200;
});

export const run = <A>(effect: Effect.Effect<A, InfisicalBootstrapError, HttpClient.HttpClient>) =>
  Effect.runPromise(effect.pipe(Effect.provide(FetchHttpClient.layer)));
