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
 * A fake of Sail Research's Sailboxes HTTPS API (https://docs.sailresearch.com/sailboxes-http-api
 * and its API reference), as far as a Sailbox's lifecycle goes:
 *
 * - `POST /v1/sailboxes/from_checkpoint` takes an `external_id`: "at most one live Sailbox in an app
 *   holds a given key. If one already does, this request creates nothing and returns that Sailbox
 *   with `created` set to `false`, whatever its status … Once that Sailbox is terminated or fails,
 *   the key is free for a new one."
 * - `GET /v1/sailboxes` pages with `limit` and `offset` until `has_more` is false; `exclude_status`
 *   leaves out the statuses it lists and "`name` matches the whole name exactly". "Terminated
 *   Sailboxes stay in the list", and so does `GET /v1/sailboxes/{id}`.
 * - Pause, resume and terminate take `wait=false`: "the response then arrives right away with
 *   `status` set to `pausing` (for pause and sleep), `resuming`, or `terminating`, or to the settled
 *   status if there was nothing to do". "Terminating an already terminated Sailbox succeeds."
 * - Resume "brings a paused or sleeping Sailbox back"; it "returns 200 either way and reports
 *   `resume_state`: `running`, `resuming` (with `wait=false`), `already_running`, or
 *   `terminal_unavailable`"; "a resume that arrives while a pause or sleep of the same Sailbox is in
 *   progress keeps it running"; it "raises a not-found error if the Sailbox is terminated".
 * - Sail sleeps an idle Sailbox on its own (`initiated_by` is `system`); a sleeping one wakes on its
 *   next command or request.
 */

const STATES = {
  creating: "starting",
  running: "running",
  "pausing, by a call": "pausing",
  "pausing, by Sail": "running",
  paused: "paused",
  sleeping: "running",
  resuming: "starting",
  failed: "failed",
} as const;

const GONE = ["terminating", "terminated"] as const;

const CreateBody = Schema.Struct({
  external_id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
});
const decodeCreateBody = Schema.decodeUnknownSync(Schema.fromJsonString(CreateBody));

type Sailbox = {
  readonly id: string;
  readonly name: string;
  readonly externalId: string | null;
  status: string;
  initiatedBy: "user" | "system";
  origin: number;
};

const notFound = () => json(404, { error: { type: "not_found", message: "no such Sailbox" } });

const isLive = (sailbox: Sailbox) =>
  !["terminating", "terminated", "failed"].includes(sailbox.status);

