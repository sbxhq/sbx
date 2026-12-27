import { Api, checkRecipe, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { Repository } from "./Repository.ts";
import { Template } from "./Template.ts";

export const RepositoryHandlers = HttpApiBuilder.group(
  Api,
  "repository",
  Effect.fn(function* (handlers) {
    const repository = yield* Repository;
    const template = yield* Template;
    return handlers.handleAll({
      list: Effect.fn(function* () {
        const { organizationId } = yield* CurrentUser;
        return yield* repository.list(organizationId);
      }),
      add: Effect.fn(function* ({ payload }) {
        const { organizationId, userId } = yield* CurrentUser;
        return yield* repository.add(organizationId, userId, payload);
      }),
      get: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* repository.get(organizationId, params.repositoryId);
      }),
      remove: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* repository.remove(organizationId, params.repositoryId);
      }),
      changeConnection: Effect.fn(function* ({ params, payload }) {
        const { organizationId } = yield* CurrentUser;
        return yield* repository.changeConnection(
          organizationId,
          params.repositoryId,
          payload.connectionId,
        );
      }),
      changePreviewAccess: Effect.fn(function* ({ params, payload }) {
        const { organizationId } = yield* CurrentUser;
        return yield* repository.changePreviewAccess(
          organizationId,
          params.repositoryId,
          payload.previewAccess,
        );
      }),
      changePullRequestSandboxes: Effect.fn(function* ({ params, payload }) {
        const { organizationId } = yield* CurrentUser;
        return yield* repository.changePullRequestSandboxes(
          organizationId,
          params.repositoryId,
          payload.pullRequestSandboxes,
        );
      }),
      listBranches: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* repository.listBranches(organizationId, params.repositoryId);
      }),
      recipe: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* repository.recipe(organizationId, params.repositoryId);
      }),
      saveRecipe: Effect.fn(function* ({ params, payload }) {
        const { organizationId, userId } = yield* CurrentUser;
        return yield* repository.saveRecipe(organizationId, userId, params.repositoryId, payload);
      }),
      template: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* template.templateOf(organizationId, params.repositoryId);
      }),
      buildTemplate: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* template.buildTemplate(organizationId, params.repositoryId, false);
      }),
      refreshTemplate: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* template.buildTemplate(organizationId, params.repositoryId, true);
      }),
      templateLog: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* template.templateLog(organizationId, params.repositoryId);
      }),
      checkRecipe: ({ payload }) => Effect.succeed({ issues: checkRecipe(payload) }),
    });
  }),
).pipe(Layer.provide([Repository.layer, Template.layer]));
