import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { RepositoryVariable } from "./RepositoryVariable.ts";

export const RepositoryVariableHandlers = HttpApiBuilder.group(
  Api,
  "repositoryVariable",
  Effect.fn(function* (handlers) {
    const repositoryVariable = yield* RepositoryVariable;
    return handlers.handleAll({
      repositoryVariables: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* repositoryVariable.list(organizationId, params.repositoryId);
      }),
      setRepositoryVariable: Effect.fn(function* ({ params, payload }) {
        const { organizationId, userId } = yield* CurrentUser;
        return yield* repositoryVariable.set(
          organizationId,
          userId,
          params.repositoryId,
          params.name,
          payload,
        );
      }),
      importRepositoryVariables: Effect.fn(function* ({ params, payload }) {
        const { organizationId, userId } = yield* CurrentUser;
        return yield* repositoryVariable.importVariables(
          organizationId,
          userId,
          params.repositoryId,
          payload,
        );
      }),
      removeRepositoryVariable: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* repositoryVariable.remove(organizationId, params.repositoryId, params.name);
      }),
    });
  }),
).pipe(Layer.provide(RepositoryVariable.layer));
