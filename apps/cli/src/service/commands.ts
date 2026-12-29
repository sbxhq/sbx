import { KeyStatuses, ServiceId, servicesGuideOf } from "@sbx/contract";
import { Argument, Command } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";

import { RequestRefused } from "../errors.ts";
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

const checkCommand = Command.make(
  "check",
  {
    service: Argument.Literals("service", ServiceId.literals).pipe(
      Argument.withDescription("The service, as a recipe names it"),
    ),
  },
  Effect.fn("service check")(function* ({ service }) {
    const sbx = yield* SbxClient;
    const serviceAccounts = yield* sbx.call(sbx.client.service.accounts());
    const serviceAccount = serviceAccounts.find(({ serviceId }) => serviceId === service);
    if (serviceAccount === undefined) {
      return yield* new RequestRefused({ reason: `${service} isn't connected.` });
    }
    const { keyStatus, serviceName } = yield* sbx.call(
      sbx.client.service.checkAccount({ params: { serviceAccountId: serviceAccount.id } }),
    );
    if (keyStatus !== KeyStatuses.Accepted) {
      return yield* new RequestRefused({ reason: `${serviceName} refused the key.` });
    }
    yield* Console.log(`${serviceName} accepts the key.`);
  }),
).pipe(
  Command.withDescription("Check a connected service's saved key again"),
  Command.provide(SbxClient.layer),
);

export const serviceCommand = Command.make("service").pipe(
  Command.withDescription(
    "The services sbx makes a resource in for each sandbox, such as a database branch",
  ),
  Command.withSubcommands([listCommand, checkCommand]),
);
