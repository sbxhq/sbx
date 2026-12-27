import * as FileSystem from "node:fs";
import * as Url from "node:url";

export const root = (path: string) => Url.fileURLToPath(new URL(`../${path}`, import.meta.url));

/** The non-empty values of a `.env` file; none when it doesn't exist. */
export const readEnvironmentFile = (path: string): Map<string, string> => {
  const values = new Map<string, string>();
  if (!FileSystem.existsSync(root(path))) return values;
  for (const line of FileSystem.readFileSync(root(path), "utf8").split("\n")) {
    const match = /^([A-Z0-9_]+)=(.*)$/u.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined && match[2] !== "") {
      values.set(match[1], match[2]);
    }
  }
  return values;
};

/** Sets these keys in a `.env` file, keeping its other lines; only its owner can read it. */
export const setEnvironmentValues = (path: string, values: Record<string, string>) => {
  const lines: Array<string> = [];
  if (FileSystem.existsSync(root(path))) {
    lines.push(...FileSystem.readFileSync(root(path), "utf8").replace(/\n$/u, "").split("\n"));
  }
  for (const [key, value] of Object.entries(values)) {
    const index = lines.findIndex((line) => line.startsWith(`${key}=`));
    if (index === -1) lines.push(`${key}=${value}`);
    else lines[index] = `${key}=${value}`;
  }
  FileSystem.writeFileSync(root(path), `${lines.join("\n")}\n`, { mode: 0o600 });
  FileSystem.chmodSync(root(path), 0o600);
};

export const SERVER_ENVIRONMENT = "apps/server/.env";
