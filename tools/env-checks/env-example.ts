import * as FileSystem from "node:fs";
import * as Path from "node:path";

export const keysOf = (file: string): Set<string> => {
  const keys = new Set<string>();
  if (!FileSystem.existsSync(file)) return keys;
  for (const line of FileSystem.readFileSync(file, "utf8").split("\n")) {
    const key = /^([A-Z0-9_]+)=/u.exec(line)?.[1];
    if (key !== undefined) keys.add(key);
  }
  return keys;
};

const sourceFiles = (directory: string): Array<string> =>
  FileSystem.readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
    .map((file) => Path.join(directory, file));

export const namesIn = (file: string, regExp: RegExp, names = new Set<string>()): Set<string> => {
  for (const match of FileSystem.readFileSync(file, "utf8").matchAll(regExp)) {
    const name = match[1];
    if (name !== undefined) names.add(name);
  }
  return names;
};

export const namesReadIn = (directory: string, regExp: RegExp): Set<string> => {
  const names = new Set<string>();
  for (const file of sourceFiles(directory)) namesIn(file, regExp, names);
  return names;
};

export const missingFrom = (example: Set<string>, used: Iterable<string>): Array<string> =>
  [...used].filter((name) => !example.has(name)).toSorted();
