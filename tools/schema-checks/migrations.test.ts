import * as Fs from "node:fs";
import * as Module from "node:module";
import * as Url from "node:url";

import { describe, expect, it } from "vite-plus/test";

import {
  forks,
  heads,
  isRandomName,
  missingParents,
  randomNameWords,
  readMigrations,
} from "./migrations.ts";

/**
 * The migrations are one history, each named for what it changes. Two branches that each
 * generate a migration both follow the same snapshot (7279ca23 and 1da0c08d fixed that by hand),
 * and `drizzle-kit generate` without `--name` picks a random `<adjective>_<hero>`, which says
 * nothing about the change (11 of 61 on main). A committed migration is never edited, so the
 * ones already on main stay as they are.
 */
const path = (relative: string) => Url.fileURLToPath(new URL(`../../${relative}`, import.meta.url));

const migrations = readMigrations(path("apps/server/drizzle"));

const COMMITTED = "committed on main; a committed migration is never edited";

const FORKS = new Map([
  ["20261207152433_device_codes", `${COMMITTED}, joined by 20261208212430_agent_sessions`],
  [
    "20261214230116_service_key_guides",
    `${COMMITTED}, joined by 20261216232340_sandbox_unprepared`,
  ],
  [
    "20261221235403_hosted_services",
    `${COMMITTED}, joined by 20261222194114_special_victor_mancha`,
  ],
]);

const RANDOM_NAMES = new Map(
  [
    "20261202160345_amused_sphinx",
    "20261203133514_special_chamber",
    "20261204111757_nifty_steve_rogers",
    "20261204114114_silky_skreet",
    "20261221163146_absent_hex",
    "20261221203641_plain_titanium_man",
    "20261221230932_futuristic_fixer",
    "20261221231815_workable_ma_gnuci",
    "20261222002831_flat_fallen_one",
    "20261222194114_special_victor_mancha",
    "20261224025058_green_nebula",
    "20261224214512_fantastic_khan",
  ].map((folder) => [folder, COMMITTED]),
);

const words = randomNameWords(
  Fs.readFileSync(
    Module.createRequire(path("apps/server/package.json")).resolve("drizzle-kit/cli"),
    "utf8",
  ),
);

describe("migrations", () => {
  it("every snapshot follows one that exists", () => {
    expect(missingParents(migrations)).toEqual([]);
  });

  it("no two migrations follow the same one, but the listed forks", () => {
    expect([...forks(migrations).keys()].filter((folder) => !FORKS.has(folder))).toEqual([]);
  });

  it("every listed fork is still one", () => {
    expect([...FORKS.keys()].filter((folder) => !forks(migrations).has(folder))).toEqual([]);
  });

  it("the history ends in one migration, the newest", () => {
    expect(heads(migrations)).toEqual([migrations.at(-1)?.folder]);
  });

  it("no migration keeps drizzle-kit's random name, but the listed ones", () => {
    expect(words.adjectives.size).toBeGreaterThan(100);
    expect(words.heroes.size).toBeGreaterThan(100);
    expect(
      migrations
        .filter((migration) => isRandomName(migration.folder, words))
        .map((migration) => migration.folder),
    ).toEqual([...RANDOM_NAMES.keys()]);
  });

  it("reports a fork, a missing parent and a second end", () => {
    const history = [
      { folder: "1_first", id: "a", prevIds: ["00000000-0000-0000-0000-000000000000"] },
      { folder: "2_left", id: "b", prevIds: ["a"] },
      { folder: "3_right", id: "c", prevIds: ["a"] },
      { folder: "4_orphan", id: "d", prevIds: ["z"] },
    ];
    expect([...forks(history)]).toEqual([["1_first", ["2_left", "3_right"]]]);
    expect(missingParents(history)).toEqual(["4_orphan: z"]);
    expect(heads(history)).toEqual(["2_left", "3_right", "4_orphan"]);
  });

  it("tells a random name from a chosen one", () => {
    expect(isRandomName("20261202160345_amused_sphinx", words)).toBe(true);
    expect(isRandomName("20261221231815_workable_ma_gnuci", words)).toBe(true);
    expect(isRandomName("20261222141250_more_providers", words)).toBe(false);
    expect(isRandomName("20261120000954_better_auth", words)).toBe(false);
  });
});
