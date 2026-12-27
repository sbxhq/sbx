/**
 * Each stage's hostnames, which become `BETTER_AUTH_URL` and `SBX_PREVIEW_URL`. Universal SSL
 * covers a zone's apex and one level below it, so a preview domain under the apex needs an
 * advanced certificate (Advanced Certificate Manager, paid); each stage has a preview zone of its
 * own instead.
 */
type StageHosts = {
  readonly app: { readonly hostname: string; readonly zone: string };
  readonly previews: { readonly domain: string; readonly zone: string };
  /** The Hyperdrive configuration, by name, the Worker reaches Postgres through. */
  readonly database: { readonly hyperdrive: string };
};

export const stages: { readonly staging: StageHosts; readonly production: StageHosts } = {
  staging: {
    app: { hostname: "staging.getsbx.com", zone: "getsbx.com" },
    previews: { domain: "sbxstaging.uk", zone: "sbxstaging.uk" },
    database: { hyperdrive: "staging-sbx" },
  },
  production: {
    app: { hostname: "app.getsbx.com", zone: "getsbx.com" },
    previews: { domain: "onsbx.dev", zone: "onsbx.dev" },
    database: { hyperdrive: "sbx" },
  },
};
