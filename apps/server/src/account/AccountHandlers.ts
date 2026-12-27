import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { Account } from "./Account.ts";

export const AccountHandlers = HttpApiBuilder.group(
  Api,
  "account",
  Effect.fn(function* (handlers) {
    const account = yield* Account;
    return handlers.handleAll({
      me: Effect.fn(function* () {
        return yield* account.me(yield* CurrentUser);
      }),
    });
  }),
).pipe(Layer.provide(Account.layer));
