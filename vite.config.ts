import * as EffectPresets from "@effect/tsgo/oxlint-presets";
import { defineConfig } from "vite-plus";

const providerImports = (sdk: string, home: string) => ({
  group: [sdk, `${sdk}/*`],
  message: `Only ${home} talks to this provider. Everywhere else, use the Connection service and its ProviderClient so providers stay replaceable.`,
});

const E2B_IMPORTS = providerImports(
  "@distilled.cloud/e2b",
  "apps/server/src/connection/provider/e2b",
);
const BOAT_IMPORTS = providerImports(
  "@distilled.cloud/boat-dev",
  "apps/server/src/connection/provider/boat",
);
const DAYTONA_IMPORTS = providerImports(
  "@distilled.cloud/daytona",
  "apps/server/src/connection/provider/daytona",
);
const MODAL_IMPORTS = providerImports(
  "@distilled.cloud/modal",
  "apps/server/src/connection/provider/modal",
);
const PROVIDER_SDK_IMPORTS = {
  group: ["@distilled.cloud/core", "@distilled.cloud/core/*"],
  message:
    "Only apps/server/src/connection/provider, apps/server/src/service/client and apps/server/src/external use distilled's core. Everywhere else, use a ProviderClient or a ServiceClient.",
};
const NEON_IMPORTS = {
  group: ["@distilled.cloud/neon", "@distilled.cloud/neon/*"],
  message:
    "Only apps/server/src/service/client/neon talks to this service. Everywhere else, use a ServiceClient so services stay replaceable.",
};
const PLANETSCALE_IMPORTS = {
  group: ["@distilled.cloud/planetscale", "@distilled.cloud/planetscale/*"],
  message:
    "Only apps/server/src/service/client/planetscale talks to this service. Everywhere else, use a ServiceClient so services stay replaceable.",
};
const INFISICAL_IMPORTS = {
  group: ["@distilled.cloud/infisical", "@distilled.cloud/infisical/*"],
  message:
    "Only apps/server/src/secret talks to the secret store. Everywhere else, use the SecretStore service.",
};
const GITHUB_IMPORTS = {
  group: ["@distilled.cloud/github", "@distilled.cloud/github/*"],
  message:
    "Only apps/server/src/github talks to GitHub's SDK. Everywhere else, use that feature's services.",
};
const POLAR_IMPORTS = {
  group: ["@distilled.cloud/polar", "@distilled.cloud/polar/*"],
  message:
    "Only apps/server/src/billing talks to the payment provider. Everywhere else, use BillingPlan.",
};
const PROVIDER_IMPORTS = [
  E2B_IMPORTS,
  BOAT_IMPORTS,
  DAYTONA_IMPORTS,
  MODAL_IMPORTS,
  PROVIDER_SDK_IMPORTS,
  NEON_IMPORTS,
  PLANETSCALE_IMPORTS,
  INFISICAL_IMPORTS,
  GITHUB_IMPORTS,
  POLAR_IMPORTS,
  POLAR_IMPORTS,
];

const UI_LIBRARY_IMPORTS = [
  {
    group: ["@base-ui/react", "@base-ui/react/*"],
    message:
      "Only packages/ui imports Base UI. Use a component from @sbx/ui/components/*, or add one with `bunx shadcn add <name>` in apps/web.",
  },
];

/**
 * A feature that splits by role keeps its definitions at its root (tables, record, machine, the
 * entity's messages, the workflow's definition) and its implementations in api/, operation/ and
 * worker/. Imports point toward the root, and worker/ may start the workflow in operation/; no two
 * folders import each other.
 */
const FEATURE_ROOT_IMPORTS = [
  {
    group: ["./api/*", "./operation/*", "./worker/*"],
    message:
      "A feature's root holds its definitions and imports none of its api/, operation/ or worker/. Move what both need to the root.",
  },
];
const FEATURE_API_IMPORTS = [
  {
    group: ["../operation/*", "../worker/*", "../../**/operation/*", "../../**/worker/*"],
    message:
      "api/ answers a request: it writes a row and stores a message for the entity. Import the definitions from the feature's root instead.",
  },
];
const FEATURE_OPERATION_IMPORTS = [
  {
    group: ["../api/*", "../worker/*", "../../**/api/*", "../../**/worker/*"],
    message:
      "operation/ is the workflow: its steps and body use the feature's root, never api/ or worker/. Move what both need to the root.",
  },
];
const FEATURE_WORKER_IMPORTS = [
  {
    group: ["../api/*", "../../**/api/*"],
    message:
      "worker/ runs what the entity is sent; it uses the feature's root and operation/, never api/. Move what both need to the root.",
  },
];

