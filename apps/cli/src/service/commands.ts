import { servicesGuideOf } from "@sbx/contract";
import { Command } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";

import { SbxClient } from "../SbxClient.ts";

const listCommand = Command.make(
  "list",
  {},
  Effect.fn("service list")(function* () {
    const sbx = yield* SbxClient;
    const [offeredServices, serviceAccounts] = yield* Effect.all(
      [sbx.call(sbx.client.service.services()), sbx.call(sbx.client.service.accounts())],
      { concurrency: "unbounded" },
    );
    yield* Console.log(
      servicesGuideOf(
        offeredServices.map(({ id }) => id),
        serviceAccounts.map(({ serviceId }) => serviceId),
        yield* sbx.organizationUrl,
      ),
    );
  }),
).pipe(
  Command.withDescription(
    "The services a recipe can name, each with its options and outputs, and whether the organization has an account",
  ),
  Command.withAlias("ls"),
  Command.provide(SbxClient.layer),
);

export const serviceCommand = Command.make("service").pipe(
  Command.withDescription(
    "The services sbx makes a resource in for each sandbox, such as a database branch",
  ),
  Command.withSubcommands([listCommand]),
);
