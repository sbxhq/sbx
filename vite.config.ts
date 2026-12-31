import * as EffectPresets from "@effect/tsgo/oxlint-presets";
import { defineConfig } from "vite-plus";

type ImportPattern = { readonly group: ReadonlyArray<string>; readonly message: string };

/** Imports only some folders may make: their patterns, what to use instead, and those folders. */
type ImportBoundary = ImportPattern & { readonly homes: ReadonlyArray<string> };

const vendorSdk = (sdk: string, homes: ReadonlyArray<string>, message: string): ImportBoundary => ({
  group: [sdk, `${sdk}/*`],
  message,
  homes,
});
const providerSdk = (sdk: string, home: string) =>
  vendorSdk(
    sdk,
    [home],
    `Only ${home} talks to this provider. Everywhere else, use the Connection service and its ProviderClient so providers stay replaceable.`,
  );
const serviceSdk = (sdk: string, home: string) =>
  vendorSdk(
    sdk,
    [home],
    `Only ${home} talks to this service. Everywhere else, use a ServiceClient so services stay replaceable.`,
  );

/**
 * Every vendor SDK with the folders that may import it (one entry each), then the other packages
 * only some folders may import. oxlint replaces `eslint/no-restricted-imports` in each override
 * instead of merging it, and hand-written lists drifted (32213f2e, c4dbf744, 3d4c6b8a), so no
 * override writes its list out: `restrictedImports` computes it from this table. Checked by
 * tools/boundary-checks.
 */
export const IMPORT_BOUNDARIES: ReadonlyArray<ImportBoundary> = [
  providerSdk("@distilled.cloud/e2b", "apps/server/src/connection/provider/e2b"),
  providerSdk("@distilled.cloud/boat-dev", "apps/server/src/connection/provider/boat"),
  providerSdk("@distilled.cloud/daytona", "apps/server/src/connection/provider/daytona"),
  providerSdk("@distilled.cloud/modal", "apps/server/src/connection/provider/modal"),
  providerSdk("@distilled.cloud/fly-io", "apps/server/src/connection/provider/sprites"),
  providerSdk("@distilled.cloud/vercel", "apps/server/src/connection/provider/vercel"),
  providerSdk("@distilled.cloud/boxd", "apps/server/src/connection/provider/boxd"),
  serviceSdk("@distilled.cloud/neon", "apps/server/src/service/client/neon"),
  serviceSdk("@distilled.cloud/planetscale", "apps/server/src/service/client/planetscale"),
  serviceSdk("@distilled.cloud/supabase", "apps/server/src/service/client/supabase"),
  serviceSdk("@distilled.cloud/turso", "apps/server/src/service/client/turso"),
  serviceSdk("@distilled.cloud/doppler", "apps/server/src/service/client/doppler"),
  serviceSdk("@distilled.cloud/meilisearch", "apps/server/src/service/client/meilisearch"),
  serviceSdk("@distilled.cloud/opensearch", "apps/server/src/service/client/opensearch"),
  serviceSdk("@distilled.cloud/turbopuffer", "apps/server/src/service/client/turbopuffer"),
  vendorSdk(
    "@distilled.cloud/infisical",
    ["apps/server/src/secret", "apps/server/src/service/client/infisical"],
    "Only apps/server/src/secret talks to the secret store. Everywhere else, use the SecretStore service.",
  ),
  vendorSdk(
    "@distilled.cloud/github",
    ["apps/server/src/github"],
    "Only apps/server/src/github talks to GitHub's SDK. Everywhere else, use that feature's services.",
  ),
  vendorSdk(
    "@distilled.cloud/polar",
    ["apps/server/src/billing", "tools/oracles/billing-harness.ts"],
    "Only apps/server/src/billing talks to the payment provider. Everywhere else, use BillingPlan.",
  ),
  vendorSdk(
    "@distilled.cloud/resend",
    ["apps/server/src/email"],
    "Only apps/server/src/email sends mail. Everywhere else, use the Mailer service.",
  ),
  vendorSdk(
    "@distilled.cloud/cloudflare",
    ["apps/server/src/tunnel", "apps/server/src/service/client/cloudflare"],
    "Only apps/server/src/tunnel and apps/server/src/service/client/cloudflare talk to Cloudflare. Everywhere else, use the Tunnel service or a ServiceClient.",
  ),
  vendorSdk(
    "@distilled.cloud/core",
    [
      "apps/server/src/connection/provider",
      "apps/server/src/service/client",
      "apps/server/src/external",
      "tools/oracles",
    ],
    "Only apps/server/src/connection/provider, apps/server/src/service/client and apps/server/src/external use distilled's core. Everywhere else, use a ProviderClient or a ServiceClient.",
  ),
  {
    group: ["better-auth", "better-auth/*", "@better-auth/*"],
    message:
      "Only apps/server/src/auth/Auth.ts calls Better Auth on the server; everywhere else, use the Auth service's Effects. In the web app only src/account/ uses its client.",
    homes: ["apps/server/src/auth/Auth.ts", "apps/web/src/account"],
  },
  {
    group: ["@base-ui/react", "@base-ui/react/*"],
    message:
      "Only packages/ui imports Base UI. Use a component from @sbx/ui/components/*, or add one with `bunx shadcn add <name>` in apps/web.",
    homes: ["packages/ui"],
  },
];

