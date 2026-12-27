import { definePlugin } from "@oxlint/plugins";

import betterAuthCallsInAuth from "./rules/better-auth-calls-in-auth.ts";
import copyFromContract from "./rules/copy-from-contract.ts";
import earlyReturn from "./rules/early-return.ts";
import effectFnOverGen from "./rules/effect-fn-over-gen.ts";
import errorBuiltWhereFailed from "./rules/error-built-where-failed.ts";
import featureQueriesOwnTables from "./rules/feature-queries-own-tables.ts";
import fileNamedAfterExport from "./rules/file-named-after-export.ts";
import literalStatusFields from "./rules/literal-status-fields.ts";
import mutationNames from "./rules/mutation-names.ts";
import noDarkVariant from "./rules/no-dark-variant.ts";
import noDataErrors from "./rules/no-data-errors.ts";
import noEffectPromise from "./rules/no-effect-promise.ts";
import noForbiddenAsUnauthorized from "./rules/no-forbidden-as-unauthorized.ts";
import noHandWrittenTags from "./rules/no-hand-written-tags.ts";
import noImportRename from "./rules/no-import-rename.ts";
import noJsxProps from "./rules/no-jsx-props.ts";
import noLookOnElements from "./rules/no-look-on-elements.ts";
import noNameSets from "./rules/no-name-sets.ts";
import noOrphanedDocComment from "./rules/no-orphaned-doc-comment.ts";
import noPromiseCode from "./rules/no-promise-code.ts";
import noProviderStatePolling from "./rules/no-provider-state-polling.ts";
import noRawErrorLine from "./rules/no-raw-error-line.ts";
import noRawSql from "./rules/no-raw-sql.ts";
import noRawVendorHttp from "./rules/no-raw-vendor-http.ts";
import noSatisfies from "./rules/no-satisfies.ts";
import noSharedLookups from "./rules/no-shared-lookups.ts";
import noTestsOutsideTooling from "./rules/no-tests-outside-tooling.ts";
import noTypeAssertions from "./rules/no-type-assertions.ts";
import noUnknown from "./rules/no-unknown.ts";
import noVagueNames from "./rules/no-vague-names.ts";
import oneExportedComponent from "./rules/one-exported-component.ts";
import parameterNamedAfterType from "./rules/parameter-named-after-type.ts";
import plainCopy from "./rules/plain-copy.ts";
import queryKeyFromOptions from "./rules/query-key-from-options.ts";
import repositoryFullName from "./rules/repository-full-name.ts";
import requireSuppressionReason from "./rules/require-suppression-reason.ts";
import serviceKeyMatchesPath from "./rules/service-key-matches-path.ts";
import serviceWithMake from "./rules/service-with-make.ts";
import taggedEnumOverUnion from "./rules/tagged-enum-over-union.ts";
import thinRouteFiles from "./rules/thin-route-files.ts";
import typeFromSchema from "./rules/type-from-schema.ts";
import uniqueEndpointNames from "./rules/unique-endpoint-names.ts";
import workerSafeImports from "./rules/worker-safe-imports.ts";

export default definePlugin({
  meta: { name: "sbx" },
  rules: {
    "better-auth-calls-in-auth": betterAuthCallsInAuth,
    "copy-from-contract": copyFromContract,
    "early-return": earlyReturn,
    "effect-fn-over-gen": effectFnOverGen,
    "error-built-where-failed": errorBuiltWhereFailed,
    "feature-queries-own-tables": featureQueriesOwnTables,
    "file-named-after-export": fileNamedAfterExport,
    "literal-status-fields": literalStatusFields,
    "mutation-names": mutationNames,
    "no-dark-variant": noDarkVariant,
    "no-data-errors": noDataErrors,
    "no-effect-promise": noEffectPromise,
    "no-forbidden-as-unauthorized": noForbiddenAsUnauthorized,
    "no-hand-written-tags": noHandWrittenTags,
    "no-import-rename": noImportRename,
    "no-jsx-props": noJsxProps,
    "no-look-on-elements": noLookOnElements,
    "no-name-sets": noNameSets,
    "no-orphaned-doc-comment": noOrphanedDocComment,
    "no-promise-code": noPromiseCode,
    "no-provider-state-polling": noProviderStatePolling,
    "no-raw-error-line": noRawErrorLine,
    "no-raw-sql": noRawSql,
    "no-raw-vendor-http": noRawVendorHttp,
    "no-satisfies": noSatisfies,
    "no-shared-lookups": noSharedLookups,
    "no-tests-outside-tooling": noTestsOutsideTooling,
    "no-type-assertions": noTypeAssertions,
    "no-unknown": noUnknown,
    "no-vague-names": noVagueNames,
    "one-exported-component": oneExportedComponent,
    "parameter-named-after-type": parameterNamedAfterType,
    "plain-copy": plainCopy,
    "query-key-from-options": queryKeyFromOptions,
    "repository-full-name": repositoryFullName,
    "require-suppression-reason": requireSuppressionReason,
    "service-key-matches-path": serviceKeyMatchesPath,
    "service-with-make": serviceWithMake,
    "tagged-enum-over-union": taggedEnumOverUnion,
    "thin-route-files": thinRouteFiles,
    "type-from-schema": typeFromSchema,
    "unique-endpoint-names": uniqueEndpointNames,
    "worker-safe-imports": workerSafeImports,
  },
});
