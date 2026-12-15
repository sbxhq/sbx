import { SSHD_PORT, WEBSOCAT_PORT } from "./ssh.ts";

/** The user in every VM that runs the app and that SSH logs in as; `sudo` needs no password. */
export const SANDBOX_USER = "user";

/** The sandbox user's home, where repositories are checked out and files may be written. */
export const SANDBOX_HOME = `/home/${SANDBOX_USER}`;

/** Where a repository is checked out, in its template and its sandboxes. */
export const checkoutPathOf = (repositoryName: string) => `${SANDBOX_HOME}/${repositoryName}`;

/**
 * sbx's own process under process-compose, whose readiness probe stands for the app's ports. Recipe
 * process names are lowercase letters, digits and dashes, so none can take this one.
 */
export const PROBE_PROCESS = "sbx_health";

/**
 * sbx's preview relay in every VM listens here, on every address, and forwards a request to
 * `localhost` at the port its `PREVIEW_RELAY_PORT_HEADER` names.
 */
export const PREVIEW_RELAY_PORT = 39_024;

/** The header that names the port a request through the preview relay is for. */
export const PREVIEW_RELAY_PORT_HEADER = "x-sbx-preview-port";

/** The start of each of the preview relay's own answers, all 502s: the app's port didn't answer. */
export const PREVIEW_RELAY_ANSWER = "sbx preview relay:";

/** Ports a recipe's processes can't listen on, since sbx's own services in the VM do. */
export const SBX_PORTS: ReadonlyArray<number> = [SSHD_PORT, WEBSOCAT_PORT, PREVIEW_RELAY_PORT];

/** `SBX_PORTS` as a sentence names them. */
export const SBX_PORTS_IN_WORDS = `${SBX_PORTS.slice(0, -1).join(", ")} and ${SBX_PORTS.at(-1)}`;
