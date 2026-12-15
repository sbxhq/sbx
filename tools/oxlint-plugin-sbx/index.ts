import { definePlugin } from "@oxlint/plugins";

import earlyReturn from "./rules/early-return.ts";
import effectFnOverGen from "./rules/effect-fn-over-gen.ts";
import featureQueriesOwnTables from "./rules/feature-queries-own-tables.ts";
import fileNamedAfterExport from "./rules/file-named-after-export.ts";
import noEffectPromise from "./rules/no-effect-promise.ts";
import noDataErrors from "./rules/no-data-errors.ts";
import noImportRename from "./rules/no-import-rename.ts";
import noNameSets from "./rules/no-name-sets.ts";
import noSatisfies from "./rules/no-satisfies.ts";
import noSharedLookups from "./rules/no-shared-lookups.ts";
import noUnknown from "./rules/no-unknown.ts";
import serviceWithMake from "./rules/service-with-make.ts";
import taggedEnumOverUnion from "./rules/tagged-enum-over-union.ts";
import parameterNamedAfterType from "./rules/parameter-named-after-type.ts";
import noTestsOutsideTooling from "./rules/no-tests-outside-tooling.ts";
import noTypeAssertions from "./rules/no-type-assertions.ts";
import mutationNames from "./rules/mutation-names.ts";
import noVagueNames from "./rules/no-vague-names.ts";
import oneExportedComponent from "./rules/one-exported-component.ts";
import requireSuppressionReason from "./rules/require-suppression-reason.ts";
import serviceKeyMatchesPath from "./rules/service-key-matches-path.ts";
import thinRouteFiles from "./rules/thin-route-files.ts";
import typeFromSchema from "./rules/type-from-schema.ts";
import uniqueEndpointNames from "./rules/unique-endpoint-names.ts";

export default definePlugin({
  meta: { name: "sbx" },
  rules: {
    "early-return": earlyReturn,
    "effect-fn-over-gen": effectFnOverGen,
    "feature-queries-own-tables": featureQueriesOwnTables,
    "file-named-after-export": fileNamedAfterExport,
    "mutation-names": mutationNames,
    "no-effect-promise": noEffectPromise,
    "no-data-errors": noDataErrors,
    "no-import-rename": noImportRename,
    "no-name-sets": noNameSets,
    "no-satisfies": noSatisfies,
    "no-shared-lookups": noSharedLookups,
    "no-unknown": noUnknown,
    "service-with-make": serviceWithMake,
    "tagged-enum-over-union": taggedEnumOverUnion,
    "parameter-named-after-type": parameterNamedAfterType,
    "no-tests-outside-tooling": noTestsOutsideTooling,
    "no-type-assertions": noTypeAssertions,
    "no-vague-names": noVagueNames,
    "one-exported-component": oneExportedComponent,
    "require-suppression-reason": requireSuppressionReason,
    "service-key-matches-path": serviceKeyMatchesPath,
    "thin-route-files": thinRouteFiles,
    "type-from-schema": typeFromSchema,
    "unique-endpoint-names": uniqueEndpointNames,
  },
});
