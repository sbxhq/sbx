import { Providers } from "@sbx/contract";
import * as Schema from "effect/Schema";

import {
  type FakeAnswer,
  type FakeRequest,
  type FakeVm,
  type FakeWorld,
  json,
  type ProviderFake,
  type ProviderSpec,
} from "./providers-harness.ts";

/**
 * A fake of Boat's sandbox API (https://boat.dev/api/v1, as distilled's `@distilled.cloud/boat-dev`
 * documents each operation from Boat's OpenAPI), as far as a sandbox's lifecycle goes:
 *
 * - `POST /sandboxes` with an `Idempotency-Key`: "the first request creates the sandbox and binds it
 *   to the key; every later request with the same account, key, and request body returns that same
 *   sandbox instead of creating a second … reusing a key with a different body returns `409`
 *   `idempotency_key_reused`". Its `labels` are key-value pairs.
 * - `GET /sandboxes/{sandboxId}` answers `{ sandbox }`; `cancelled` "is terminal … then answers
 *   404"; a deleted sandbox is a 404.
 * - `GET /sandboxes?label=key=value` ("Repeat it to require several labels") lists the account's
 *   sandboxes a page at a time, `pageInfo.nextCursor` naming the next page.
 * - `POST /sandboxes/{sandboxId}/stop` stops by archiving the disk (`archiving`, then `archived`);
 *   Boat accepts a stop while archiving or archived (the client's comment).
 * - `POST /sandboxes/{sandboxId}/resume` restores the archive: the sandbox is `ready` before every
 *   file is on its disk (`hydrated` false until then); Boat accepts a resume mid-archive and of a
 *   running sandbox (the client's comment).
 * - `DELETE /sandboxes/{sandboxId}` needs `X-Ascii-Confirm-Delete` with the same id; 404 for one
 *   that is gone.
 *
 * `ready, hydrating` stands for `ready` with `hydrated: false`, which a resumed sandbox passes
 * through.
 */

const HYDRATING = "ready, hydrating";

const STATES = {
  init: "starting",
  provisioning: "starting",
  provisioned: "starting",
  cloning: "starting",
  [HYDRATING]: "starting",
  ready: "running",
  idle: "running",
  running: "running",
  archiving: "pausing",
  archived: "paused",
  error: "failed",
} as const;

const RUNNING_STATES = new Set(["ready", "idle", "running", HYDRATING]);
const STARTING_STATES = new Set(["init", "provisioning", "provisioned", "cloning", HYDRATING]);

/** The fake's page size, small so a listing of a few VMs crosses a page. */
const PAGE_SIZE = 3;

