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
 * A fake of Daytona's sandbox API (https://www.daytona.io/docs/en/tools/api, as distilled's
 * `@distilled.cloud/daytona` documents each operation from Daytona's OpenAPI), as far as a sandbox's
 * lifecycle goes:
 *
 * - `POST /sandbox` with a `name`, a `snapshot` and `labels`; a name is unique in the organization,
 *   so a second create with it is a 409 (the client's comment: "Daytona refuses a name in use").
 * - `GET /sandbox/{sandboxIdOrName}` answers the sandbox by its id or its name, and 404 once it is
 *   deleted.
 * - `GET /sandbox?labels=<JSON>&cursor=` lists the organization's sandboxes whose labels have every
 *   pair, a page at a time with `nextCursor`; `includeErroredDeleted`, off by default, is "Include
 *   results with errored state and deleted desired state", so a sandbox in `error` or `build_failed`
 *   is left out unless it is set.
 * - `POST /sandbox/{id}/stop` stops a started sandbox (`stopping`, then `stopped`); a sandbox that is
 *   not started is a 400 ("not in a stoppable state", the client's comment).
 * - `POST /sandbox/{id}/start` "Starts a stopped or archived sandbox, or resumes a paused sandbox"
 *   (`starting` or `resuming`, then `started`), and accepts a started one (the client's comment).
 * - `DELETE /sandbox/{id}`: 200, or 404 for one that is gone.
 *
 * Failures are NestJS's `{ message, statusCode, error }`.
 */

const STATES = {
  creating: "starting",
  restoring: "starting",
  pending_build: "starting",
  building_snapshot: "starting",
  pulling_snapshot: "starting",
  starting: "starting",
  resuming: "starting",
  started: "running",
  stopping: "pausing",
  archiving: "pausing",
  pausing: "pausing",
  stopped: "paused",
  archived: "paused",
  paused: "paused",
  error: "failed",
  build_failed: "failed",
} as const;

const STARTING = new Set([
  "creating",
  "restoring",
  "pending_build",
  "building_snapshot",
  "pulling_snapshot",
  "starting",
  "resuming",
]);
const PAUSING = new Set(["stopping", "archiving", "pausing"]);
const ERRORED = new Set(["error", "build_failed"]);

/** The fake's page size, small so a listing of a few VMs crosses a page. */
const PAGE_SIZE = 3;

const CreateBody = Schema.Struct({
  name: Schema.String,
  labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
const decodeCreateBody = Schema.decodeUnknownSync(Schema.fromJsonString(CreateBody));
const decodeLabels = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

type Sandbox = {
  readonly id: string;
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  state: string;
  readonly origin: number;
};

const failure = (statusCode: number, error: string, message: string) =>
  json(statusCode, { message, statusCode, error });
const notFound = () => failure(404, "Not Found", "Sandbox not found");

const makeDaytonaFake = (fakeWorld: FakeWorld): ProviderFake => {
  const sandboxes = new Map<string, Sandbox>();
  let nextId = 1;

  const sandboxAnswer = (sandbox: Sandbox) => ({
    id: sandbox.id,
    organizationId: "organization",
    name: sandbox.name,
    snapshot: "sbx-base",
    user: "daytona",
    env: {},
    labels: sandbox.labels,
    public: false,
    networkBlockAll: false,
    kvm: false,
    target: "us",
    cpu: 1,
    gpu: 0,
    memory: 1,
    disk: 3,
    state: sandbox.state,
    toolboxProxyUrl: "https://proxy.app.daytona.io/toolbox",
  });

  const add = (
    name: string,
    labels: Readonly<Record<string, string>>,
    state: string,
    origin: number,
  ) => {
    const id = `dt-${nextId}`;
    nextId += 1;
    const sandbox: Sandbox = { id, name: name || id, labels, state, origin };
    sandboxes.set(id, sandbox);
    return sandbox;
  };

  const byIdOrName = (idOrName: string) =>
    sandboxes.get(idOrName) ?? [...sandboxes.values()].find((sandbox) => sandbox.name === idOrName);

  const create = (fakeRequest: FakeRequest): FakeAnswer => {
    const { name, labels } = decodeCreateBody(fakeRequest.body);
    if (byIdOrName(name) !== undefined) {
      return failure(409, "Conflict", `Sandbox with name ${name} already exists`);
    }
    return json(200, sandboxAnswer(add(name, labels ?? {}, "creating", fakeWorld.step)));
  };

  const list = (url: URL) => {
    const labels = Object.entries(decodeLabels(url.searchParams.get("labels") ?? "{}"));
    const errored = url.searchParams.get("includeErroredDeleted") === "true";
    const listed = [...sandboxes.values()].filter(
      (sandbox) =>
        (errored || !ERRORED.has(sandbox.state)) &&
        labels.every(([key, value]) => sandbox.labels[key] === value),
    );
    const limit = Number(url.searchParams.get("limit") ?? String(PAGE_SIZE));
    const offset = Number(url.searchParams.get("cursor") ?? "0");
    let nextCursor: string | null = null;
    if (offset + limit < listed.length) nextCursor = String(offset + limit);
    return json(200, {
      items: listed.slice(offset, offset + limit).map(sandboxAnswer),
      nextCursor,
    });
  };

  const answer = (fakeRequest: FakeRequest): FakeAnswer => {
    if (fakeRequest.headers["authorization"] !== `Bearer ${providersDaytona.apiKey}`) {
      return failure(401, "Unauthorized", "Invalid API key");
    }
    const path = fakeRequest.url.pathname.split("/").filter((part) => part !== "");
    const [collection, idOrName, action] = path.slice(path.indexOf("sandbox"));
    if (collection !== "sandbox") return notFound();
    if (idOrName === undefined && fakeRequest.method === "POST") return create(fakeRequest);
    if (idOrName === undefined) return list(fakeRequest.url);
    const sandbox = byIdOrName(idOrName);
    if (sandbox === undefined) return notFound();
    if (action === undefined && fakeRequest.method === "GET")
      return json(200, sandboxAnswer(sandbox));
    if (action === undefined && fakeRequest.method === "DELETE") {
      sandboxes.delete(sandbox.id);
      return json(200, sandboxAnswer({ ...sandbox, state: "destroying" }));
    }
    if (action === "stop") {
      if (sandbox.state !== "started") {
        return failure(400, "Bad Request", "Sandbox is not in a stoppable state");
      }
      sandbox.state = "stopping";
      return json(200, sandboxAnswer(sandbox));
    }
    if (action === "start") {
      if (sandbox.state === "stopped" || sandbox.state === "archived") sandbox.state = "starting";
      if (sandbox.state === "paused") sandbox.state = "resuming";
      if (!STARTING.has(sandbox.state) && sandbox.state !== "started") {
        return failure(400, "Bad Request", "Sandbox is not in a startable state");
      }
      return json(200, sandboxAnswer(sandbox));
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
      return add("", labels, native, origin).id;
    },
    setNative: (externalId, native) => {
      const sandbox = sandboxes.get(externalId);
      if (sandbox !== undefined) sandbox.state = native;
    },
    settle: () => {
      for (const sandbox of sandboxes.values()) {
        if (STARTING.has(sandbox.state)) sandbox.state = "started";
        if (PAUSING.has(sandbox.state)) sandbox.state = "stopped";
      }
    },
  };
};

export const providersDaytona: ProviderSpec = {
  providerId: Providers.Daytona,
  apiKey: "dtn_test_key",
  settings: {},
  image: "sbx-base",
  states: STATES,
  gone: ["destroying", "destroyed"],
  running: "started",
  paused: "stopped",
  createKey: true,
  neverExisted: "dt-0",
  makeFake: makeDaytonaFake,
};
