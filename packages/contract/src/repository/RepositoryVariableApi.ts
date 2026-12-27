import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication } from "../account/AccountApi.ts";
import { RepositoryId, RepositoryVariableId, UserId } from "../ids.ts";
import {
  RepositoryNotFound,
  RepositoryVariableLimitReached,
  RepositoryVariableNotFound,
} from "./errors.ts";
import { RepositoryVariableType, RepositoryVariableValue } from "./fields.ts";
import { EnvName } from "./recipe.ts";

/**
 * One of the env every sandbox of the repository gets. Every value is in the secret store; a
 * secret one's `value` is null, since it is never sent back. `valueMissing` says the store has no
 * value for it, so sandboxes don't get it until it is set again.
 */
export const RepositoryVariableDetails = Schema.Struct({
  id: RepositoryVariableId,
  name: EnvName,
  type: RepositoryVariableType,
  value: Schema.NullOr(Schema.String),
  valueMissing: Schema.Boolean,
  updatedByUserId: Schema.NullOr(UserId),
  updatedAt: Schema.Date,
});
export type RepositoryVariableDetails = typeof RepositoryVariableDetails.Type;

export const SetRepositoryVariable = Schema.Struct({
  value: Schema.RedactedFromValue(RepositoryVariableValue),
  type: RepositoryVariableType,
});
export type SetRepositoryVariable = typeof SetRepositoryVariable.Type;

/** Many at once, as a pasted `.env` gives them; each one is added or replaced. */
export const ImportRepositoryVariables = Schema.Struct({
  variables: Schema.Array(
    Schema.Struct({ name: EnvName, value: Schema.RedactedFromValue(RepositoryVariableValue) }),
  ).check(Schema.isMinLength(1, { message: "Give at least one environment variable" })),
  type: RepositoryVariableType,
});
export type ImportRepositoryVariables = typeof ImportRepositoryVariables.Type;

const variablesParams = { repositoryId: RepositoryId };
const variableParams = { repositoryId: RepositoryId, name: EnvName };

export class RepositoryVariableApi extends HttpApiGroup.make("repositoryVariable")
  .add(
    HttpApiEndpoint.get("repositoryVariables", "/:repositoryId/variables", {
      params: variablesParams,
      success: Schema.Array(RepositoryVariableDetails),
      error: RepositoryNotFound,
    }),
    HttpApiEndpoint.put("setRepositoryVariable", "/:repositoryId/variables/:name", {
      params: variableParams,
      payload: SetRepositoryVariable,
      success: RepositoryVariableDetails,
      error: [RepositoryNotFound, RepositoryVariableLimitReached],
    }),
    HttpApiEndpoint.post("importRepositoryVariables", "/:repositoryId/variables/import", {
      params: variablesParams,
      payload: ImportRepositoryVariables,
      success: Schema.Array(RepositoryVariableDetails),
      error: [RepositoryNotFound, RepositoryVariableLimitReached],
    }),
    HttpApiEndpoint.delete("removeRepositoryVariable", "/:repositoryId/variables/:name", {
      params: variableParams,
      error: [RepositoryNotFound, RepositoryVariableNotFound],
    }),
  )
  .middleware(Authentication)
  .prefix("/api/repositories") {}
