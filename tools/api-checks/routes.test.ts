import { Api } from "@sbx/contract";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { describe, expect, it } from "vite-plus/test";

import { repeatedRoutes } from "./routes.ts";

describe("API routes", () => {
  it("no two endpoints share a method and path", () => {
    expect(repeatedRoutes(Api)).toEqual([]);
  });

  it("reports endpoints in different groups that share a method and path", () => {
    const first = HttpApiGroup.make("first").add(HttpApiEndpoint.get("me", "/me")).prefix("/api");
    const second = HttpApiGroup.make("second").add(HttpApiEndpoint.get("self", "/api/me"));
    expect(repeatedRoutes(HttpApi.make("test").add(first).add(second))).toEqual([
      "GET /api/me: first.me, second.self",
    ]);
  });
});
