import type * as Redacted from "effect/Redacted";

/** What a session's machine runs: started by sbx through the provider, detached, once its sandbox runs. */
export interface RunnerLaunch {
  /** Run before the runner starts, in the foreground; it fails the start when it fails. */
  readonly prepare: string;
  readonly command: string;
  /**
   * The session's token is here, as a secret value, never in `command`: env reaches the VM only in
   * the command's script, and the token is redacted from what the start prints.
   */
  readonly env: Readonly<Record<string, string | Redacted.Redacted>>;
}

export interface AgentRunner {
  readonly name: string;
  readonly keyLabel: string;
  readonly keyHelp: string;
  readonly keyUrl: string;
  /**
   * Why a pasted key can't be the vendor's, as a sentence; undefined when it may be. The vendor
   * checks the key itself only once its controller connects with it.
   */
  readonly keyRefusal: (key: Redacted.Redacted) => string | undefined;
  readonly sessionTypeLabel: string;
  readonly sessionTypeHelp: string;
  /** The session type that names a repository, which a person adds at the vendor. */
  readonly sessionTypeOf: (repository: { readonly owner: string; readonly name: string }) => string;
  /** What sbx's base image runs as root to install the vendor's CLI the machine runs. */
  readonly installCommand: string;
  readonly launchOf: (session: {
    readonly token: Redacted.Redacted;
    readonly vendorUrl: string | null;
    readonly checkoutPath: string;
    readonly defaultBranch: string;
  }) => RunnerLaunch;
}
