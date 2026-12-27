import { Providers } from "@sbx/contract";
import * as Schema from "effect/Schema";

import {
  type FakeRequest,
  type FakeVm,
  type FakeWorld,
  json,
  type ProviderFake,
  type ProviderSpec,
} from "./providers-harness.ts";

/**
 * A fake of Superserve's sandbox API (https://docs.superserve.ai/api-reference, its OpenAPI at
 * https://api.superserve.ai/openapi.yaml), as far as a sandbox's lifecycle goes:
 *
 * - `POST /sandboxes` with an `Idempotency-Key`: "a retry with the same key and body within 24 hours
 *   returns the sandbox the first request created (200) instead of creating another … if its
 *   sandbox has since been deleted, the retry returns 404".
 * - `GET /sandboxes/{id}` answers the sandbox, and 404 once it is deleted ("Deletion destroys the
 *   sandbox; GET then returns 404").
 * - `GET /sandboxes?metadata.<key>=<value>` lists the team's sandboxes whose metadata has every
 *   pair, compared as exact strings; "a listing covers the sandboxes the team still has".
 * - `DELETE /sandboxes/{id}`: 204, or 404 for one that is gone.
 * - `POST /sandboxes/{id}/pause`: "pausing a sandbox that is already paused returns 204; one already
 *   pausing returns 202"; with `Prefer: respond-async` an active one answers 202 and pauses in the
 *   background. Anything else is a 409 `conflict`.
 * - `POST /sandboxes/{id}/resume`: "resuming a sandbox that is already active returns 200 with it";
 *   "a pause still finishing is waited out briefly before the resume"; a sandbox "in a state that
 *   cannot be resumed (for example failed)" is a 409 `conflict`.
 */

const STATES = {
  starting: "starting",
  active: "running",
  pausing: "pausing",
  paused: "paused",
  resuming: "starting",
  migrating: "starting",
  failed: "failed",
} as const;

const CreateBody = Schema.Struct({
  name: Schema.String,
  metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
const decodeCreateBody = Schema.decodeUnknownSync(Schema.fromJsonString(CreateBody));

type Sandbox = {
  readonly id: string;
  readonly metadata: Readonly<Record<string, string>>;
  status: string;
  origin: number;
};

const conflict = (message: string) => json(409, { error: { code: "conflict", message } });
const notFound = () => json(404, { error: { code: "not_found", message: "sandbox not found" } });

const makeSuperserveFake = (fakeWorld: FakeWorld): ProviderFake => {
  const sandboxes = new Map<string, Sandbox>();
  const idempotency = new Map<string, { readonly body: string; readonly id: string }>();
  let nextId = 1;

  const answerOf = (sandbox: Sandbox) => ({
    id: sandbox.id,
    status: sandbox.status,
    metadata: sandbox.metadata,
    access_token: `token-${sandbox.id}`,
  });

  const add = (metadata: Readonly<Record<string, string>>, status: string, origin: number) => {
    const id = `ss-${nextId}`;
    nextId += 1;
    sandboxes.set(id, { id, metadata, status, origin });
    return id;
  };

  const create = (fakeRequest: FakeRequest) => {
    const key = fakeRequest.headers["idempotency-key"];
    const { metadata } = decodeCreateBody(fakeRequest.body);
    if (key !== undefined) {
      const earlier = idempotency.get(key);
      if (earlier !== undefined) {
        if (earlier.body !== fakeRequest.body) {
          return json(422, { error: { code: "idempotency_mismatch", message: "another body" } });
        }
        const sandbox = sandboxes.get(earlier.id);
        if (sandbox === undefined) return notFound();
        return { ...json(200, answerOf(sandbox)), headers: { "idempotent-replayed": "true" } };
      }
    }
    const id = add(metadata ?? {}, "active", fakeWorld.step);
    if (key !== undefined) idempotency.set(key, { body: fakeRequest.body, id });
    const sandbox = sandboxes.get(id);
    if (sandbox === undefined) return notFound();
    return json(201, answerOf(sandbox));
  };

  const list = (url: URL) => {
    const filters = [...url.searchParams.entries()]
      .filter(([name]) => name.startsWith("metadata."))
      .map(([name, value]) => [name.slice("metadata.".length), value] as const);
    const listed = [...sandboxes.values()].filter((sandbox) =>
      filters.every(([key, value]) => sandbox.metadata[key] === value),
    );
    return json(200, listed.map(answerOf));
  };

  const pause = (sandbox: Sandbox, fakeRequest: FakeRequest) => {
    if (sandbox.status === "paused") return { status: 204, body: "" };
    if (sandbox.status === "pausing") return json(202, { status: "pausing" });
    if (sandbox.status !== "active") return conflict(`the sandbox is ${sandbox.status}`);
    if (fakeRequest.headers["prefer"] === "respond-async") {
      sandbox.status = "pausing";
      return json(202, { status: "pausing" });
    }
    sandbox.status = "paused";
    return { status: 204, body: "" };
  };

  const resume = (sandbox: Sandbox) => {
    if (sandbox.status === "paused" || sandbox.status === "pausing") sandbox.status = "active";
    if (sandbox.status !== "active") return conflict(`the sandbox is ${sandbox.status}`);
    return json(200, answerOf(sandbox));
  };

  const answer = (fakeRequest: FakeRequest) => {
    const path = fakeRequest.url.pathname.split("/").filter((part) => part !== "");
    const [collection, id, action] = path;
    if (fakeRequest.headers["x-api-key"] === undefined) {
      return json(401, { error: { code: "unauthorized", message: "no key" } });
    }
    if (collection !== "sandboxes") return notFound();
    if (id === undefined && fakeRequest.method === "POST") return create(fakeRequest);
    if (id === undefined) return list(fakeRequest.url);
    const sandbox = sandboxes.get(decodeURIComponent(id));
    if (sandbox === undefined) return notFound();
    if (action === undefined && fakeRequest.method === "GET") return json(200, answerOf(sandbox));
    if (action === undefined && fakeRequest.method === "DELETE") {
      sandboxes.delete(sandbox.id);
      return { status: 204, body: "" };
    }
    if (action === "pause") return pause(sandbox, fakeRequest);
    if (action === "resume") return resume(sandbox);
    return notFound();
  };

  return {
    answer,
    vms: () =>
      [...sandboxes.values()].map((sandbox): FakeVm => ({
        externalId: sandbox.id,
        label: sandbox.metadata["sbx"] ?? null,
        native: sandbox.status,
        origin: sandbox.origin,
      })),
    seed: ({ label, native, origin }) => {
      let metadata: Record<string, string> = { owner: "a person" };
      if (label !== null) metadata = { sbx: label };
      return add(metadata, native, origin);
    },
    setNative: (externalId, native) => {
      const sandbox = sandboxes.get(externalId);
      if (sandbox !== undefined) sandbox.status = native;
    },
    settle: () => {
      for (const sandbox of sandboxes.values()) {
        if (sandbox.status === "pausing") sandbox.status = "paused";
        if (["starting", "resuming", "migrating"].includes(sandbox.status)) {
          sandbox.status = "active";
        }
      }
    },
  };
};

export const providersSuperserve: ProviderSpec = {
  providerId: Providers.Superserve,
  apiKey: "ss_live_use_abcdefghijklmnopqrstuvwxyz012345",
  settings: {},
  image: "snapshot:snap-1",
  states: STATES,
  gone: [],
  running: "active",
  paused: "paused",
  createKey: true,
  neverExisted: "ss-0",
  makeFake: makeSuperserveFake,
};
