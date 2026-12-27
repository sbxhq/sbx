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
 * A fake of Vercel Sandbox's named-sandbox API (https://vercel.com/docs/vercel-sandbox, the
 * endpoints as distilled's `@distilled.cloud/vercel` speaks them), as far as a sandbox's lifecycle
 * goes:
 *
 * - A named sandbox lives in a project, runs as one session at a time, and its name is unique in the
 *   project: `POST /v4/sandboxes` with a name in use is a 409.
 * - `GET /v2/sandboxes/{name}` answers the sandbox and its current session; with `resume=true` a
 *   stopped persistent sandbox boots a new session from its saved disk, and a running one is
 *   answered as it is. A deleted sandbox is a 404.
 * - `POST /v2/sandboxes/sessions/{id}/stop` stops a session: a persistent sandbox's stop snapshots
 *   its disk (`snapshotting`) and then the session is `stopped`.
 * - `GET /v2/sandboxes?namePrefix=` lists the project's sandboxes, a page at a time with `cursor`;
 *   `DELETE /v2/sandboxes/{name}` deletes one.
 * - A session's status is `pending`, `running`, `snapshotting`, `stopping`, `stopped`, `failed` or
 *   `aborted`; tags are a sandbox's labels.
 */

const STATES = {
  pending: "starting",
  running: "running",
  snapshotting: "pausing",
  stopping: "pausing",
  stopped: "paused",
  failed: "failed",
  aborted: "failed",
} as const;

