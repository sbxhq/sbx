import * as Redacted from "effect/Redacted";
import * as Crypto from "node:crypto";

// A vendor passes its environment to sbx-dispatch. It only needs authority over its own jobs.
export const dispatchKeyOf = (controllersKey: Redacted.Redacted, accountId: string) =>
  Redacted.make(
    Crypto.createHmac("sha256", Redacted.value(controllersKey))
      .update("dispatch:" + accountId)
      .digest("base64url"),
  );