const HANDLER_IMPORTS = [
  {
    group: ["drizzle-orm", "drizzle-orm/*", "**/database/*", "**/schema.ts"],
    message:
      "Handlers stay thin: they call their feature's service (<Feature>.ts), which owns the queries.",
  },
];

export default defineConfig({
  test: {
    environment: "node",
    include: ["tools/**/*.test.ts", "e2e/**/*.test.ts"],
  },
  fmt: {
    ignorePatterns: [
      "node_modules",
      "dist",
      ".vite-plus",
      ".alchemy",
      "bun.lock",
      ".claude/skills/**",
      "docs/spikes/**",
      ".repos/**",
      "apps/*/drizzle/**",
      "apps/web/src/routeTree.gen.ts",
    ],
    sortPackageJson: {},
  },
  lint: {
    ignorePatterns: [
      "node_modules",
      "dist",
      ".vite-plus",
      ".alchemy",
      ".claude/skills/**",
      "docs/spikes/**",
      ".repos/**",
      "apps/web/src/routeTree.gen.ts",
    ],
    plugins: ["eslint", "oxc", "typescript", "unicorn", "import", "effecttsgo"],
    jsPlugins: [
      "./tools/oxlint-plugin-sbx/index.ts",
      "@shadcn/lint",
      { name: "react-compiler", specifier: "eslint-plugin-react-hooks" },
    ],
    settings: {
      shadcn: { ui: "@sbx/ui/components" },
    },
    categories: {
      correctness: "error",
      suspicious: "error",
      perf: "warn",
    },
    rules: {
      // Effect's own lint rules, from @effect/tsgo (run through `effect-tsgo vp …`).
      ...EffectPresets.strict.rules,
      // We build on Effect's HttpApi, Cluster and Workflow modules, which it marks unstable.
      "effecttsgo/unstable-api-usage": "off",
      // The circuit breaker is Effect's experimental `CircuitBreaker`, chosen on purpose.
      "effecttsgo/experimental-api-usage": "off",
      // Branded ids are Schemas in the contract; Schema classes describe records, not ids.
      "effecttsgo/schema-class-missing-brand": "off",
      // tsc checks that every path returns; this rule reads an exhaustive switch as missing one.
      "typescript/consistent-return": "off",
      "sbx/no-tests-outside-tooling": "error",
      "eslint/no-ternary": "error",
      // A library's conventions win over our style: Effect tells union cases apart by `_tag`.
      "eslint/no-underscore-dangle": ["error", { allow: ["_tag"] }],
      "import/no-cycle": "error",
      "sbx/no-satisfies": "error",
      "sbx/early-return": "error",
      "eslint/no-else-return": ["error", { allowElseIf: false }],
      "eslint/no-lonely-if": "error",
      "sbx/parameter-named-after-type": "error",
      "sbx/file-named-after-export": "error",
      "sbx/effect-fn-over-gen": "error",
      "sbx/no-effect-promise": "error",
      "sbx/no-data-errors": "error",
      "sbx/require-suppression-reason": "error",
      "sbx/service-key-matches-path": "error",
      "sbx/service-with-make": "error",
      "sbx/unique-endpoint-names": "error",
      "sbx/no-vague-names": "error",
      "sbx/no-type-assertions": "error",
      "sbx/no-import-rename": "error",
      "sbx/type-from-schema": "error",
      "sbx/tagged-enum-over-union": "error",
      "eslint/no-restricted-imports": [
        "error",
        { patterns: [...PROVIDER_IMPORTS, ...UI_LIBRARY_IMPORTS] },
      ],
      "typescript/no-explicit-any": "error",
      "typescript/no-non-null-assertion": "error",
    },
    overrides: [
      {
        // The app's code, where Effect is: a fixed list of names is a Schema. Tooling keeps plain Sets.
        files: ["apps/**", "packages/**"],
        rules: { "sbx/no-name-sets": "error", "sbx/no-unknown": "error" },
      },
      {
        files: ["apps/web/**", "packages/ui/**"],
        plugins: ["react"],
        rules: {
          "react/react-in-jsx-scope": "off",
          "import/no-unassigned-import": ["error", { allow: ["**/*.css"] }],
          "shadcn/no-raw-colors": "error",
          "shadcn/no-unknown-classes": "error",
          "react-compiler/static-components": "error",
          "react-compiler/use-memo": "error",
          "react-compiler/void-use-memo": "error",
          "react-compiler/preserve-manual-memoization": "error",
          "react-compiler/incompatible-library": "error",
          "react-compiler/immutability": "error",
          "react-compiler/globals": "error",
          "react-compiler/refs": "error",
          "react-compiler/set-state-in-effect": "error",
          "react-compiler/error-boundaries": "error",
          "react-compiler/purity": "error",
          "react-compiler/unsupported-syntax": "error",
          "react-compiler/config": "error",
          "react-compiler/gating": "error",
          "react/jsx-no-constructed-context-values": "off",
        },
      },
      {
        files: ["apps/web/**"],
        rules: {
          "shadcn/no-restyle": ["error", { allow: ["layout"] }],
          "shadcn/require-static-classes": "error",
          "shadcn/no-arbitrary-values": ["error", { allow: ["layout"] }],
        },
      },
      {
        files: ["apps/web/src/**"],
        rules: {
          "sbx/thin-route-files": "error",
          "sbx/one-exported-component": "error",
          "sbx/mutation-names": "error",
          "eslint/no-restricted-globals": [
            "error",
            {
              name: "fetch",
              message:
                "Call the server through the typed client: runApi((client) => client.<endpoint>(), signal) from src/shared/api.ts.",
            },
          ],
        },
      },
      {
        files: ["packages/ui/**"],
        rules: {
          "eslint/no-restricted-imports": ["error", { patterns: PROVIDER_IMPORTS }],
        },
      },
      {
        // Code copied in by the shadcn CLI follows upstream style so `shadcn add` stays clean;
        // the React Compiler and correctness rules still apply.
        files: ["packages/ui/src/components/**", "packages/ui/src/hooks/**"],
        rules: {
          "sbx/no-type-assertions": "off",
          "sbx/no-unknown": "off",
          "sbx/no-import-rename": "off",
          "eslint/no-ternary": "off",
          "eslint/no-shadow": "off",
          "sbx/no-vague-names": "off",
          "sbx/parameter-named-after-type": "off",
          "typescript/no-unsafe-type-assertion": "off",
        },
      },
      {
        files: ["apps/server/src/**"],
        rules: { "sbx/feature-queries-own-tables": "error", "sbx/no-shared-lookups": "error" },
      },
      {
        files: ["apps/server/src/cache/settledCache.ts"],
        rules: { "sbx/no-shared-lookups": "off" },
      },
      {
        files: ["apps/server/src/*/*.ts"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            { patterns: [...PROVIDER_IMPORTS, ...UI_LIBRARY_IMPORTS, ...FEATURE_ROOT_IMPORTS] },
          ],
        },
      },
      {
        files: ["apps/server/src/github/*.ts"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                E2B_IMPORTS,
                BOAT_IMPORTS,
                DAYTONA_IMPORTS,
                MODAL_IMPORTS,
                PROVIDER_SDK_IMPORTS,
                NEON_IMPORTS,
                PLANETSCALE_IMPORTS,
                INFISICAL_IMPORTS,
                POLAR_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
                ...FEATURE_ROOT_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/ssh/*.ts"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                E2B_IMPORTS,
                BOAT_IMPORTS,
                DAYTONA_IMPORTS,
                MODAL_IMPORTS,
                PROVIDER_SDK_IMPORTS,
                NEON_IMPORTS,
                PLANETSCALE_IMPORTS,
                INFISICAL_IMPORTS,
                GITHUB_IMPORTS,
                POLAR_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
                ...FEATURE_ROOT_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/*/api/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            { patterns: [...PROVIDER_IMPORTS, ...UI_LIBRARY_IMPORTS, ...FEATURE_API_IMPORTS] },
          ],
        },
      },
      {
        files: ["apps/server/src/*/operation/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [...PROVIDER_IMPORTS, ...UI_LIBRARY_IMPORTS, ...FEATURE_OPERATION_IMPORTS],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/*/worker/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            { patterns: [...PROVIDER_IMPORTS, ...UI_LIBRARY_IMPORTS, ...FEATURE_WORKER_IMPORTS] },
          ],
        },
      },
      {
        files: ["apps/server/src/**/*Handlers.ts"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            { patterns: [...PROVIDER_IMPORTS, ...UI_LIBRARY_IMPORTS, ...HANDLER_IMPORTS] },
          ],
        },
      },
      {
        files: ["apps/server/src/*/api/*Handlers.ts"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                ...PROVIDER_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
                ...HANDLER_IMPORTS,
                ...FEATURE_API_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: [
          "apps/server/src/connection/provider/*.ts",
          "apps/server/src/service/client/*.ts",
          "apps/server/src/external/**",
        ],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                E2B_IMPORTS,
                BOAT_IMPORTS,
                DAYTONA_IMPORTS,
                MODAL_IMPORTS,
                NEON_IMPORTS,
                PLANETSCALE_IMPORTS,
                INFISICAL_IMPORTS,
                GITHUB_IMPORTS,
                POLAR_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/connection/provider/e2b/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                BOAT_IMPORTS,
                DAYTONA_IMPORTS,
                MODAL_IMPORTS,
                NEON_IMPORTS,
                PLANETSCALE_IMPORTS,
                INFISICAL_IMPORTS,
                GITHUB_IMPORTS,
                POLAR_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/connection/provider/boat/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                E2B_IMPORTS,
                DAYTONA_IMPORTS,
                MODAL_IMPORTS,
                NEON_IMPORTS,
                PLANETSCALE_IMPORTS,
                INFISICAL_IMPORTS,
                GITHUB_IMPORTS,
                POLAR_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/connection/provider/daytona/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                E2B_IMPORTS,
                BOAT_IMPORTS,
                MODAL_IMPORTS,
                NEON_IMPORTS,
                PLANETSCALE_IMPORTS,
                INFISICAL_IMPORTS,
                GITHUB_IMPORTS,
                POLAR_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/connection/provider/modal/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                E2B_IMPORTS,
                BOAT_IMPORTS,
                DAYTONA_IMPORTS,
                NEON_IMPORTS,
                PLANETSCALE_IMPORTS,
                INFISICAL_IMPORTS,
                GITHUB_IMPORTS,
                POLAR_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/service/client/neon/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                E2B_IMPORTS,
                BOAT_IMPORTS,
                DAYTONA_IMPORTS,
                MODAL_IMPORTS,
                PLANETSCALE_IMPORTS,
                INFISICAL_IMPORTS,
                GITHUB_IMPORTS,
                POLAR_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/service/client/planetscale/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                E2B_IMPORTS,
                BOAT_IMPORTS,
                DAYTONA_IMPORTS,
                MODAL_IMPORTS,
                NEON_IMPORTS,
                INFISICAL_IMPORTS,
                GITHUB_IMPORTS,
                POLAR_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/service/client/infisical/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                E2B_IMPORTS,
                BOAT_IMPORTS,
                DAYTONA_IMPORTS,
                MODAL_IMPORTS,
                NEON_IMPORTS,
                PLANETSCALE_IMPORTS,
                GITHUB_IMPORTS,
                POLAR_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/service/client/tinybird/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                E2B_IMPORTS,
                BOAT_IMPORTS,
                DAYTONA_IMPORTS,
                MODAL_IMPORTS,
                NEON_IMPORTS,
                PLANETSCALE_IMPORTS,
                INFISICAL_IMPORTS,
                GITHUB_IMPORTS,
                POLAR_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/billing/*.ts"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                E2B_IMPORTS,
                BOAT_IMPORTS,
                DAYTONA_IMPORTS,
                MODAL_IMPORTS,
                PROVIDER_SDK_IMPORTS,
                NEON_IMPORTS,
                PLANETSCALE_IMPORTS,
                INFISICAL_IMPORTS,
                GITHUB_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
                ...FEATURE_ROOT_IMPORTS,
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/secret/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                E2B_IMPORTS,
                BOAT_IMPORTS,
                DAYTONA_IMPORTS,
                MODAL_IMPORTS,
                PROVIDER_SDK_IMPORTS,
                NEON_IMPORTS,
                PLANETSCALE_IMPORTS,
                GITHUB_IMPORTS,
                POLAR_IMPORTS,
                ...UI_LIBRARY_IMPORTS,
                ...FEATURE_ROOT_IMPORTS,
              ],
            },
          ],
        },
      },
    ],
    options: {
      typeAware: true,
      reportUnusedDisableDirectives: "error",
    },
  },
});
