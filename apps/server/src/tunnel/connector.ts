/**
 * The cloudflared release that connects a sandbox's tunnel, which start-tunnel.sh installs in the
 * VM when it isn't there: no base image carries it, so a new release changes no template.
 */
export const CLOUDFLARED_VERSION = "2026.12.2";

/** Its binaries' SHA-256, from the release's notes. */
export const CLOUDFLARED_SHA256 = {
  amd64: "758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2",
  arm64: "4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947",
};
