import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication } from "../account/AccountApi.ts";
import { OrganizationNotFound } from "../account/errors.ts";
import { OrganizationId } from "../ids.ts";
import { OrganizationSlugTaken, RoleNotAllowed } from "./errors.ts";
import { OrganizationSlug } from "./slugs.ts";

export const SlugChange = Schema.Struct({ slug: OrganizationSlug });
export type SlugChange = typeof SlugChange.Type;

/** An organization the person is in, named in the path rather than taken from the request. */
export class OrganizationApi extends HttpApiGroup.make("organization")
  .add(
    HttpApiEndpoint.put("changeSlug", "/:organizationId/slug", {
      params: { organizationId: OrganizationId },
      payload: SlugChange,
      success: SlugChange,
      error: [OrganizationSlugTaken, OrganizationNotFound, RoleNotAllowed],
    }),
  )
  .middleware(Authentication)
  .prefix("/api/organizations") {}
