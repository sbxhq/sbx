import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { RoleNotAllowed } from "../organization/errors.ts";
import { Authentication } from "../account/AccountApi.ts";
import { SandboxId, ServiceResourceId } from "../ids.ts";
import { SandboxNotFound } from "../sandbox/errors.ts";
import { ServiceResourceBusy, ServiceResourceNotFound } from "./errors.ts";
import { ServiceId, ServiceResourceStatus } from "./fields.ts";

/** A resource a service made for a sandbox; secret outputs never leave the server. */
export const ServiceResourceDetails = Schema.Struct({
  id: ServiceResourceId,
  sandboxId: SandboxId,
  /** The recipe's key for it (`services.<name>`). */
  name: Schema.String,
  serviceId: ServiceId,
  serviceName: Schema.String,
  status: ServiceResourceStatus,
  /** Its outputs that aren't secret, once made. */
  outputs: Schema.Record(Schema.String, Schema.String),
  error: Schema.NullOr(Schema.String),
  createdAt: Schema.Date,
});
export type ServiceResourceDetails = typeof ServiceResourceDetails.Type;

const sandboxParams = { sandboxId: SandboxId };
const resourceParams = { sandboxId: SandboxId, serviceResourceId: ServiceResourceId };

export class ServiceResourceApi extends HttpApiGroup.make("serviceResource")
  .add(
    HttpApiEndpoint.get("list", "/:sandboxId/resources", {
      params: sandboxParams,
      success: Schema.Array(ServiceResourceDetails),
      error: SandboxNotFound,
    }),
    HttpApiEndpoint.delete("remove", "/:sandboxId/resources/:serviceResourceId", {
      params: resourceParams,
      success: ServiceResourceDetails,
      error: [SandboxNotFound, ServiceResourceNotFound, ServiceResourceBusy, RoleNotAllowed],
    }),
    HttpApiEndpoint.post("reset", "/:sandboxId/resources/:serviceResourceId/reset", {
      params: resourceParams,
      success: ServiceResourceDetails,
      error: [SandboxNotFound, ServiceResourceNotFound, ServiceResourceBusy, RoleNotAllowed],
    }),
  )
  .middleware(Authentication)
  .prefix("/api/sandboxes") {}
