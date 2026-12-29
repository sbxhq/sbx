import type * as Redacted from "effect/Redacted";

/** What a session's machine runs: started by sbx through the provider, detached, once its sandbox runs. */
type RunnerLaunch = {
  /** Run before the runner starts, in the foreground; it fails the start when it fails. */
  readonly prepare: string;
  readonly command: string;
  /**
   * The session's token is here, as a secret value, never in `command`: env reaches the VM only in
   * the command's script, and the token is redacted from what the start prints.
   */
  readonly env: Readonly<Record<string, string | Redacted.Redacted>>;
};

export type AgentRunner = {
  readonly name: string;
  readonly keyLabel: string;
  readonly keyUrl: string;
  /**
   * Why a pasted key can't be the vendor's, as a sentence; undefined when it may be. The vendor
   * checks the key itself only once its controller connects with it.
   */
  readonly keyRefusal: (key: Redacted.Redacted) => string | undefined;
  readonly sessionTypeLabel: string;
  readonly sessionTypeHelp: string;
  /**
   * The steps the web app shows, each a few words with no period: making the key; and adding a
   * session type to it, null when the vendor names the repository itself and nothing is added.
   * `keyNote` says only what the key's step and the page `keyUrl` opens
   * leave out: the plan or role it takes, and where to look.
   */
  readonly keyStep: string;
  readonly keyNote: string | null;
  readonly sessionTypeStep: string | null;
  /** The session type that names a repository, which a person adds at the vendor. */
  readonly sessionTypeOf: (repository: { readonly owner: string; readonly name: string }) => string;
  /**
   * What sbx's base image runs as root, one step each, to install the vendor's CLI the machine runs
   * and what that CLI expects of the machine.
   */
  readonly installCommands: ReadonlyArray<string>;
  /**
   * A variable the vendor sets in its agent's shell commands and not in the runner's own: only the
   * shells that have it tell the agent sbx's notice about the app, since the runner's own shells
   * (a bootstrap's, a supervisor's) would mark it seen where no agent reads it.
   */
  readonly agentCommandMarker: string;
  readonly launchOf: (session: {
    readonly sessionId: string;
    readonly token: Redacted.Redacted;
    readonly vendorUrl: string | null;
    readonly runnerId: string | null;
    readonly runnerVersion: string | null;
    /** sbx's checkout of the session's repository; none in a plain sandbox, where the vendor clones. */
    readonly checkout: { readonly path: string; readonly defaultBranch: string } | null;
  }) => RunnerLaunch;
};
