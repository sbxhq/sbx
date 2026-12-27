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
 * A fake of E2B's sandbox API (https://e2b.dev/docs/api-reference), as far as a sandbox's lifecycle
 * goes:
 *
 * - `POST /v2/sandboxes` starts a sandbox from a template with `metadata`; it takes no create key, so
 *   a create sent again starts another sandbox.
 * - `GET /sandboxes/{id}` answers a sandbox whose `state` is `running` or `paused`, and 404 once it
 *   is killed.
 * - `GET /v2/sandboxes?metadata=&state=` lists the team's sandboxes in those states whose metadata
 *   has every pair of the query ("each key and value URL encoded"), a page at a time with the
 *   `X-Next-Token` header.
 * - `POST /sandboxes/{id}/pause` pauses a running sandbox; a paused one is a 409.
 * - `POST /v2/sandboxes/{id}/connect` resumes a paused sandbox and answers a running one as it is.
 * - `DELETE /sandboxes/{id}` kills it: 204, or 404 for one that is gone.
 */

const STATES = { running: "running", paused: "paused" } as const;

const CreateBody = Schema.Struct({
  templateID: Schema.String,
  metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
const decodeCreateBody = Schema.decodeUnknownSync(Schema.fromJsonString(CreateBody));

type Sandbox = {
  readonly id: string;
  readonly metadata: Readonly<Record<string, string>>;
  state: string;
  readonly origin: number;
};

const notFound = () => json(404, { code: 404, message: "sandbox not found" });

const makeE2bFake = (fakeWorld: FakeWorld): ProviderFake => {
  const sandboxes = new Map<string, Sandbox>();
  let nextId = 1;

  const sandboxAnswer = (sandbox: Sandbox) => ({
    templateID: "base",
    sandboxID: sandbox.id,
    clientID: "client",
    envdVersion: "0.2.0",
    envdAccessToken: "envd-token",
    trafficAccessToken: null,
    domain: null,
  });
  const detailAnswer = (sandbox: Sandbox) => ({
    templateID: "base",
    sandboxID: sandbox.id,
    clientID: "client",
    startedAt: "2026-12-24T00:00:00Z",
    endAt: "2026-12-24T01:00:00Z",
    envdVersion: "0.2.0",
    cpuCount: 2,
    memoryMB: 4096,
    diskSizeMB: 10_240,
    metadata: sandbox.metadata,
    state: sandbox.state,
    pausedRetentionSeconds: null,
    expiresAt: null,
  });

  const add = (metadata: Readonly<Record<string, string>>, state: string, origin: number) => {
    const sandbox: Sandbox = { id: `e2b${nextId}`, metadata, state, origin };
    nextId += 1;
    sandboxes.set(sandbox.id, sandbox);
    return sandbox;
  };

  const list = (url: URL) => {
    const states = (url.searchParams.get("state") ?? "running,paused").split(",");
    const metadata = [...new URLSearchParams(url.searchParams.get("metadata") ?? "")];
    const listed = [...sandboxes.values()].filter(
      (sandbox) =>
        states.includes(sandbox.state) &&
        metadata.every(([key, value]) => sandbox.metadata[key] === value),
    );
    const limit = Number(url.searchParams.get("limit") ?? "100");
    const offset = Number(url.searchParams.get("nextToken") ?? "0");
    const headers: Record<string, string> = {};
    if (offset + limit < listed.length) headers["x-next-token"] = String(offset + limit);
    return { ...json(200, listed.slice(offset, offset + limit).map(detailAnswer)), headers };
  };

  const answer = (fakeRequest: FakeRequest): FakeAnswer => {
    if (fakeRequest.headers["x-api-key"] === undefined) {
      return json(401, { code: 401, message: "Invalid API key" });
    }
    const path = fakeRequest.url.pathname.split("/").filter((part) => part !== "");
    if (path[0] === "v2") path.shift();
    const [collection, id, action] = path;
    if (collection !== "sandboxes") return notFound();
    if (id === undefined && fakeRequest.method === "POST") {
      const { metadata } = decodeCreateBody(fakeRequest.body);
      return json(201, sandboxAnswer(add(metadata ?? {}, "running", fakeWorld.step)));
    }
    if (id === undefined) return list(fakeRequest.url);
    const sandbox = sandboxes.get(id);
    if (sandbox === undefined) return notFound();
    if (action === undefined && fakeRequest.method === "GET")
      return json(200, detailAnswer(sandbox));
    if (action === undefined && fakeRequest.method === "DELETE") {
      sandboxes.delete(id);
      return { status: 204, body: "" };
    }
    if (action === "pause") {
      if (sandbox.state === "paused") return json(409, { code: 409, message: "already paused" });
      sandbox.state = "paused";
      return { status: 204, body: "" };
    }
    if (action === "connect") {
      sandbox.state = "running";
      return json(200, sandboxAnswer(sandbox));
    }
    return notFound();
  };

  return {
    answer,
    vms: () =>
      [...sandboxes.values()].map((sandbox): FakeVm => ({
        externalId: sandbox.id,
        label: sandbox.metadata["sbx"] ?? null,
        native: sandbox.state,
        origin: sandbox.origin,
      })),
    seed: ({ label, native, origin }) => {
      let metadata: Record<string, string> = { owner: "a person" };
      if (label !== null) metadata = { sbx: label };
      return add(metadata, native, origin).id;
    },
    setNative: (externalId, native) => {
      const sandbox = sandboxes.get(externalId);
      if (sandbox !== undefined) sandbox.state = native;
    },
    settle: () => {},
  };
};

export const providersE2b: ProviderSpec = {
  providerId: Providers.E2b,
  apiKey: "e2b_test_key",
  settings: {},
  image: "sbx-base",
  states: STATES,
  gone: [],
  running: "running",
  paused: "paused",
  createKey: false,
  neverExisted: "e2b0",
  makeFake: makeE2bFake,
};