const makeSailboxesFake = (fakeWorld: FakeWorld): ProviderFake => {
  const sailboxes = new Map<string, Sailbox>();
  let nextId = 1;

  const sailboxAnswer = (sailbox: Sailbox) => ({
    sailbox_id: sailbox.id,
    name: sailbox.name,
    status: sailbox.status,
    initiated_by: sailbox.initiatedBy,
    external_id: sailbox.externalId,
  });

  const add = (name: string, externalId: string | null, status: string, origin: number) => {
    const sailbox: Sailbox = {
      id: `sb-${nextId}`,
      name,
      externalId,
      status,
      initiatedBy: "user",
      origin,
    };
    nextId += 1;
    sailboxes.set(sailbox.id, sailbox);
    return sailbox;
  };

  const create = (fakeRequest: FakeRequest) => {
    const { external_id: externalId, name } = decodeCreateBody(fakeRequest.body);
    const holder = [...sailboxes.values()].find(
      (sailbox) => externalId !== undefined && sailbox.externalId === externalId && isLive(sailbox),
    );
    if (holder !== undefined) return json(200, { ...sailboxAnswer(holder), created: false });
    const sailbox = add(name ?? "from-checkpoint", externalId ?? null, "running", fakeWorld.step);
    return json(200, { ...sailboxAnswer(sailbox), created: true });
  };

  const list = (url: URL) => {
    const excluded = (url.searchParams.get("exclude_status") ?? "").split(",");
    const name = url.searchParams.get("name");
    const listed = [...sailboxes.values()].filter(
      (sailbox) =>
        !excluded.includes(listedStatusOf(sailbox)) && (name === null || sailbox.name === name),
    );
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    const page = listed.slice(offset, offset + limit);
    return json(200, { data: page.map(sailboxAnswer), has_more: offset + limit < listed.length });
  };

  const pause = (sailbox: Sailbox) => {
    if (sailbox.status === "running" || sailbox.status === "sleeping") {
      sailbox.status = "pausing";
      sailbox.initiatedBy = "user";
    } else if (sailbox.status === "pausing") {
      sailbox.initiatedBy = "user";
    } else if (sailbox.status !== "paused") {
      return json(409, {
        error: { type: "conflict", message: `The Sailbox is ${sailbox.status}.` },
      });
    }
    return json(200, sailboxAnswer(sailbox));
  };

  const resume = (sailbox: Sailbox) => {
    if (sailbox.status === "terminated" || sailbox.status === "terminating") return notFound();
    if (sailbox.status === "failed") {
      return json(200, { ...sailboxAnswer(sailbox), resume_state: "terminal_unavailable" });
    }
    if (sailbox.status === "pausing") {
      sailbox.status = "running";
      sailbox.initiatedBy = "user";
    }
    if (sailbox.status === "running") {
      return json(200, { ...sailboxAnswer(sailbox), resume_state: "already_running" });
    }
    if (sailbox.status === "paused" || sailbox.status === "sleeping") {
      sailbox.status = "resuming";
      sailbox.initiatedBy = "user";
    }
    return json(200, { ...sailboxAnswer(sailbox), resume_state: "resuming" });
  };

  const terminate = (sailbox: Sailbox) => {
    if (sailbox.status !== "terminated") sailbox.status = "terminating";
    return json(200, sailboxAnswer(sailbox));
  };

  const answer = (fakeRequest: FakeRequest): FakeAnswer => {
    if (fakeRequest.headers["authorization"] === undefined) {
      return json(401, { error: { type: "authentication_error", message: "no key" } });
    }
    const [version, collection, id, action] = fakeRequest.url.pathname
      .split("/")
      .filter((part) => part !== "");
    if (version !== "v1" || collection !== "sailboxes") return notFound();
    if (id === "from_checkpoint" && fakeRequest.method === "POST") return create(fakeRequest);
    if (id === undefined) return list(fakeRequest.url);
    const sailbox = sailboxes.get(decodeURIComponent(id));
    if (sailbox === undefined) return notFound();
    if (action === undefined) return json(200, sailboxAnswer(sailbox));
    if (action === "set-limits") return json(200, sailboxAnswer(sailbox));
    if (action === "pause") return pause(sailbox);
    if (action === "resume") return resume(sailbox);
    if (action === "terminate") return terminate(sailbox);
    return notFound();
  };

  return {
    answer,
    vms: () =>
      [...sailboxes.values()].map((sailbox): FakeVm => ({
        externalId: sailbox.id,
        label: labelOf(sailbox.name),
        native: nativeOf(sailbox),
        origin: sailbox.origin,
      })),
    seed: ({ label, native, origin }) => {
      let name = "a-persons-sailbox";
      if (label !== null) name = `sbx=${label}`;
      const sailbox = add(name, null, "running", origin);
      setNativeOf(sailbox, native);
      return sailbox.id;
    },
    setNative: (externalId, native) => {
      const sailbox = sailboxes.get(externalId);
      if (sailbox !== undefined) setNativeOf(sailbox, native);
    },
    settle: () => {
      for (const sailbox of sailboxes.values()) {
        if (sailbox.status === "pausing" && sailbox.initiatedBy === "user") {
          sailbox.status = "paused";
        }
        if (sailbox.status === "pausing") sailbox.status = "sleeping";
        if (sailbox.status === "creating" || sailbox.status === "resuming") {
          sailbox.status = "running";
        }
        if (sailbox.status === "terminating") sailbox.status = "terminated";
      }
    },
  };
};

/** Sailboxes have no labels: sbx names a Sailbox `sbx=<sandbox id>`. */
const labelOf = (name: string) => {
  if (!name.startsWith("sbx=")) return null;
  return name.slice("sbx=".length);
};

/** A pausing or resuming Sailbox "is listed under the status it is leaving". */
const listedStatusOf = (sailbox: Sailbox) => {
  if (sailbox.status === "pausing") return "running";
  if (sailbox.status === "resuming") return "paused";
  return sailbox.status;
};

const nativeOf = (sailbox: Sailbox) => {
  if (sailbox.status === "pausing" && sailbox.initiatedBy === "user") return "pausing, by a call";
  if (sailbox.status === "pausing") return "pausing, by Sail";
  return sailbox.status;
};

const setNativeOf = (sailbox: Sailbox, native: string) => {
  sailbox.initiatedBy = "system";
  if (native === "pausing, by a call") {
    sailbox.status = "pausing";
    sailbox.initiatedBy = "user";
    return;
  }
  if (native === "pausing, by Sail") {
    sailbox.status = "pausing";
    return;
  }
  sailbox.status = native;
};

export const providersSailboxes: ProviderSpec = {
  providerId: Providers.Sailboxes,
  apiKey: "sail_test_key",
  settings: {},
  image: "ckpt_base",
  states: STATES,
  gone: GONE,
  running: "running",
  paused: "paused",
  createKey: true,
  neverExisted: "sb-0",
  makeFake: makeSailboxesFake,
};
