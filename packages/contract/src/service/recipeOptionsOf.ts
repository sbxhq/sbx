import * as SchemaAST from "effect/SchemaAST";

import { type ServiceId, ServiceRecipes } from "./fields.ts";

/** What a recipe can write under a service's `with:`. */
export const recipeOptionsOf = (serviceId: ServiceId) =>
  Object.entries(ServiceRecipes[serviceId].options.fields).map(([option, schema]) => ({
    option,
    isList: SchemaAST.isArrays(schema.ast),
    required: !SchemaAST.isOptional(schema.ast),
    description: SchemaAST.resolveDescription(schema.ast),
  }));