const isInside = (file: string, home: string) => file === home || file.startsWith(`${home}/`);

/**
 * `eslint/no-restricted-imports` for these files: every boundary but those whose homes hold all of
 * them, then the folder's own rules.
 */
const restrictedImports = (
  files: ReadonlyArray<string>,
  own: ReadonlyArray<ImportPattern> = [],
): ["error", { patterns: Array<ImportPattern> }] => [
  "error",
  {
    patterns: [
      ...IMPORT_BOUNDARIES.filter(
        ({ homes }) => !files.every((file) => homes.some((home) => isInside(file, home))),
      ).map(({ group, message }) => ({ group, message })),
      ...own,
    ],
  },
];

const restrictedImportsIn = (files: Array<string>, own?: ReadonlyArray<ImportPattern>) => ({
  files,
  rules: { "eslint/no-restricted-imports": restrictedImports(files, own) },
});

/** @sbx/ui's popups and the select's trigger, which own their size and their offset. */
const POPUP_COMPONENTS = [
  "DialogContent",
  "AlertDialogContent",
  "SheetContent",
  "DropdownMenuContent",
  "DropdownMenuSubContent",
  "SelectTrigger",
  "SelectContent",
  "PopoverContent",
  "TooltipContent",
  "AutocompleteContent",
];

/**
 * The layout groups whose arbitrary values have no scale step: grid templates. Sizes, margins and
 * offsets stay on Tailwind's scale.
 */
