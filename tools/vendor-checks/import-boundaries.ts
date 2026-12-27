/** An import only some folders may make, as `IMPORT_BOUNDARIES` in vite.config.ts lists it. */
export type ImportBoundary = {
  readonly group: ReadonlyArray<string>;
  readonly message: string;
  readonly homes: ReadonlyArray<string>;
};

type ImportPattern = { readonly group: ReadonlyArray<string>; readonly message: string };

/** One `eslint/no-restricted-imports` list: the files it applies to and its patterns. */
export type RestrictedImports = {
  readonly files: ReadonlyArray<string>;
  readonly patterns: ReadonlyArray<ImportPattern>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const strings = (value: unknown, where: string): ReadonlyArray<string> => {
  if (Array.isArray(value) && value.every((text) => typeof text === "string")) return value;
  throw new Error(`${where} is not a list of strings`);
};

const importPattern = (value: unknown, where: string): ImportPattern => {
  if (!isRecord(value) || typeof value.message !== "string") {
    throw new Error(`${where} has no message`);
  }
  return { group: strings(value.group, `${where}'s group`), message: value.message };
};

const restrictedImportsOf = (
  rules: unknown,
  files: ReadonlyArray<string>,
): ReadonlyArray<RestrictedImports> => {
  if (!isRecord(rules)) return [];
  const rule = rules["eslint/no-restricted-imports"];
  if (rule === undefined) return [];
  const where = files.join(", ");
  if (!Array.isArray(rule) || !isRecord(rule[1]) || !Array.isArray(rule[1].patterns)) {
    throw new Error(`${where}: eslint/no-restricted-imports has no patterns`);
  }
  return [{ files, patterns: rule[1].patterns.map((pattern) => importPattern(pattern, where)) }];
};

const lintOf = (defaultExport: unknown) => {
  if (!isRecord(defaultExport)) return undefined;
  return defaultExport.lint;
};

/** vite.config.ts's boundaries table and every list of restricted imports, root's first. */
export const importBoundariesOf = (
  config: unknown,
): {
  readonly boundaries: ReadonlyArray<ImportBoundary>;
  readonly lists: ReadonlyArray<RestrictedImports>;
} => {
  if (!isRecord(config) || !Array.isArray(config.IMPORT_BOUNDARIES)) {
    throw new Error("vite.config.ts exports no IMPORT_BOUNDARIES");
  }
  const boundaries = config.IMPORT_BOUNDARIES.map((boundary: unknown, index) => {
    const where = `IMPORT_BOUNDARIES[${index}]`;
    if (!isRecord(boundary)) throw new Error(`${where} is not an object`);
    return { ...importPattern(boundary, where), homes: strings(boundary.homes, `${where}.homes`) };
  });
  const lint = lintOf(config.default);
  if (!isRecord(lint) || !Array.isArray(lint.overrides)) {
    throw new Error("vite.config.ts has no lint overrides");
  }
  const overrides = lint.overrides.flatMap((override: unknown) => {
    if (!isRecord(override)) return [];
    return restrictedImportsOf(override.rules, strings(override.files, "an override's files"));
  });
  return { boundaries, lists: [...restrictedImportsOf(lint.rules, ["**"]), ...overrides] };
};

const covers = (pattern: string, dependency: string) =>
  pattern === dependency || (pattern.endsWith("/*") && dependency.startsWith(pattern.slice(0, -1)));

/** Every dependency that isn't covered by exactly one boundary, with how many cover it. */
export const dependenciesWithoutOneHome = (
  dependencies: ReadonlyArray<string>,
  boundaries: ReadonlyArray<ImportBoundary>,
): ReadonlyArray<string> =>
  dependencies.flatMap((dependency) => {
    const count = boundaries.filter(({ group }) =>
      group.some((pattern) => covers(pattern, dependency)),
    ).length;
    if (count === 1) return [];
    return [`${dependency}: ${count} boundaries`];
  });

const isInside = (file: string, home: string) => file === home || file.startsWith(`${home}/`);

/**
 * Every list that misses a boundary its files are outside the homes of, holds one whose homes
 * hold all its files, or repeats one.
 */
export const misplacedBoundaries = (
  lists: ReadonlyArray<RestrictedImports>,
  boundaries: ReadonlyArray<ImportBoundary>,
): ReadonlyArray<string> =>
  lists.flatMap(({ files, patterns }) =>
    boundaries.flatMap((boundary) => {
      const isHome = files.every((file) => boundary.homes.some((home) => isInside(file, home)));
      const count = patterns.filter(
        ({ group, message }) =>
          message === boundary.message && group.join("|") === boundary.group.join("|"),
      ).length;
      const listed = `${files.join(", ")}: ${boundary.group[0]} listed ${count} times`;
      if (isHome && count === 0) return [];
      if (isHome) return [`${listed} in its home`];
      if (count === 1) return [];
      return [`${listed}, not once`];
    }),
  );
