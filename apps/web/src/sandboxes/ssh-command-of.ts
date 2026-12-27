import type { SandboxDetails } from "@sbx/contract";

/** The command that gets into a sandbox from a terminal with the sbx CLI. */
export const sshCommandOf = (sandboxDetails: SandboxDetails) => `sbx ssh ${sandboxDetails.sshHost}`;