const ARBITRARY_LAYOUT = ["grid-cols", "grid-rows"];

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
  plugins: [
    {
      // As the Worker's build imports them (`deploy/cloudflare/build.ts`), for e2e's server code.
      name: "shell-scripts-as-text",
      transform: {
        filter: { id: /\.sh$/u },
        handler: (script) => `export default ${JSON.stringify(script)};`,
      },
    },
  ],
  test: {
    environment: "node",
    include: ["tools/**/*.test.ts", "e2e/**/*.test.ts"],
    // A lint rule's test starts oxlint for each case; with every rule's tests running at once,
    // one case can take longer than vitest's 5 seconds on a busy machine.
    testTimeout: 30_000,
  },
  fmt: {
    ignorePatterns: [
      "node_modules",
      "dist",
      ".vite-plus",
      ".alchemy",
      "bun.lock",
      ".claude/skills/**",
      // Copied as is from the UI skills' runtimes.
      "packages/ui/src/runtime/*.js",
      "packages/ui/src/runtime/*.css",
      "docs/spikes/**",
      ".repos/**",
      "apps/*/drizzle/**",
      "apps/web/src/routeTree.gen.ts",
      "apps/docs/src/routeTree.gen.ts",
      "apps/docs/.output/**",
      "apps/docs/.tanstack/**",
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
      // Copied as is from the UI skills' runtimes.
      "packages/ui/src/runtime/*.js",
      "packages/ui/src/runtime/*.css",
      "docs/spikes/**",
      ".repos/**",
      "apps/web/src/routeTree.gen.ts",
      "apps/docs/src/routeTree.gen.ts",
      "apps/docs/.output/**",
      "apps/docs/.tanstack/**",
    ],
    plugins: ["eslint", "oxc", "typescript", "unicorn", "import", "effecttsgo"],
    jsPlugins: [
      "./tools/oxlint-plugin-sbx/index.ts",
      "@shadcn/lint",
      { name: "react-compiler", specifier: "eslint-plugin-react-hooks" },
      { name: "oracle", specifier: "@tanstack/eslint-plugin-oracles" },
    ],
    settings: {
      shadcn: { ui: "@sbx/ui/components" },
      // Effect registers no tests; the oracle rules read only the test runners they know.
      oracles: { nonTestPackages: ["effect", "effect/*"] },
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
      // Inside Effect code, time comes from Clock or DateTime and JSON goes through Schema.
      "effecttsgo/global-date-in-effect": "error",
      "effecttsgo/global-json-in-effect": "error",
      // tsc checks that every path returns; this rule reads an exhaustive switch as missing one.
      "typescript/consistent-return": "off",
      // A switch over a union names every case, so a new state or step fails lint where it is read.
      // A `default` is a deliberate catch-all; the rule still reports a union switch missing a case without one.
      "typescript/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true },
      ],
      "sbx/no-tests-outside-tooling": "error",
      "eslint/no-ternary": "error",
      // A library's conventions win over our style: Effect tells union cases apart by `_tag`.
      // `_splat` is TanStack Router's name for a splat route's parameter.
      "eslint/no-underscore-dangle": ["error", { allow: ["_tag", "_splat"] }],
      "import/no-cycle": "error",
      "sbx/no-satisfies": "error",
      "sbx/early-return": "error",
      "eslint/no-else-return": ["error", { allowElseIf: false }],
      "eslint/no-lonely-if": "error",
      "sbx/parameter-named-after-type": "error",
      "sbx/file-named-after-export": "error",
      "sbx/effect-fn-over-gen": "error",
      "sbx/error-built-where-failed": "error",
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
      "sbx/no-orphaned-doc-comment": "error",
      // A shape is a `type`, or a Schema when it crosses a boundary; `interface` only where a
      // library asks for declaration merging, with a suppression.
      "typescript/consistent-type-definitions": ["error", "type"],
      "sbx/no-hand-written-tags": "error",
      "sbx/repository-full-name": "error",
      "eslint/no-restricted-imports": restrictedImports(["**"]),
      "typescript/no-explicit-any": "error",
      "typescript/no-non-null-assertion": "error",
      "typescript/no-deprecated": "error",
    },
    overrides: [
      {
        // @tanstack/eslint-plugin-oracles' `recommended` preset, by hand: oxlint can't spread an
        // ESLint flat config. Without `oracle/no-oracle-disable`, which calls
        // `sourceCode.getInlineConfigNodes`, an API oxlint lacks, and so fails on every file.
        files: ["tools/oracles/*.oracle.test.ts"],
        rules: {
          "oracle/law-block": "error",
          "oracle/no-disabled": "error",
          "oracle/no-unit-test": "error",
          "oracle/oracle-property-only": "error",
          "oracle/owns": "error",
          "oracle/pure-model": "error",
          "oracle/replayable-seed": "error",
        },
      },
      {
        // Its `production` preset, on our production sources.
        files: ["apps/*/src/**", "packages/*/src/**"],
        rules: { "oracle/probe-form": "error" },
      },
      {
        // The app's code, where Effect is: a fixed list of names is a Schema. Tooling keeps plain Sets.
        files: ["apps/**", "packages/**"],
        rules: {
          "sbx/no-name-sets": "error",
          "sbx/no-unknown": "error",
          "sbx/literal-status-fields": "error",
        },
      },
      {
        files: ["apps/web/**", "apps/site/**", "apps/docs/**", "packages/ui/**"],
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
        // Accessibility: jsx-a11y's recommended rules (its correctness rules but these four).
        files: ["apps/web/**", "apps/site/**", "packages/ui/**"],
        plugins: ["jsx-a11y"],
        rules: {
          "jsx-a11y/control-has-associated-label": "off",
          "jsx-a11y/lang": "off",
          "jsx-a11y/no-aria-hidden-on-focusable": "off",
          "jsx-a11y/prefer-tag-over-role": "off",
          // autoFocus goes only on the field a page or dialog exists for (signing in, a dialog's
          // first field, a key being replaced), where moving focus there is the point.
          "jsx-a11y/no-autofocus": "off",
        },
      },
      {
        files: ["apps/web/**"],
        plugins: ["react"],
        rules: {
          "shadcn/no-restyle": [
            "error",
            {
              allow: ["layout"],
              contracts: [
                {
                  // Text owns its size, weight, family and color; where it sits, how it wraps and
                  // aligns, and its line height in a dense block are the page's.
                  pattern: "^Text$",
                  allow: [
                    "layout",
                    "spacing",
                    "text-alignment",
                    "text-overflow",
                    "text-wrap",
                    "whitespace",
                    "fvn-spacing",
                    "leading",
                  ],
                },
                { pattern: "^StepTab$", allow: ["layout", "gap"] },
                {
                  // A popup sizes itself; a page picks one of its sizes.
                  pattern: `^(${POPUP_COMPONENTS.join("|")})$`,
                  allow: ["layout"],
                  deny: ["w-*", "min-w-*", "max-w-*", "h-*", "min-h-*", "max-h-*", "size-*"],
                  message:
                    "A popup owns its size. Pick one of its `size`s, or add one in packages/ui/src/components/ if the design needs a new width.",
                },
              ],
            },
          ],
          "react/forbid-component-props": [
            "error",
            {
              forbid: ["sideOffset", "alignOffset"].map((propName) => ({
                propName,
                disallowedFor: POPUP_COMPONENTS,
                message:
                  "A popup owns its distance from its trigger. Change the default in packages/ui/src/components/ for every popup of its kind.",
              })),
            },
          ],
          "shadcn/require-static-classes": "error",
          "shadcn/no-arbitrary-values": ["error", { allow: ARBITRARY_LAYOUT }],
        },
      },
      {
        // The site and the docs follow the web app's look rules.
        files: ["apps/site/**", "apps/docs/**"],
        rules: {
          "shadcn/no-restyle": ["error", { allow: ["layout"] }],
          "shadcn/require-static-classes": "error",
          "shadcn/no-arbitrary-values": ["error", { allow: ARBITRARY_LAYOUT }],
        },
      },
      {
        files: ["apps/web/src/**"],
        rules: {
          "sbx/thin-route-files": "error",
          "sbx/one-exported-component": "error",
          "sbx/no-dark-variant": "error",
          "sbx/no-look-on-elements": "error",
          "sbx/mutation-names": "error",
          "sbx/query-key-from-options": "error",
          "sbx/no-jsx-props": "error",
          "sbx/no-raw-error-line": "error",
          "eslint/no-restricted-globals": [
            "error",
            {
              name: "fetch",
              message:
                "Call the server through the typed client: runApi((client) => client.<endpoint>(), signal) from src/shared/run-api.ts.",
            },
          ],
        },
      },
      {
        files: ["apps/web/src/**", "apps/site/src/**", "apps/cli/src/**"],
        rules: { "sbx/copy-from-contract": "error" },
      },
      {
        files: ["apps/web/src/**", "apps/cli/src/**"],
        rules: { "sbx/plain-copy": "error" },
      },
      {
        files: ["apps/server/src/**"],
        rules: { "sbx/plain-copy": ["error", { messagesOnly: true }] },
      },
      {
        // The app's own building blocks: the shell, the page header, the diagrams.
        files: ["apps/web/src/shared/**"],
        rules: { "sbx/no-look-on-elements": "off" },
      },
      restrictedImportsIn(["packages/ui/**"]),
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
          "sbx/file-named-after-export": "off",
          "typescript/no-unsafe-type-assertion": "off",
        },
      },
      {
        files: ["apps/server/src/**"],
        rules: {
          "sbx/feature-queries-own-tables": "error",
          "sbx/no-shared-lookups": "error",
          "sbx/no-raw-vendor-http": [
            "error",
            {
              allow: [
                {
                  path: "apps/server/src/service/client/tinybird/",
                  reason:
                    "distilled's Tinybird package lacks the branch (environments) endpoints, which the published reference leaves out (#92)",
                },
                {
                  path: "apps/server/src/service/client/upstash/",
                  reason: "distilled publishes no Upstash package",
                },
                {
                  path: "apps/server/src/service/client/openrouter/",
                  reason: "distilled publishes no OpenRouter package",
                },
                {
                  path: "apps/server/src/connection/provider/instabox/",
                  reason: "distilled publishes no InstaBox package",
                },
                {
                  path: "apps/server/src/connection/provider/superserve/",
                  reason: "distilled publishes no Superserve package",
                },
                {
                  path: "apps/server/src/connection/provider/sailboxes/",
                  reason: "distilled publishes no Sailboxes package",
                },
                {
                  path: "apps/server/src/connection/provider/beam/",
                  reason: "distilled publishes no Beam package",
                },
                {
                  path: "apps/server/src/billing/Polar.ts",
                  reason:
                    "the sandbox server's base URL for distilled's Polar SDK, which names only production's",
                },
              ],
            },
          ],
          "sbx/no-promise-code": "error",
        },
      },
      {
        // An `unauthorized` failure marks the key rejected, so only a refused key may give one.
        files: ["apps/server/src/connection/provider/**", "apps/server/src/service/client/**"],
        rules: { "sbx/no-forbidden-as-unauthorized": "error" },
      },
      {
        // Better Auth calls Auth's hooks and the Cloudflare glue calls the Worker's entry points
        // (fetch, runOperation, scheduled, …), both with Promises.
        files: ["apps/server/src/auth/Auth.ts", "apps/server/src/worker.ts"],
        rules: { "sbx/no-promise-code": "off" },
      },
      {
        files: ["apps/server/src/cache/settledCache.ts"],
        rules: { "sbx/no-shared-lookups": "off" },
      },
      {
        files: ["apps/server/src/**"],
        rules: { "sbx/better-auth-calls-in-auth": "error" },
      },
      {
        // Better Auth's home on the server, where its promises become Effects.
        files: ["apps/server/src/auth/**"],
        rules: { "sbx/better-auth-calls-in-auth": "off" },
      },
      {
        files: ["apps/server/src/**"],
        rules: { "sbx/worker-safe-imports": "error" },
      },
      {
        // Bun runs the migrations before the Worker starts (`bun run db:migrate`, a deployment).
        files: ["apps/server/src/database/initialize.ts"],
        rules: { "sbx/worker-safe-imports": "off" },
      },
      {
        files: ["apps/server/src/**"],
        rules: { "sbx/no-raw-sql": "error" },
      },
      {
        files: ["apps/server/src/connection/provider/**"],
        rules: { "sbx/no-provider-state-polling": "error" },
      },
      restrictedImportsIn(["apps/server/src/*/*.ts"], FEATURE_ROOT_IMPORTS),
      restrictedImportsIn(["apps/server/src/tunnel/*.ts"], FEATURE_ROOT_IMPORTS),
      restrictedImportsIn(["apps/server/src/email/*.ts"], FEATURE_ROOT_IMPORTS),
      restrictedImportsIn(["apps/server/src/github/*.ts"], FEATURE_ROOT_IMPORTS),
      restrictedImportsIn(["apps/server/src/*/api/**"], FEATURE_API_IMPORTS),
      restrictedImportsIn(["apps/server/src/*/operation/**"], FEATURE_OPERATION_IMPORTS),
      restrictedImportsIn(["apps/server/src/*/worker/**"], FEATURE_WORKER_IMPORTS),
      restrictedImportsIn(["apps/server/src/**/*Handlers.ts"], HANDLER_IMPORTS),
      restrictedImportsIn(["tools/oracles/**"]),
      restrictedImportsIn(["tools/oracles/billing-harness.ts"]),
      restrictedImportsIn(
        ["apps/server/src/*/api/*Handlers.ts"],
        [...HANDLER_IMPORTS, ...FEATURE_API_IMPORTS],
      ),
      restrictedImportsIn([
        "apps/server/src/connection/provider/*.ts",
        "apps/server/src/service/client/*.ts",
        "apps/server/src/external/**",
      ]),
      restrictedImportsIn(["apps/server/src/connection/provider/e2b/**"]),
      restrictedImportsIn(["apps/server/src/connection/provider/boat/**"]),
      restrictedImportsIn(["apps/server/src/connection/provider/daytona/**"]),
      restrictedImportsIn(["apps/server/src/connection/provider/modal/**"]),
      restrictedImportsIn(["apps/server/src/connection/provider/sprites/**"]),
      restrictedImportsIn(["apps/server/src/connection/provider/vercel/**"]),
      restrictedImportsIn(["apps/server/src/connection/provider/boxd/**"]),
      restrictedImportsIn(["apps/server/src/connection/provider/sailboxes/**"]),
      restrictedImportsIn(["apps/server/src/connection/provider/beam/**"]),
      restrictedImportsIn(["apps/server/src/service/client/neon/**"]),
      restrictedImportsIn(["apps/server/src/service/client/planetscale/**"]),
      restrictedImportsIn(["apps/server/src/service/client/supabase/**"]),
      restrictedImportsIn(["apps/server/src/service/client/turso/**"]),
      restrictedImportsIn(["apps/server/src/service/client/doppler/**"]),
      restrictedImportsIn(["apps/server/src/service/client/meilisearch/**"]),
      restrictedImportsIn(["apps/server/src/service/client/turbopuffer/**"]),
      restrictedImportsIn(["apps/server/src/service/client/cloudflare/**"]),
      restrictedImportsIn(["apps/server/src/service/client/infisical/**"]),
      // Services without an SDK: each calls its HTTP API through HttpClient alone.
      restrictedImportsIn([
        "apps/server/src/service/client/tinybird/**",
        "apps/server/src/service/client/upstash/**",
        "apps/server/src/service/client/openrouter/**",
      ]),
      restrictedImportsIn(["apps/server/src/service/client/opensearch/**"]),
      restrictedImportsIn(["apps/server/src/billing/*.ts"], FEATURE_ROOT_IMPORTS),
      restrictedImportsIn(["apps/server/src/secret/**"], FEATURE_ROOT_IMPORTS),
      // Better Auth's homes: the server's Auth service and the web app's sign-in client.
      restrictedImportsIn(["apps/server/src/auth/Auth.ts"], FEATURE_ROOT_IMPORTS),
      restrictedImportsIn(["apps/web/src/account/**"]),
    ],
    options: {
      typeAware: true,
      reportUnusedDisableDirectives: "error",
    },
  },
});
