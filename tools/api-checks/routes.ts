import { HttpApi, type HttpApiGroup } from "effect/http-api";

export const repeatedRoutes = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>,
): Array<string> => {
  const owners = new Map<string, Array<string>>();
  HttpApi.reflect(api, {
    onGroup: () => undefined,
    onEndpoint: ({ group, endpoint }) => {
      const route = `${endpoint.method} ${endpoint.path}`;
      owners.set(route, [
        ...(owners.get(route) ?? []),
        `${group.identifier}.${endpoint.identifier}`,
      ]);
    },
  });
  return [...owners]
    .filter(([, endpoints]) => endpoints.length > 1)
    .map(([route, endpoints]) => `${route}: ${endpoints.join(", ")}`);
};
