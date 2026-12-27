import * as Schema from "effect/Schema";

import type { SandboxId } from "../ids.ts";

/**
 * sshd in every VM listens here, on 127.0.0.1 only: websocat is the one way to it. sbx's ports in
 * the VM stay below Linux's ephemeral range (32768–60999): an outgoing connection holding one at
 * boot made the bind fail.
 */
export const SSHD_PORT = 29_022;

/** websocat in every VM: the port sbx's relay reaches through the provider. */
export const WEBSOCAT_PORT = 29_023;

/** Every SSH host sbx names ends with this, so `ssh` and the host pickers tell them apart. */
export const SSH_HOST_SUFFIX = ".sbx";

/**
 * What `sshHostOf` makes. The CLI writes it into `~/.ssh/config` as it is, so an answer with
 * anything else in it, such as a line break, is refused.
 */
export const SshHost = Schema.String.pipe(Schema.check(Schema.isPattern(/^[a-z0-9-]+\.sbx$/u)));

/** The characters of a sandbox's id at the end of its SSH host: enough to tell two apart. */
const ID_CHARACTERS = 6;

/** A DNS label's limit, which host pickers and `ssh` itself expect a host to keep. */
const MAX_HOST_LENGTH = 63;

/**
 * A sandbox's name in `~/.ssh/config` and the host pickers: `<repository>-<branch>-<id end>.sbx`,
 * lowercase, every other character a dash. It stays the same for as long as the sandbox lives.
 */
export const sshHostOf = (repositoryName: string, branch: string, sandboxId: SandboxId) => {
  const idEnd = sandboxId.slice(-ID_CHARACTERS);
  const room = MAX_HOST_LENGTH - SSH_HOST_SUFFIX.length - idEnd.length - 1;
  const readable = `${repositoryName}-${branch}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, room)
    .replace(/-+$/u, "");
  return `${readable}-${idEnd}${SSH_HOST_SUFFIX}`;
};

/** Where `sbx open` opens a sandbox's checkout: a shell, or an app that works over SSH. */
export const SshApp = Schema.Literals(["code", "cursor", "zed", "claude", "ssh"]);
export type SshApp = typeof SshApp.Type;

export const SSH_APP_NAMES: { readonly [App in SshApp]: string } = {
  code: "VS Code",
  cursor: "Cursor",
  zed: "Zed",
  claude: "Claude",
  ssh: "A shell",
};
