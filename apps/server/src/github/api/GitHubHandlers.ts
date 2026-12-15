import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { GitHub } from "../GitHub.ts";
import { GitHubEvents } from "./GitHubEvents.ts";

export const GitHubHandlers = HttpApiBuilder.group(
  Api,
  "github",
  Effect.fn(function* (handlers) {
    const github = yield* GitHub;
    const githubEvents = yield* GitHubEvents;
    return handlers.handleAll({
      getLinkedGitHubAccount: Effect.fn(function* () {
        return yield* github.linkedAccount((yield* CurrentUser).userId);
      }),
      searchGitHubRepositories: Effect.fn(function* ({ query }) {
        return yield* github.searchRepositories((yield* CurrentUser).userId, query.query ?? "");
      }),
      getGitHubApp: () => github.githubApp,
      receiveGitHubEvent: Effect.fn(function* ({ request }) {
        const body = yield* request.text.pipe(Effect.orDie);
        return yield* githubEvents.receiveEvent({ headers: request.headers, body });
      }),
    });
  }),
).pipe(Layer.provide(GitHub.layer), Layer.provide(GitHubEvents.layer));