const CreateBody = Schema.Struct({
  labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
const decodeCreateBody = Schema.decodeUnknownSync(Schema.fromJsonString(CreateBody));

type Sandbox = {
  readonly id: string;
  readonly labels: Readonly<Record<string, string>>;
  state: string;
  readonly origin: number;
};

const failure = (status: number, code: string, message: string) =>
  json(status, {
    ok: false,
    type: "error",
    status,
    code,
    message,
    requestId: "request",
    error: { code, message, status },
  });
const notFound = () => failure(404, "not_found", "Sandbox not found");

const makeBoatFake = (fakeWorld: FakeWorld): ProviderFake => {
  const sandboxes = new Map<string, Sandbox>();
  const idempotency = new Map<string, { readonly body: string; readonly id: string }>();
  let nextId = 1;

  const sandboxAnswer = (sandbox: Sandbox) => {
    let state = sandbox.state;
    if (state === HYDRATING) state = "ready";
    return { id: sandbox.id, state, labels: sandbox.labels, hydrated: sandbox.state !== HYDRATING };
  };
  const actionAnswer = (sandbox: Sandbox) =>
    json(200, { ok: true, type: "sandbox", id: sandbox.id, status: sandboxAnswer(sandbox).state });

  const add = (labels: Readonly<Record<string, string>>, state: string, origin: number) => {
    const sandbox: Sandbox = { id: `bx_${nextId}`, labels, state, origin };
    nextId += 1;
    sandboxes.set(sandbox.id, sandbox);
    return sandbox;
  };

  const create = (fakeRequest: FakeRequest): FakeAnswer => {
    const key = fakeRequest.headers["idempotency-key"] ?? "";
    const earlier = idempotency.get(key);
    if (earlier !== undefined && earlier.body !== fakeRequest.body) {
      return failure(409, "idempotency_key_reused", "The key was used with another body");
    }
    const sandbox =
      sandboxes.get(earlier?.id ?? "") ??
      add(decodeCreateBody(fakeRequest.body).labels ?? {}, "provisioning", fakeWorld.step);
    if (key !== "") idempotency.set(key, { body: fakeRequest.body, id: sandbox.id });
    return json(200, {
      ok: true,
      type: "sandbox",
      status: "created",
      ttlSeconds: 86_400,
      sandbox: sandboxAnswer(sandbox),
    });
  };

  const list = (url: URL) => {
    const labels = url.searchParams.getAll("label").map((pair) => pair.split("="));
    const listed = [...sandboxes.values()].filter(
      (sandbox) =>
        sandbox.state !== "cancelled" &&
        labels.every(([key = "", value]) => sandbox.labels[key] === value),
    );
    const limit = Number(url.searchParams.get("limit") ?? String(PAGE_SIZE));
    const offset = Number(url.searchParams.get("cursor") ?? "0");
    const hasMore = offset + limit < listed.length;
    let nextCursor: string | null = null;
    if (hasMore) nextCursor = String(offset + limit);
    return json(200, {
      ok: true,
      type: "sandboxes",
      sandboxes: listed.slice(offset, offset + limit).map(sandboxAnswer),
      pageInfo: { nextCursor, hasMore, limit },
    });
  };

  const answer = (fakeRequest: FakeRequest): FakeAnswer => {
    if (fakeRequest.headers["authorization"] !== `Bearer ${providersBoat.apiKey}`) {
      return failure(401, "unauthorized", "Invalid API key");
    }
    const path = fakeRequest.url.pathname.split("/").filter((part) => part !== "");
    const [collection, id, action] = path.slice(2);
    if (collection !== "sandboxes") return notFound();
    if (id === undefined && fakeRequest.method === "POST") return create(fakeRequest);
    if (id === undefined) return list(fakeRequest.url);
    const sandbox = sandboxes.get(id);
    if (sandbox === undefined || sandbox.state === "cancelled") return notFound();
    if (action === undefined && fakeRequest.method === "GET") {
      return json(200, { ok: true, type: "sandbox", sandbox: sandboxAnswer(sandbox) });
    }
    if (action === undefined && fakeRequest.method === "DELETE") {
      if (fakeRequest.headers["x-ascii-confirm-delete"] !== id) {
        return failure(400, "confirm_delete", "X-Ascii-Confirm-Delete must repeat the sandbox id");
      }
      sandboxes.delete(id);
      return json(200, {
        ok: true,
        type: "deletion",
        operation: {
          id: `del_${id}`,
          kind: "sandbox",
          targetId: id,
          reason: "api",
          status: "completed",
          attemptCount: 1,
          requestedAt: "2026-12-24T00:00:00Z",
          completedAt: "2026-12-24T00:00:01Z",
        },
      });
    }
    if (action === "stop") {
      if (RUNNING_STATES.has(sandbox.state)) sandbox.state = "archiving";
      if (sandbox.state !== "archiving" && sandbox.state !== "archived") {
        return failure(409, "conflict", `The sandbox is ${sandbox.state}`);
      }
      return actionAnswer(sandbox);
    }
    if (action === "resume") {
      if (sandbox.state === "archived" || sandbox.state === "archiving") sandbox.state = HYDRATING;
      if (!RUNNING_STATES.has(sandbox.state)) {
        return failure(409, "conflict", `The sandbox is ${sandbox.state}`);
      }
      return actionAnswer(sandbox);
    }
    return notFound();
  };

  return {
    answer,
    vms: () =>
      [...sandboxes.values()].map((sandbox): FakeVm => ({
        externalId: sandbox.id,
        label: sandbox.labels["sbx"] ?? null,
        native: sandbox.state,
        origin: sandbox.origin,
      })),
    seed: ({ label, native, origin }) => {
      let labels: Record<string, string> = { owner: "a person" };
      if (label !== null) labels = { sbx: label };
      return add(labels, native, origin).id;
    },
    setNative: (externalId, native) => {
      const sandbox = sandboxes.get(externalId);
      if (sandbox !== undefined) sandbox.state = native;
    },
    settle: () => {
      for (const sandbox of sandboxes.values()) {
        if (STARTING_STATES.has(sandbox.state)) sandbox.state = "ready";
        if (sandbox.state === "archiving") sandbox.state = "archived";
      }
    },
  };
};

export const providersBoat: ProviderSpec = {
  providerId: Providers.Boat,
  apiKey: "boat_test_key",
  settings: {},
  image: "sbx-base",
  states: STATES,
  gone: ["cancelled"],
  running: "ready",
  paused: "archived",
  createKey: true,
  neverExisted: "bx_0",
  makeFake: makeBoatFake,
};
