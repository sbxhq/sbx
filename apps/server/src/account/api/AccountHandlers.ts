import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { Account } from "./Account.ts";
import { AccountDeletion } from "./AccountDeletion.ts";

export const AccountHandlers = HttpApiBuilder.group(
  Api,
  "account",
  Effect.fn(function* (handlers) {
    const account = yield* Account;
    const accountDeletion = yield* AccountDeletion;
    return handlers.handleAll({
      me: Effect.fn(function* () {
        return yield* account.me(yield* CurrentUser);
      }),
      deletionCheck: Effect.fn(function* () {
        return yield* accountDeletion.check((yield* CurrentUser).userId);
      }),
      deleteAccount: Effect.fn(function* ({ payload }) {
        yield* accountDeletion.deleteAccount(yield* CurrentUser, payload.token);
      }),
    });
  }),
).pipe(Layer.provide(Account.layer), Layer.provide(AccountDeletion.layer));
