import * as Fs from "node:fs";
import * as Path from "node:path";

import { HttpApi, type HttpApiGroup } from "effect/http-api";

const SOURCE = /\.(ts|tsx)$/u;
// The typed client's calls: `client.<group>.<endpoint>`, `sbx.client.<group>.<endpoint>` too.
const CALL = /\bclient\.([A-Za-z]+)\.([A-Za-z]+)\b/gu;

const sourceFiles = (directory: string): ReadonlyArray<string> =>
  Fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = Path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (SOURCE.test(entry.name)) return [path];
    return [];
  });

/** Every `group.endpoint` the code under `directory` calls through the typed client. */
export const endpointsCalledIn = (directory: string): ReadonlySet<string> =>
  new Set(
    sourceFiles(directory).flatMap((file) =>
      [...Fs.readFileSync(file, "utf8").matchAll(CALL)].map(
        (match) => `${match[1] ?? ""}.${match[2] ?? ""}`,
      ),
    ),
  );

export const endpointNames = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>,
): ReadonlySet<string> => {
  const names = new Set<string>();
  HttpApi.reflect(api, {
    onGroup: () => undefined,
    onEndpoint: ({ group, endpoint }) => {
      names.add(`${group.identifier}.${endpoint.identifier}`);
    },
  });
  return names;
};
