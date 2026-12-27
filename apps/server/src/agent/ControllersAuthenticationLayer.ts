import { ControllersAuthentication, ControllersKeyRefused } from "@sbx/contract";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Crypto from "node:crypto";

import { ServerConfig } from "../ServerConfig.ts";
import { dispatchKeyOf } from "./dispatchKeyOf.ts";

/** Endpoints about one account, which take that account's dispatch key. */
const AccountEndpoint = Schema.Literals([
  "accountSessionTypes",
  "controllerCredentials",
  "reportAccountControllers",
  "runAgentJob",
]);

/** Hashed first, so comparing keys of different lengths takes as long as equal ones. */
const digestOf = (key: string) => Crypto.createHash("sha256").update(key).digest();

export const ControllersAuthenticationLayer = Layer.effect(
  ControllersAuthentication,
  Effect.gen(function* () {
    const { controllersKey } = yield* ServerConfig;

    return ControllersAuthentication.of(
      Effect.fn("ControllersAuthentication")(function* (httpEffect, { endpoint }) {
        const request = yield* HttpServerRequest.HttpServerRequest;
        let acceptedKeys = [controllersKey];
        if (Schema.is(AccountEndpoint)(endpoint.identifier)) {
          const { agentAccountId } = yield* HttpRouter.params;
          if (!agentAccountId)
            return yield* new ControllersKeyRefused({ message: "Missing agent account." });
          const dispatchKey = dispatchKeyOf(controllersKey, agentAccountId);
          acceptedKeys = [dispatchKey];
          // The Compose supervisor asks with its own key; a container running one account, with that account's.
          if (endpoint.identifier === "controllerCredentials") {
            acceptedKeys = [controllersKey, dispatchKey];
          }
        }
        const presented = digestOf((request.headers.authorization ?? "").replace(/^Bearer /u, ""));
        const matches = acceptedKeys.map((acceptedKey) =>
          Crypto.timingSafeEqual(presented, digestOf(Redacted.value(acceptedKey))),
        );
        if (!matches.includes(true)) {
          return yield* new ControllersKeyRefused({
            message: "Invalid credentials for this controller request.",
          });
        }
        return yield* httpEffect;
      }),
    );
  }),
).pipe(Layer.provide(ServerConfig.layer));
