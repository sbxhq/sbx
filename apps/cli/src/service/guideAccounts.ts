import { type GuideAccount, openSettingsToList } from "@sbx/contract";
import * as Effect from "effect/Effect";

import { SbxClient } from "../SbxClient.ts";

/**
 * The organization's accounts with what each key reaches for the settings it leaves open, for the
 * recipe guide. One that can't be listed now is left out: the guide names the command instead.
 */
export const guideAccounts = Effect.gen(function* () {
  const sbx = yield* SbxClient;
  const serviceAccounts = yield* sbx.call(sbx.client.service.accounts());
  return yield* Effect.forEach(
    serviceAccounts,
    Effect.fnUntraced(function* (serviceAccount) {
      const listed = yield* Effect.forEach(
        openSettingsToList(serviceAccount).filter(({ dependsOn }) => dependsOn === undefined),
        ({ setting }) =>
          sbx
            .call(
              sbx.client.service.openSettingChoices({
                params: { serviceAccountId: serviceAccount.id },
                payload: { setting, settings: {} },
              }),
            )
            .pipe(
              Effect.map((choices) => [{ setting, choices }]),
              Effect.orElseSucceed(() => []),
            ),
        { concurrency: "unbounded" },
      );
      const guideAccount: GuideAccount = { ...serviceAccount, choices: listed.flat() };
      return guideAccount;
    }),
    { concurrency: "unbounded" },
  );
});
