import * as Crypto from "node:crypto";

import { OperationId, SandboxId } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { sameSignature } from "../connection/provider/signatures.ts";
import { ServerConfig } from "../ServerConfig.ts";

/** Each key's own purpose, so it is derived for nothing else. */
const PURPOSE = "sbx sandbox credential";
const GUARD_PURPOSE = "sbx sandbox guard";

const isSandboxId = Schema.is(SandboxId);
const isOperationId = Schema.is(OperationId);

/**
 * What a sandbox's VM proves it is with: the sandbox id, the operation that started the VM and an
 * HMAC of both, under a key derived from the auth secret for this alone. Every create, resume and
 * restart writes a new one; nothing is stored, and the API takes it only while that start is the
 * sandbox's latest and it runs, so a copy taken from the VM stops working at the next pause.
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
      const guardKey = Buffer.from(
        Crypto.hkdfSync("sha256", Redacted.value(authSecret), "", GUARD_PURPOSE, 32),
      );

      const credentialOf = (sandboxId: SandboxId, operationId: OperationId) =>
        Redacted.make(`${sandboxId}.${operationId}.${signatureOf(`${sandboxId}.${operationId}`)}`);

      /** The sandbox and the start it was made for; null when sbx didn't make it. */
      const startOf = (credential: string) => {
        const [sandboxId, operationId, signature, ...rest] = credential.split(".");
        if (!isSandboxId(sandboxId) || !isOperationId(operationId) || signature === undefined) {
          return null;
        }
        if (rest.length > 0) return null;
        if (!sameSignature(signature, signatureOf(`${sandboxId}.${operationId}`))) return null;
        return { sandboxId, operationId };
      };

      /**
       * What the VM's SSH and process listeners ask of whoever reaches them, since a provider's
       * port can be public: websocat's path and process-compose's token, sent only by sbx.
       */
      const guardTokenOf = (sandboxId: SandboxId) =>
        Redacted.make(Crypto.createHmac("sha256", guardKey).update(sandboxId).digest("base64url"));

      return { credentialOf, startOf, guardTokenOf };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(ServerConfig.layer));
}
