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
 * websocat's bridge to process-compose's API on its socket, which sbx reads the processes and their
 * logs through, as it reaches the SSH relay's websocat: through the provider's endpoint for the port.
 */
export const PROCESS_API_PORT = 29_024;

/** Ports a recipe's processes can't listen on, since sbx's own services in the VM do. */
export const SBX_PORTS: ReadonlyArray<number> = [SSHD_PORT, WEBSOCAT_PORT, PROCESS_API_PORT];

/** `SBX_PORTS` as a sentence names them. */
export const SBX_PORTS_IN_WORDS = `${SBX_PORTS.slice(0, -1).join(", ")} and ${SBX_PORTS.at(-1)}`;

/** The app's env in the VM as `export` lines, rewritten on every start of the app. */
export const APPLICATION_ENV_FILE = `${SANDBOX_HOME}/.sbx/env`;

/** Sources `APPLICATION_ENV_FILE` when it exists; every shell in the VM runs it. */
export const APPLICATION_ENV_HOOK = "/etc/sbx/application-env.bash";
