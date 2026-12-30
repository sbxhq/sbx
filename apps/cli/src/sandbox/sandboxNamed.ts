import { type SandboxDetails, slugBaseOf, SSH_HOST_SUFFIX } from "@sbx/contract";
import * as Effect from "effect/Effect";

import { NoSuchSandbox, SandboxNameAmbiguous } from "../errors.ts";

/**
 * A sandbox on the command line: its id, its SSH host (with or without `.sbx`), its name, or the
 * start of one of them.
 */
export const sandboxNamed = (name: string, sandboxes: ReadonlyArray<SandboxDetails>) => {
  const host = name.toLowerCase();
  const named = sandboxes.find(
    (sandboxDetails) =>
      sandboxDetails.id === name ||
      sandboxDetails.sshHost === host ||
      sandboxDetails.sshHost === `${host}${SSH_HOST_SUFFIX}`,
  );
  if (named !== undefined) return Effect.succeed(named);
  const nameWords = slugBaseOf(name);
  let matching = sandboxes.filter(
    (sandboxDetails) => nameWords !== "" && slugBaseOf(sandboxDetails.name) === nameWords,
  );
  if (matching.length === 0) {
    matching = sandboxes.filter(
      (sandboxDetails) =>
        sandboxDetails.id.startsWith(name) ||
        sandboxDetails.sshHost.startsWith(host) ||
        slugBaseOf(sandboxDetails.name).startsWith(host),
    );
  }
  const [onlyMatch] = matching;
  if (onlyMatch !== undefined && matching.length === 1) return Effect.succeed(onlyMatch);
  if (onlyMatch === undefined) return Effect.fail(new NoSuchSandbox({ sandboxName: name }));
  return Effect.fail(
    new SandboxNameAmbiguous({
      sandboxName: name,
      sshHosts: matching.map((sandboxDetails) => sandboxDetails.sshHost),
    }),
  );
};
