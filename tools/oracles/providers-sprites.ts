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
 * A fake of Fly.io's Sprites API (https://docs.fly.io/sprites/api, and the Sprites 2 API at
 * https://docs.fly.io/sprites/api/2026-12-01), as far as a sprite's lifecycle goes:
 *
 * - A sprite's status is "`running`, `warm` (stopped with its runtime kept), `suspended` (stopped
 *   with its memory in its disk; the next start resumes it), `cold` (stopped; filesystem only),
 *   `error`, or `deleting`". Labels are plain strings, replaced whole by `PUT /v1/sprites/{name}`.
 * - `GET /v1/sprites?prefix=` lists sprites by name prefix, a page at a time with
 *   `continuation_token`; `GET /v1/sprites/{name}` answers one, and 404 once it is deleted.
 * - `POST /v1/sprites/{name}/fork` (Sprites 2) "creates a new Sprite with its own copy of the
 *   checkpoint's filesystem and services, and the source Sprite's current config, labels …"; a name
 *   in use is refused (409), and the fork starts stopped.
 * - `POST /v1/sprites/{name}/suspend` (Sprites 2) "saves the Sprite's memory and stops it …
 *   Suspending a warm or stopped Sprite leaves it as it is, and a suspended one stays suspended."
 * - A command (`POST /v1/sprites/{name}/exec`) runs in the sprite, starting it when it is stopped.
 * - `DELETE /v1/sprites/{name}`: 204, or 404 for one that is gone.
 */

const PAUSED_LABEL = "sbx-paused";

const STATES = {
  running: "running",
  "suspended by Sprites": "running",
  "suspended by sbx": "paused",
  warm: "paused",
  "warm, paused by sbx": "paused",
  cold: "paused",
  error: "failed",
} as const;

const Labels = Schema.Struct({ labels: Schema.optionalKey(Schema.Array(Schema.String)) });
const decodeLabels = Schema.decodeUnknownSync(Schema.fromJsonString(Labels));
const ForkBody = Schema.Struct({ id: Schema.String, new_sprite_name: Schema.String });
const decodeForkBody = Schema.decodeUnknownSync(Schema.fromJsonString(ForkBody));

type Sprite = {
  readonly name: string;
  labels: ReadonlyArray<string>;
  status: string;
  readonly origin: number;
};

const notFound = () => json(404, { error: "not_found", message: "sprite not found" });

const ndjson = (lines: ReadonlyArray<object>): FakeAnswer => ({
  status: 200,
  headers: { "content-type": "application/x-ndjson" },
  body: lines.map((line) => JSON.stringify(line)).join("\n"),
});

/** The template every create in a history forks: a full build's own sprite and its checkpoint. */
const TEMPLATE = "sbx-build-b1-abcdef";
const CHECKPOINT = "sbx-b1";