const CreateBody = Schema.Struct({
  name: Schema.String,
  projectId: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
const decodeCreateBody = Schema.decodeUnknownSync(Schema.fromJsonString(CreateBody));

type Sandbox = {
  readonly name: string;
  readonly tags: Readonly<Record<string, string>>;
  session: { readonly id: string; status: string };
  readonly origin: number;
};

const notFound = () => json(404, { error: { code: "not_found", message: "Sandbox not found" } });

const PROJECT_ID = "prj_sbx";

const makeVercelFake = (fakeWorld: FakeWorld): ProviderFake => {
  const sandboxes = new Map<string, Sandbox>();
  const snapshots = new Map<string, { readonly id: string; readonly name: string }>();
  let nextId = 1;

  const newSession = (status: string) => {
    const session = { id: `sess_${nextId}`, status };
    nextId += 1;
    return session;
  };

  const sandboxAnswer = (sandbox: Sandbox) => ({
    createdAt: 1,
    currentSessionId: sandbox.session.id,
    expiryNotificationLeadTime: 0,
    name: sandbox.name,
    persistent: true,
    status: sandbox.session.status,
    statusUpdatedAt: 1,
    tags: sandbox.tags,
    updatedAt: 1,
  });
  const sessionAnswer = (sandbox: Sandbox) => ({
    createdAt: 1,
    cwd: "/vercel/sandbox",
    id: sandbox.session.id,
    memory: 4096,
    projectId: PROJECT_ID,
    region: "iad1",
    requestedAt: 1,
    runtime: "node24",
    sourceSandboxName: sandbox.name,
    status: sandbox.session.status,
    timeout: 2_700_000,
    updatedAt: 1,
    vcpus: 2,
  });
  const fullAnswer = (sandbox: Sandbox, resumed: boolean) => ({
    resumed,
    routes: [],
    sandbox: sandboxAnswer(sandbox),
    session: sessionAnswer(sandbox),
  });

  const create = (fakeRequest: FakeRequest) => {
    const { name, tags } = decodeCreateBody(fakeRequest.body);
    if (sandboxes.has(name)) {
      return json(409, { error: { code: "conflict", message: `A sandbox named ${name} exists.` } });
    }
    const sandbox: Sandbox = {
      name,
      tags: tags ?? {},
      session: newSession("running"),
      origin: fakeWorld.step,
    };
    sandboxes.set(name, sandbox);
    return json(200, fullAnswer(sandbox, false));
  };

  const list = (url: URL) => {
    const prefix = url.searchParams.get("namePrefix") ?? "";
    const listed = [...sandboxes.values()]
      .filter((sandbox) => sandbox.name.startsWith(prefix))
      .toSorted((left, right) => left.name.localeCompare(right.name));
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const offset = Number(url.searchParams.get("cursor") ?? "0");
    let next: string | null = null;
    if (offset + limit < listed.length) next = String(offset + limit);
    return json(200, {
      pagination: { count: listed.length, next },
      sandboxes: listed.slice(offset, offset + limit).map(sandboxAnswer),
    });
  };

  const stop = (sessionId: string) => {
    const sandbox = [...sandboxes.values()].find((candidate) => candidate.session.id === sessionId);
    if (sandbox === undefined) return notFound();
    if (sandbox.session.status === "running" || sandbox.session.status === "pending") {
      sandbox.session.status = "snapshotting";
    }
    return json(200, { session: sessionAnswer(sandbox) });
  };

  const snapshotList = (url: URL) => {
    const name = url.searchParams.get("name");
    const listed = [...snapshots.values()].filter(
      (snapshot) => name === null || snapshot.name === name,
    );
    return json(200, {
      snapshots: listed.map(({ id }) => ({ id, status: "created" })),
      pagination: { count: listed.length, next: null },
    });
  };

  const sandboxRequest = (fakeRequest: FakeRequest, name: string) => {
    const sandbox = sandboxes.get(name);
    if (sandbox === undefined) return notFound();
    if (fakeRequest.method === "DELETE") {
      sandboxes.delete(name);
      return json(200, { sandbox: sandboxAnswer(sandbox) });
    }
    const resume = fakeRequest.url.searchParams.get("resume") === "true";
    if (resume && sandbox.session.status === "stopped") {
      sandbox.session = newSession("pending");
      return json(200, fullAnswer(sandbox, true));
    }
    return json(200, fullAnswer(sandbox, false));
  };

  const answer = (fakeRequest: FakeRequest): FakeAnswer => {
    if (fakeRequest.headers["authorization"] === undefined) {
      return json(401, { error: { code: "forbidden", message: "Not authorized" } });
    }
    const path = fakeRequest.url.pathname.split("/").filter((part) => part !== "");
    const [version, collection, first, second, third] = path;
    if (version === "v9" && collection === "projects") {
      return json(200, { id: PROJECT_ID, name: first, accountId: "team_sbx" });
    }
    if (collection !== "sandboxes") return notFound();
    if (version === "v4" && first === undefined && fakeRequest.method === "POST") {
      return create(fakeRequest);
    }
    if (first === undefined) return list(fakeRequest.url);
    if (first === "sessions" && second !== undefined && third === "stop") return stop(second);
    if (first === "snapshots" && second === undefined) return snapshotList(fakeRequest.url);
    if (first === "snapshots" && second !== undefined) {
      snapshots.delete(second);
      return json(200, { snapshot: { id: second, status: "deleted" } });
    }
    return sandboxRequest(fakeRequest, decodeURIComponent(first));
  };

  return {
    answer,
    vms: () =>
      [...sandboxes.values()].map((sandbox): FakeVm => ({
        externalId: sandbox.name,
        label: sandbox.tags["sbx"] ?? null,
        native: sandbox.session.status,
        origin: sandbox.origin,
      })),
    seed: ({ label, native, origin }) => {
      let name = `a-persons-sandbox-${nextId}`;
      let tags: Record<string, string> = {};
      if (label !== null) {
        name = `sbx-${label}-seeded${nextId}`;
        tags = { sbx: label };
      }
      sandboxes.set(name, { name, tags, session: newSession(native), origin });
      return name;
    },
    setNative: (externalId, native) => {
      const sandbox = sandboxes.get(externalId);
      if (sandbox !== undefined) sandbox.session.status = native;
    },
    settle: () => {
      for (const sandbox of sandboxes.values()) {
        if (sandbox.session.status === "pending") sandbox.session.status = "running";
        if (sandbox.session.status === "snapshotting" || sandbox.session.status === "stopping") {
          sandbox.session.status = "stopped";
          const id = `snap_${nextId}`;
          nextId += 1;
          snapshots.set(id, { id, name: sandbox.name });
        }
      }
    },
  };
};

export const providersVercel: ProviderSpec = {
  providerId: Providers.Vercel,
  apiKey: "vercel_test_token",
  settings: { team: "team_sbx" },
  image: "snap_base",
  states: STATES,
  gone: [],
  running: "running",
  paused: "stopped",
  createKey: true,
  neverExisted: "sbx-never-existed",
  makeFake: makeVercelFake,
};
