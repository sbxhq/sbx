import {
  Api,
  CurrentUser,
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  type SandboxAction,
  type SandboxId,
} from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { Sandbox } from "./Sandbox.ts";

export const SandboxHandlers = HttpApiBuilder.group(
  Api,
  "sandbox",
  Effect.fn(function* (handlers) {
    const sandbox = yield* Sandbox;
    const act = (sandboxAction: SandboxAction) =>
      Effect.fn(function* ({ params }: { readonly params: { readonly sandboxId: SandboxId } }) {
        const { userId, organizationId, role } = yield* CurrentUser;
        return yield* sandbox.act({
          organizationId,
          sandboxId: params.sandboxId,
          action: sandboxAction,
          actingMember: { userId, role },
        });
      });
    return handlers.handleAll({
      list: Effect.fn(function* () {
        const { organizationId } = yield* CurrentUser;
        return yield* sandbox.list(organizationId);
      }),
      create: Effect.fn(function* ({ payload }) {
        const { userId, organizationId } = yield* CurrentUser;
        yield* sandbox.requireServices(organizationId, payload.repositoryId);
        return yield* sandbox.create({
          organizationId,
          userId,
          repositoryId: payload.repositoryId,
          branch: payload.branch ?? null,
          name: payload.name,
          timeZone: payload.timeZone,
          idleTimeoutMinutes: payload.idleTimeoutMinutes ?? DEFAULT_IDLE_TIMEOUT_MINUTES,
        });
      }),
      get: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* sandbox.get(organizationId, params.sandboxId);
      }),
      history: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* sandbox.history(organizationId, params.sandboxId);
      }),
      changeIdleTimeout: Effect.fn(function* ({ params, payload }) {
        const { userId, organizationId, role } = yield* CurrentUser;
        return yield* sandbox.changeIdleTimeout(
          organizationId,
          params.sandboxId,
          payload.idleTimeoutMinutes,
          { userId, role },
        );
      }),
      pause: act("pause"),
      resume: act("resume"),
      restart: act("restart"),
      delete: act("delete"),
      getSandboxGitHubAccess: Effect.fn(function* ({ headers }) {
        return yield* sandbox.githubAccess(headers.authorization);
      }),
    });
  }),
).pipe(Layer.provide(Sandbox.layer));
