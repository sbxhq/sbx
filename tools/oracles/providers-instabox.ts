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
 * A fake of InstaBox's machines API (https://instabox.sh/docs/api, its OpenAPI at
 * https://api.instabox.sh/v1/openapi.json), as far as a machine's lifecycle goes:
 *
 * - "Creating, starting, stopping, pausing, resuming and deleting a machine answer 202 Accepted with
 *   an operation at once"; "a machine runs one operation at a time": a change while another runs is
 *   `409 operation_conflict` naming it, and a transition that isn't allowed is `409
 *   operation_conflict` without one. `GET /v1/operations/{id}?wait=` "waits until the operation is
 *   done or changes", so a read with `wait` finishes it here.
 * - Every change takes an `Idempotency-Key`: "same key and same method+path+body returns the original
 *   response; same key with a different request returns 409 idempotency_conflict".
 * - `POST /v1/machines` takes `desiredState` and `metadata` ("string labels … filter by them when
 *   listing"); `GET /v1/machines?metadata=key:value` lists only machines with that label.
 * - `start` boots a stopped machine (at `vcpus` and `memMiB` when given) and resumes a paused one;
 *   `suspend` pauses a running one; `resume` continues a paused one.
 * - A delete needs `X-Confirm-Delete` with the machine's id, else `409 delete_confirmation_required`.
 * - `runtime.ready` is "true only when the sandbox is running, reports all checks passing".
 */

const STATES = {
  creating: "starting",
  starting: "starting",
  resuming: "starting",
  running: "running",
  stopping: "pausing",
  suspending: "pausing",
  stopped: "paused",
  suspended: "paused",
  error: "failed",
  "running, not ready": "starting",
} as const;

const CreateBody = Schema.Struct({
  desiredState: Schema.optionalKey(Schema.Literals(["running", "stopped"])),
  metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
const decodeCreateBody = Schema.decodeUnknownSync(Schema.fromJsonString(CreateBody));

const StartBody = Schema.Struct({
  vcpus: Schema.optionalKey(Schema.Int),
  memMiB: Schema.optionalKey(Schema.Int),
});
const decodeStartBody = Schema.decodeUnknownSync(Schema.fromJsonString(StartBody));

type Machine = {
  readonly id: string;
  readonly metadata: Readonly<Record<string, string>>;
  state: string;
  ready: boolean;
  vcpus: number;
  memMiB: number;
  origin: number;
  pending: null | { readonly operationId: string; readonly to: string };
};

type Operation = {
  readonly id: string;
  readonly machineId: string;
  readonly type: string;
  state: "running" | "succeeded";
};

const notFound = () => json(404, { error: { code: "not_found", message: "no such machine" } });
const conflict = (code: string, operationId: string | null) =>
  json(409, { error: { code, message: code, operationId } });

/** A transition under way: the state while it runs, and the one it ends in. */
const TRANSITIONS = {
  start: { during: "starting", to: "running" },
  suspend: { during: "suspending", to: "suspended" },
  resume: { during: "resuming", to: "running" },
  stop: { during: "stopping", to: "stopped" },
  delete: { during: "deleting", to: "deleted" },
} as const;

const makeInstaboxFake = (fakeWorld: FakeWorld): ProviderFake => {
  const machines = new Map<string, Machine>();
  const operations = new Map<string, Operation>();
  const idempotency = new Map<string, { readonly request: string; readonly answer: FakeAnswer }>();
  let nextId = 1;

  const machineAnswer = (machine: Machine) => ({
    id: machine.id,
    state: machine.state,
    spec: { vcpus: machine.vcpus, memMiB: machine.memMiB },
    runtime: { ready: machine.ready },
    metadata: machine.metadata,
  });
  const operationAnswer = (operation: Operation) => ({
    id: operation.id,
    machineId: operation.machineId,
    type: operation.type,
    state: operation.state,
    error: null,
  });

  const finish = (operation: Operation) => {
    operation.state = "succeeded";
    const machine = machines.get(operation.machineId);
    if (machine === undefined || machine.pending?.operationId !== operation.id) return;
    machine.state = machine.pending.to;
    machine.ready = machine.state === "running";
    machine.pending = null;
    if (machine.state === "deleted") machines.delete(machine.id);
  };

  const begin = (machine: Machine, type: string, during: string, to: string) => {
    const operation: Operation = {
      id: `op-${nextId}`,
      machineId: machine.id,
      type,
      state: "running",
    };
    nextId += 1;
    operations.set(operation.id, operation);
    machine.state = during;
    machine.ready = false;
    machine.pending = { operationId: operation.id, to };
    return json(202, operationAnswer(operation));
  };

  const add = (metadata: Readonly<Record<string, string>>, state: string, origin: number) => {
    const machine: Machine = {
      id: `m_${String(nextId).padStart(26, "a")}`,
      metadata,
      state,
      ready: state === "running",
      vcpus: 1,
      memMiB: 1024,
      origin,
      pending: null,
    };
    nextId += 1;
    machines.set(machine.id, machine);
    return machine;
  };

  const create = (fakeRequest: FakeRequest) => {
    const { desiredState, metadata } = decodeCreateBody(fakeRequest.body);
    const machine = add(metadata ?? {}, "creating", fakeWorld.step);
    return begin(machine, "create", "creating", desiredState ?? "running");
  };

  const actOnMachine = (machine: Machine, action: string, fakeRequest: FakeRequest) => {
    if (machine.pending !== null)
      return conflict("operation_conflict", machine.pending.operationId);
    if (action === "start" && machine.state === "stopped") {
      const { vcpus, memMiB } = decodeStartBody(fakeRequest.body || "{}");
      machine.vcpus = vcpus ?? machine.vcpus;
      machine.memMiB = memMiB ?? machine.memMiB;
      return begin(machine, "start", TRANSITIONS.start.during, TRANSITIONS.start.to);
    }
    if ((action === "start" || action === "resume") && machine.state === "suspended") {
      return begin(machine, action, TRANSITIONS.resume.during, TRANSITIONS.resume.to);
    }
    if (action === "suspend" && machine.state === "running") {
      return begin(machine, "suspend", TRANSITIONS.suspend.during, TRANSITIONS.suspend.to);
    }
    if (action === "stop" && machine.state === "running") {
      return begin(machine, "stop", TRANSITIONS.stop.during, TRANSITIONS.stop.to);
    }
    return conflict("operation_conflict", null);
  };

  const remove = (machine: Machine, fakeRequest: FakeRequest) => {
    if (fakeRequest.headers["x-confirm-delete"] !== machine.id) {
      return conflict("delete_confirmation_required", null);
    }
    if (machine.pending !== null)
      return conflict("operation_conflict", machine.pending.operationId);
    return begin(machine, "delete", TRANSITIONS.delete.during, TRANSITIONS.delete.to);
  };

  const list = (url: URL) => {
    const filters = url.searchParams.getAll("metadata").map((filter) => {
      const separator = filter.indexOf(":");
      return { key: filter.slice(0, separator), value: filter.slice(separator + 1) };
    });
    const listed = [...machines.values()].filter((machine) =>
      filters.every(({ key, value }) => machine.metadata[key] === value),
    );
    const limit = Number(url.searchParams.get("limit") ?? "100");
    const offset = Number(url.searchParams.get("cursor") ?? "0");
    const page = listed.slice(offset, offset + limit);
    let nextCursor: string | null = null;
    if (offset + limit < listed.length) nextCursor = String(offset + limit);
    return json(200, { machines: page.map(machineAnswer), nextCursor });
  };

  const unkeyed = (fakeRequest: FakeRequest): FakeAnswer => {
    const [version, collection, id, action] = fakeRequest.url.pathname
      .split("/")
      .filter((part) => part !== "");
    if (version !== "v1") return notFound();
    if (collection === "operations" && id !== undefined) {
      const operation = operations.get(id);
      if (operation === undefined) return notFound();
      if (fakeRequest.url.searchParams.has("wait")) finish(operation);
      return json(200, operationAnswer(operation));
    }
    if (collection !== "machines") return notFound();
    if (id === undefined && fakeRequest.method === "POST") return create(fakeRequest);
    if (id === undefined) return list(fakeRequest.url);
    const machine = machines.get(id);
    if (machine === undefined) return notFound();
    if (action === undefined && fakeRequest.method === "GET")
      return json(200, machineAnswer(machine));
    if (action === undefined && fakeRequest.method === "DELETE")
      return remove(machine, fakeRequest);
    if (action !== undefined && fakeRequest.method === "POST") {
      return actOnMachine(machine, action, fakeRequest);
    }
    return notFound();
  };

  const answer = (fakeRequest: FakeRequest): FakeAnswer => {
    if (fakeRequest.headers["authorization"] === undefined) {
      return json(401, { error: { code: "unauthenticated", message: "no key" } });
    }
    const key = fakeRequest.headers["idempotency-key"];
    if (key === undefined) return unkeyed(fakeRequest);
    const request = `${fakeRequest.method} ${fakeRequest.url.pathname} ${fakeRequest.body}`;
    const earlier = idempotency.get(key);
    if (earlier !== undefined && earlier.request !== request) {
      return conflict("idempotency_conflict", null);
    }
    if (earlier !== undefined) return earlier.answer;
    const answered = unkeyed(fakeRequest);
    if (answered.status >= 200 && answered.status < 300) {
      idempotency.set(key, { request, answer: answered });
    }
    return answered;
  };

  return {
    answer,
    vms: () =>
      [...machines.values()].map((machine): FakeVm => ({
        externalId: machine.id,
        label: machine.metadata["sbx"] ?? null,
        native: nativeOf(machine),
        origin: machine.origin,
      })),
    seed: ({ label, native, origin }) => {
      let metadata: Record<string, string> = { owner: "a person" };
      if (label !== null) metadata = { sbx: label };
      return add(metadata, native, origin).id;
    },
    setNative: (externalId, native) => {
      const machine = machines.get(externalId);
      if (machine === undefined) return;
      machine.pending = null;
      if (native === "running, not ready") {
        machine.state = "running";
        machine.ready = false;
        return;
      }
      machine.state = native;
      machine.ready = native === "running";
    },
    settle: () => {
      for (const operation of operations.values()) {
        if (operation.state === "running") finish(operation);
      }
      for (const machine of machines.values()) {
        if (machine.state === "running") machine.ready = true;
        if (["creating", "starting", "resuming"].includes(machine.state)) {
          machine.state = "running";
          machine.ready = true;
        }
        if (machine.state === "suspending") machine.state = "suspended";
        if (machine.state === "stopping") machine.state = "stopped";
        if (machine.state === "deleting") machines.delete(machine.id);
      }
    },
  };
};

const nativeOf = (machine: Machine) => {
  if (machine.state === "running" && !machine.ready) return "running, not ready";
  return machine.state;
};

export const providersInstabox: ProviderSpec = {
  providerId: Providers.Instabox,
  apiKey: "ib_test_key",
  settings: {},
  image: "snap_base",
  states: STATES,
  gone: ["deleting", "deleted"],
  running: "running",
  paused: "suspended",
  createKey: true,
  neverExisted: "m_zzzzzzzzzzzzzzzzzzzzzzzzzz",
  makeFake: makeInstaboxFake,
};
