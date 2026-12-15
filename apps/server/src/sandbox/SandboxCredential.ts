import * as Crypto from "node:crypto";

import { SandboxId } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { sameSignature } from "../connection/provider/signatures.ts";
import { ServerConfig } from "../ServerConfig.ts";

/** The key's own purpose, so it is derived for nothing else. */
const PURPOSE = "sbx sandbox credential";

const isSandboxId = Schema.is(SandboxId);

/**
 * What a sandbox's VM proves it is with: the sandbox id and an HMAC of it, under a key derived from
 * the auth secret for this alone. One per sandbox, since ids never repeat; nothing is stored, and it
 * counts while the sandbox exists.
 */
export class SandboxCredential extends Context.Service<SandboxCredential>()(
  "@sbx/server/sandbox/SandboxCredential",
  {
    make: Effect.gen(function* () {
      const { authSecret } = yield* ServerConfig;
      const key = Buffer.from(
        Crypto.hkdfSync("sha256", Redacted.value(authSecret), "", PURPOSE, 32),
      );
      const signatureOf = (sandboxId: string) =>
        Crypto.createHmac("sha256", key).update(sandboxId).digest("base64url");

      const credentialOf = (sandboxId: SandboxId) =>
        Redacted.make(`${sandboxId}.${signatureOf(sandboxId)}`);

      /** The sandbox it was made for; null when sbx didn't make it. */
      const sandboxOf = (credential: string) => {
        const separator = credential.lastIndexOf(".");
        const sandboxId = credential.slice(0, separator);
        if (separator === -1 || !isSandboxId(sandboxId)) return null;
        if (!sameSignature(credential.slice(separator + 1), signatureOf(sandboxId))) return null;
        return sandboxId;
      };

      return { credentialOf, sandboxOf };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(ServerConfig.layer));
}
