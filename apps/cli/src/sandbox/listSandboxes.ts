import { letsIn } from "@sbx/contract";
import * as Effect from "effect/Effect";

import type { SbxClient } from "../SbxClient.ts";

/**
 * The organization's sandboxes, and those of them the person signed in gets into: the ones
 * `~/.ssh/config` lists.
 */
export const listSandboxes = Effect.fnUntraced(function* (sbxClient: SbxClient["Service"]) {
  const [sandboxes, me] = yield* Effect.all(
    [
      sbxClient.call(sbxClient.client.sandbox.list()),
      sbxClient.call(sbxClient.client.account.me()),
    ],
    { concurrency: "unbounded" },
  );
  const userId = me.user.id;
  return {
    sandboxes,
    userId,
    sandboxesToEnter: sandboxes.filter((sandboxDetails) => letsIn(sandboxDetails, userId)),
  };
});
