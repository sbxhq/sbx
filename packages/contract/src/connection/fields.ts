import * as Schema from "effect/Schema";

import { SANDBOX_USER } from "../sandbox/vm.ts";

/** Where a sandbox's VM runs: E2B, Boat, Daytona, Modal, Instabox, Superserve, Sprites, Vercel, boxd,
 * Sailboxes or Beam. */
export const Providers = {
  E2b: "e2b",
  Boat: "boat",
  Daytona: "daytona",
  Modal: "modal",
  Instabox: "instabox",
  Superserve: "superserve",
  Sprites: "sprites",
  Vercel: "vercel",
  Boxd: "boxd",
  Sailboxes: "sailboxes",
  Beam: "beam",
} as const;

export const ProviderId = Schema.Literals(Object.values(Providers));
export type ProviderId = typeof ProviderId.Type;

/** Who sbx's commands run as in a VM, and whom SSH logs in as there, people's SSH included. */
export const LoginUser = Schema.Literals(["root", SANDBOX_USER]);
export type LoginUser = typeof LoginUser.Type;

/**
 * Each provider's login user: the sandbox user, who has `sudo` with no password, or root where the
 * provider blocks `sudo`, so that a recipe's steps that need root still work. Everyone and
 * everything in the VM is then the one user, and owns the checkout.
 */
export const LOGIN_USERS: { readonly [Id in ProviderId]: LoginUser } = {
  [Providers.E2b]: SANDBOX_USER,
  [Providers.Boat]: SANDBOX_USER,
  [Providers.Daytona]: SANDBOX_USER,
  [Providers.Modal]: "root",
  [Providers.Instabox]: SANDBOX_USER,
  [Providers.Superserve]: SANDBOX_USER,
  [Providers.Sprites]: SANDBOX_USER,
  [Providers.Vercel]: SANDBOX_USER,
  [Providers.Boxd]: SANDBOX_USER,
  [Providers.Sailboxes]: SANDBOX_USER,
  [Providers.Beam]: SANDBOX_USER,
};

const PRIVATE_IPV4 =
  /^(?:0|10|127)\.|^169\.254\.|^172\.(?:1[6-9]|2\d|3[01])\.|^192\.168\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./u;
const PRIVATE_IPV6 = /^\[(?:::1?|f[cd][0-9a-f]*:.*|fe[89ab][0-9a-f]*:.*|::ffff:.*)\]$/u;

/** Loopback, private and link-local hosts: sbx sends the connection's key there, so never. */
const isPrivateHost = (hostname: string) =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  PRIVATE_IPV4.test(hostname) ||
  PRIVATE_IPV6.test(hostname.toLowerCase());

/**
 * Where a self-hosted provider's API answers; the provider's own service when there is none. A
 * public https address: sbx calls it from the server, with the connection's key.
 */
export const ProviderApiUrl = Schema.String.check(
  Schema.makeFilter(
    (apiUrl: string) => {
      const parsedUrl = URL.parse(apiUrl);
      if (parsedUrl === null || parsedUrl.protocol !== "https:") {
        return "Enter an https:// address, like https://api.example.com";
      }
      if (parsedUrl.username !== "" || parsedUrl.password !== "") {
        return "Enter the address without a username or password";
      }
      // `localhost.` is `localhost` to a resolver.
      if (isPrivateHost(parsedUrl.hostname.replace(/\.$/u, ""))) {
        return "Enter a public address; sbx doesn't call private or local hosts";
      }
      return true;
    },
    { expected: "a public https URL" },
  ),
);
