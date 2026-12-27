import { type RepositoryDetails, fullNameOf } from "@sbx/contract";
import { Argument } from "effect/cli";
import * as Effect from "effect/Effect";

import { NoSuchRepository, RepositoryNameAmbiguous } from "../errors.ts";

export const repositoryArgument = Argument.String("repository").pipe(
  Argument.withDescription("owner/name as on GitHub, its id, or a name only one repository has"),
);

/** A repository on the command line: its id, `owner/name` as on GitHub, or a name only one has. */
export const repositoryNamed = (name: string, repositories: ReadonlyArray<RepositoryDetails>) => {
  const lowered = name.toLowerCase();
  const named = repositories.find(
    (repositoryDetails) =>
      repositoryDetails.id === name || fullNameOf(repositoryDetails).toLowerCase() === lowered,
  );
  if (named !== undefined) return Effect.succeed(named);
  const matching = repositories.filter(
    (repositoryDetails) => repositoryDetails.name.toLowerCase() === lowered,
  );
  const [onlyMatch] = matching;
  if (onlyMatch !== undefined && matching.length === 1) return Effect.succeed(onlyMatch);
  if (onlyMatch === undefined) return Effect.fail(new NoSuchRepository({ repositoryName: name }));
  return Effect.fail(
    new RepositoryNameAmbiguous({ repositoryName: name, fullNames: matching.map(fullNameOf) }),
  );
};