const makeSpritesFake = (fakeWorld: FakeWorld): ProviderFake => {
  const sprites = new Map<string, Sprite>();
  let seeded = 0;

  const spriteAnswer = (sprite: Sprite) => ({
    id: `sprite-${sprite.name}`,
    name: sprite.name,
    organization: "sbx-test",
    status: sprite.status,
    labels: sprite.labels,
    created_at: "2026-12-24T00:00:00Z",
    updated_at: "2026-12-24T00:00:00Z",
    environment_version: null,
    last_running_at: null,
    last_warming_at: null,
    url: null,
    url_settings: { auth: "sprite" },
    version: null,
    backend: "sprites_2",
  });

  const list = (url: URL) => {
    const prefix = url.searchParams.get("prefix") ?? "";
    const listed = [...sprites.values()]
      .filter((sprite) => sprite.name.startsWith(prefix))
      .toSorted((left, right) => left.name.localeCompare(right.name));
    const pageSize = Number(url.searchParams.get("max_results") ?? "50");
    const offset = Number(url.searchParams.get("continuation_token") ?? "0");
    const page = listed.slice(offset, offset + pageSize);
    const hasMore = offset + pageSize < listed.length;
    let next: string | null = null;
    if (hasMore) next = String(offset + pageSize);
    const answered = page.map(spriteAnswer);
    return json(200, {
      sprites: answered,
      data: answered,
      has_more: hasMore,
      next_continuation_token: next,
      pagination: { next_page_token: next, page_size: pageSize },
      running: 0,
      warm: 0,
      suspended: 0,
      cold: 0,
      org: { name: "sbx-test", running_limit: null, warm_limit: null },
      name: "sbx-test",
      running_limit: null,
      warm_limit: null,
    });
  };

  const fork = (template: string, fakeRequest: FakeRequest) => {
    const { id, new_sprite_name: name } = decodeForkBody(fakeRequest.body);
    if (template !== TEMPLATE || id !== CHECKPOINT) return notFound();
    if (sprites.has(name)) {
      return json(409, { error: "conflict", message: `a sprite named ${name} exists` });
    }
    sprites.set(name, { name, labels: ["sbx-build:b1"], status: "cold", origin: fakeWorld.step });
    return ndjson([
      { type: "info", message: `forking ${template}` },
      { type: "complete", name },
    ]);
  };

  const answer = (fakeRequest: FakeRequest): FakeAnswer => {
    if (fakeRequest.headers["authorization"] === undefined) {
      return json(401, { error: "unauthorized", message: "no token" });
    }
    const [version, collection, name, action] = fakeRequest.url.pathname
      .split("/")
      .filter((part) => part !== "");
    if (version !== "v1" || collection !== "sprites") return notFound();
    if (name === undefined) return list(fakeRequest.url);
    if (action === "fork") return fork(name, fakeRequest);
    const sprite = sprites.get(name);
    if (sprite === undefined) return notFound();
    if (action === undefined && fakeRequest.method === "GET")
      return json(200, spriteAnswer(sprite));
    if (action === undefined && fakeRequest.method === "DELETE") {
      sprites.delete(name);
      return { status: 204, body: "" };
    }
    if (action === undefined && fakeRequest.method === "PUT") {
      const { labels } = decodeLabels(fakeRequest.body);
      if (labels !== undefined) sprite.labels = labels;
      return json(200, spriteAnswer(sprite));
    }
    if (action === "suspend") {
      if (sprite.status === "running") sprite.status = "suspended";
      return ndjson([
        { type: "sprite_status", accepted: "suspend", name },
        { type: "sprite_stopped", status: sprite.status, name },
      ]);
    }
    if (action === "exec") {
      if (sprite.status === "error") {
        return json(409, { error: "conflict", message: "the sprite is broken" });
      }
      sprite.status = "running";
      return json(200, { exit_code: 0, stdout: "", stderr: "" });
    }
    return notFound();
  };

  return {
    answer,
    vms: () =>
      [...sprites.values()]
        .filter((sprite) => sprite.name !== TEMPLATE)
        .map((sprite): FakeVm => ({
          externalId: sprite.name,
          label: labelOf(sprite.labels),
          native: nativeOf(sprite),
          origin: sprite.origin,
        })),
    seed: ({ label, native, origin }) => {
      seeded += 1;
      let name = `a-persons-sprite-${seeded}`;
      let labels: ReadonlyArray<string> = [];
      if (label !== null) {
        name = `sbx-${label.slice(-8)}-seeded${seeded}`;
        labels = [`sbx:${label}`];
      }
      const sprite: Sprite = { name, labels, status: "running", origin };
      sprites.set(name, sprite);
      setNativeOf(sprite, native);
      return name;
    },
    setNative: (externalId, native) => {
      const sprite = sprites.get(externalId);
      if (sprite !== undefined) setNativeOf(sprite, native);
    },
    settle: () => {
      for (const sprite of sprites.values()) {
        if (sprite.status === "deleting") sprites.delete(sprite.name);
      }
    },
  };
};

const labelOf = (labels: ReadonlyArray<string>) => {
  const label = labels.find((candidate) => candidate.startsWith("sbx:"));
  if (label === undefined) return null;
  return label.slice("sbx:".length);
};

const nativeOf = (sprite: Sprite) => {
  const pausedBySbx = sprite.labels.includes(PAUSED_LABEL);
  if (sprite.status === "suspended" && pausedBySbx) return "suspended by sbx";
  if (sprite.status === "suspended") return "suspended by Sprites";
  if (sprite.status === "warm" && pausedBySbx) return "warm, paused by sbx";
  return sprite.status;
};

const setNativeOf = (sprite: Sprite, native: string) => {
  const unpaused = sprite.labels.filter((label) => label !== PAUSED_LABEL);
  sprite.labels = unpaused;
  if (native === "suspended by sbx" || native === "warm, paused by sbx") {
    sprite.labels = [...unpaused, PAUSED_LABEL];
  }
  if (native === "suspended by sbx" || native === "suspended by Sprites") {
    sprite.status = "suspended";
    return;
  }
  if (native === "warm, paused by sbx") {
    sprite.status = "warm";
    return;
  }
  sprite.status = native;
};

export const providersSprites: ProviderSpec = {
  providerId: Providers.Sprites,
  apiKey: "fm2_test_token",
  settings: {},
  image: `${TEMPLATE}/${CHECKPOINT}`,
  states: STATES,
  gone: ["deleting"],
  running: "running",
  paused: "suspended by sbx",
  createKey: true,
  neverExisted: "sbx-zzzzzzzz-zzzzzzzz",
  makeFake: makeSpritesFake,
};
