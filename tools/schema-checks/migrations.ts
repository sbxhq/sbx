import * as Fs from "node:fs";
import * as Path from "node:path";

/** A migration folder (`<timestamp>_<name>`) and its snapshot's place in the history. */
export type Migration = {
  readonly folder: string;
  readonly id: string;
  readonly prevIds: ReadonlyArray<string>;
};

// drizzle-kit's first migration follows this id, which no snapshot has.
const ORIGIN = "00000000-0000-0000-0000-000000000000";

export const readMigrations = (directory: string): ReadonlyArray<Migration> =>
  Fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const snapshot: { id: string; prevIds: ReadonlyArray<string> } = JSON.parse(
        Fs.readFileSync(Path.join(directory, entry.name, "snapshot.json"), "utf8"),
      );
      return { folder: entry.name, id: snapshot.id, prevIds: snapshot.prevIds };
    })
    .toSorted((left, right) => left.folder.localeCompare(right.folder));

/** Each migration that two or more later ones follow, with those that follow it. */
export const forks = (migrations: ReadonlyArray<Migration>): ReadonlyMap<string, Array<string>> => {
  const folderOf = new Map(migrations.map((migration) => [migration.id, migration.folder]));
  const children = new Map<string, Array<string>>();
  for (const migration of migrations) {
    for (const prevId of migration.prevIds) {
      const parent = folderOf.get(prevId) ?? prevId;
      children.set(parent, [...(children.get(parent) ?? []), migration.folder]);
    }
  }
  return new Map([...children].filter(([, followers]) => followers.length > 1));
};

/** `folder: prevId` for every snapshot that follows one no migration has. */
export const missingParents = (migrations: ReadonlyArray<Migration>): ReadonlyArray<string> => {
  const ids = new Set(migrations.map((migration) => migration.id));
  return migrations.flatMap((migration) =>
    migration.prevIds
      .filter((prevId) => prevId !== ORIGIN && !ids.has(prevId))
      .map((prevId) => `${migration.folder}: ${prevId}`),
  );
};

/** The migrations no later one follows: one, the newest, when the history has a single end. */
export const heads = (migrations: ReadonlyArray<Migration>): ReadonlyArray<string> => {
  const followed = new Set(migrations.flatMap((migration) => migration.prevIds));
  return migrations
    .filter((migration) => !followed.has(migration.id))
    .map((migration) => migration.folder);
};

/**
 * drizzle-kit names a migration `<adjective>_<hero>` from two word lists in its CLI when
 * `generate` gets no `--name`; read them from there so the check follows its version.
 */
export const randomNameWords = (
  cliSource: string,
): { adjectives: ReadonlySet<string>; heroes: ReadonlySet<string> } => {
  const list = (variable: string) =>
    new Set(
      [
        ...(
          new RegExp(`\\b${variable} = \\[([^\\]]*)\\]`, "u").exec(cliSource)?.[1] ?? ""
        ).matchAll(/"([a-z_]+)"/gu),
      ].map((match) => match[1] ?? ""),
    );
  return { adjectives: list("adjectives"), heroes: list("heroes") };
};

export const isRandomName = (
  folder: string,
  words: { adjectives: ReadonlySet<string>; heroes: ReadonlySet<string> },
): boolean => {
  const name = folder.replace(/^\d+_/u, "");
  const separator = name.indexOf("_");
  if (separator === -1) return false;
  return (
    words.adjectives.has(name.slice(0, separator)) && words.heroes.has(name.slice(separator + 1))
  );
};
