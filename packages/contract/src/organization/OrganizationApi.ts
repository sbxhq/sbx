import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication, OrganizationSummary } from "../account/AccountApi.ts";
import { TeamName } from "../account/fields.ts";

export const CreateTeam = Schema.Struct({ name: TeamName });

export class OrganizationApi extends HttpApiGroup.make("organization")
  .add(
    HttpApiEndpoint.post("createTeam", "/", {
      payload: CreateTeam,
      success: OrganizationSummary,
    }),
  )
  .middleware(Authentication)
  .prefix("/api/organizations") {}
