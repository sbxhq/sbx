import * as Schema from "effect/Schema";

/** The client the sbx CLI signs in as; the only one sbx's device authorization accepts. */
export const CLI_CLIENT_ID = "sbx-cli";

/**
 * Where the CLI's binaries are released, one per platform (`.github/workflows/release-cli.yml`):
 * the organization's public repository, which this tree becomes at cutover.
 */
export const CLI_RELEASES_REPOSITORY = "sbxhq/sbx";

/** The code `sbx login` prints and `/device` asks for: eight letters and digits, a dash optional. */
export const DeviceUserCode = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/u, {
    message: "Enter the eight characters your terminal shows",
  }),
);

/** A device's code as people read it: `ABCD-EFGH`. */
export const formatUserCode = (userCode: string) =>
  userCode
    .replace(/-/gu, "")
    .toUpperCase()
    .replace(/^(.{4})(.+)$/u, "$1-$2");
