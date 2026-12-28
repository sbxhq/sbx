import * as Fs from "node:fs";
import * as Path from "node:path";

import { HttpApi, type HttpApiGroup } from "effect/http-api";

const firstSegmentOf = (path: string) => path.split("/").find((segment) => segment !== "") ?? "";

const filesIn = (directory: string): ReadonlyArray<string> =>
  Fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = Path.join(directory, entry.name);
    if (entry.isDirectory()) return filesIn(path);
    return [path];
  });

/**
 * The first path segment of every page in a TanStack Router routes folder: pathless layouts
 * (`_signed-in`) and path params (`$slug`) aren't segments of their own.
 */
export const webRouteSegmentsIn = (routesDirectory: string): ReadonlySet<string> =>
  new Set(
    filesIn(routesDirectory)
      .filter((file) => file.endsWith(".tsx"))
      .flatMap((file) => {
        const segment = Path.relative(routesDirectory, file)
          .replace(/\.tsx$/u, "")
          .split(/[/.]/u)
          .find((part) => !part.startsWith("_") && !part.startsWith("$"));
        if (segment === undefined || segment === "index") return [];
        return [segment];
      }),
  );

/** What a web app serves at its root from its public folder, by name. */
export const publicNamesIn = (publicDirectory: string): ReadonlySet<string> =>
  new Set(Fs.readdirSync(publicDirectory));

/** The first segment of every endpoint's path in an HttpApi. */
export const apiSegmentsOf = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>,
): ReadonlySet<string> => {
  const segments = new Set<string>();
  HttpApi.reflect(api, {
    onGroup: () => undefined,
    onEndpoint: ({ endpoint }) => {
      segments.add(firstSegmentOf(endpoint.path));
    },
  });
  return segments;
};

const ROUTER_PATH = /HttpRouter\.add\(\s*"[^"]+",\s*"(\/[^"]*)"/gu;

/** The first segment of every route the server adds to its router beside the HttpApi. */
export const routerSegmentsIn = (serverSourceDirectory: string): ReadonlySet<string> =>
  new Set(
    filesIn(serverSourceDirectory)
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) =>
        [...Fs.readFileSync(file, "utf8").matchAll(ROUTER_PATH)].map((match) =>
          firstSegmentOf(match[1] ?? ""),
        ),
      )
      .filter((segment) => segment !== "" && segment !== "*"),
  );
