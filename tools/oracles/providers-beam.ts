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
 * A fake of Beam's VM API (https://docs.beam.cloud/v2/vm, and the API types of Beam's TypeScript SDK,
 * `@beamcloud/beam-js`), as far as a VM's lifecycle goes:
 *
 * - `POST /api/v1/vm/{workspace}` takes a `request_id`, a UUID: the same one again answers the VM the
 *   first made. Names are unique among a workspace's VMs.
 * - `GET /api/v1/vm/{workspace}` lists with `all=true` the VMs in every status, and with `metadata`,
 *   as JSON, only those that carry each of its pairs.
 * - `POST …/{id}/pause` saves memory and disk; `POST …/{id}/start` starts a paused or stopped VM, and
 *   is refused on a VM in any other status.
 */

const STATES = {
  starting: "starting",
  running: "running",
  stopping: "pausing",
  stopped: "paused",
  pausing: "pausing",
  paused: "paused",
  error: "failed",
} as const;

const GONE = ["deleting", "deleted"] as const;

const WORKSPACE = "workspace-1";

const Labels = Schema.Record(Schema.String, Schema.String);
const CreateBody = Schema.Struct({
  name: Schema.String,
  request_id: Schema.String,
  metadata: Labels,
});
const decodeCreateBody = Schema.decodeUnknownSync(Schema.fromJsonString(CreateBody));
const decodeLabels = Schema.decodeUnknownSync(Schema.fromJsonString(Labels));

type BeamVm = {
  readonly id: string;
  readonly name: string;
  readonly requestId: string | null;
  readonly metadata: Readonly<Record<string, string>>;
  status: string;
  readonly origin: number;
};

const notFound = () => json(404, { message: "vm not found" });

const refusedIn = (beamVm: BeamVm) => json(409, { message: `vm is ${beamVm.status}` });

const vmAnswer = (beamVm: BeamVm) => {
  let containerId = "";
  if (beamVm.status === "running") containerId = `vm-${beamVm.id}-1`;
  return {
    id: beamVm.id,
    name: beamVm.name,
    status: beamVm.status,
    container_id: containerId,
    metadata: beamVm.metadata,
    spec: { cpu: 2000, memory: 4096 },
  };
};

const makeBeamFake = (fakeWorld: FakeWorld): ProviderFake => {
  const beamVms = new Map<string, BeamVm>();
  let nextId = 1;

  const add = (beamVm: Omit<BeamVm, "id">) => {
    const added = { ...beamVm, id: `beam-vm-${nextId}` };
    nextId += 1;
    beamVms.set(added.id, added);
    return added;
  };

  const create = (fakeRequest: FakeRequest) => {
    const { name, request_id: requestId, metadata } = decodeCreateBody(fakeRequest.body);
    const existing = [...beamVms.values()];
    const made = existing.find((beamVm) => beamVm.requestId === requestId);
    if (made !== undefined) return json(200, vmAnswer(made));
    if (existing.some((beamVm) => beamVm.name === name && beamVm.status !== "deleted")) {
      return json(409, { message: `a VM named ${name} already exists` });
    }
    return json(
      200,
      vmAnswer(add({ name, requestId, metadata, status: "running", origin: fakeWorld.step })),
    );
  };

  const list = (url: URL) => {
    const labels = Object.entries(decodeLabels(url.searchParams.get("metadata") ?? "{}"));
    const everyStatus = url.searchParams.get("all") === "true";
    return json(
      200,
      [...beamVms.values()]
        .filter((beamVm) => everyStatus || beamVm.status === "running")
        .filter((beamVm) => labels.every(([name, value]) => beamVm.metadata[name] === value))
        .map(vmAnswer),
    );
  };

  const pause = (beamVm: BeamVm) => {
    if (beamVm.status !== "running") return refusedIn(beamVm);
    beamVm.status = "pausing";
    return json(200, vmAnswer(beamVm));
  };

  const start = (beamVm: BeamVm) => {
    if (beamVm.status !== "paused" && beamVm.status !== "stopped") return refusedIn(beamVm);
    beamVm.status = "starting";
    return json(200, vmAnswer(beamVm));
  };

  const remove = (beamVm: BeamVm) => {
    if (beamVm.status === "deleted") return notFound();
    beamVm.status = "deleting";
    return json(200, {});
  };

  const answer = (fakeRequest: FakeRequest): FakeAnswer => {
    if (fakeRequest.headers["authorization"] === undefined) {
      return json(401, { message: "invalid token" });
    }
    const { method, url } = fakeRequest;
    if (url.pathname === "/api/v1/workspace/current") return json(200, { external_id: WORKSPACE });
    const vmsPath = `/api/v1/vm/${WORKSPACE}`;
    if (!url.pathname.startsWith(vmsPath)) return notFound();
    const [id, action] = url.pathname
      .slice(vmsPath.length)
      .split("/")
      .filter((part) => part !== "");
    if (id === undefined && method === "POST") return create(fakeRequest);
    if (id === undefined) return list(url);
    const beamVm = beamVms.get(decodeURIComponent(id));
    if (beamVm === undefined) return notFound();
    if (method === "DELETE") return remove(beamVm);
    if (action === undefined) return json(200, vmAnswer(beamVm));
    if (action === "pause") return pause(beamVm);
    if (action === "start") return start(beamVm);
    return notFound();
  };

  return {
    answer,
    vms: () =>
      [...beamVms.values()].map((beamVm): FakeVm => ({
        externalId: beamVm.id,
        label: beamVm.metadata["sbx"] ?? null,
        native: beamVm.status,
        origin: beamVm.origin,
      })),
    seed: ({ label, native, origin }) => {
      let metadata = {};
      if (label !== null) metadata = { sbx: label };
      return add({ name: `seeded-${nextId}`, requestId: null, metadata, status: native, origin })
        .id;
    },
    setNative: (externalId, native) => {
      const beamVm = beamVms.get(externalId);
      if (beamVm !== undefined) beamVm.status = native;
    },
    settle: () => {
      for (const beamVm of beamVms.values()) {
        if (beamVm.status === "starting") beamVm.status = "running";
        if (beamVm.status === "pausing") beamVm.status = "paused";
        if (beamVm.status === "stopping") beamVm.status = "stopped";
        if (beamVm.status === "deleting") beamVm.status = "deleted";
      }
    },
  };
};

export const providersBeam: ProviderSpec = {
  providerId: Providers.Beam,
  apiKey: "beam_test_key",
  settings: {},
  image: "template-1",
  states: STATES,
  gone: GONE,
  running: "running",
  paused: "paused",
  createKey: true,
  neverExisted: "beam-vm-0",
  makeFake: makeBeamFake,
};
