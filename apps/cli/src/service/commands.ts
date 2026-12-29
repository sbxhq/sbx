import { KeyStatuses, ServiceId, servicesGuideOf } from "@sbx/contract";
import { Argument, Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { RequestRefused, ServiceAccountMissing } from "../errors.ts";
import { SbxClient } from "../SbxClient.ts";
import { textTable } from "../textTable.ts";
import { guideAccounts } from "./guideAccounts.ts";

const listCommand = Command.make(
  "list",
  {},
  Effect.fn("service list")(function* () {
    const sbx = yield* SbxClient;
    const [offeredServices, accounts] = yield* Effect.all(
      [sbx.call(sbx.client.service.services()), guideAccounts],
      { concurrency: "unbounded" },
    );
    yield* Console.log(
      servicesGuideOf(
        offeredServices.map(({ id }) => id),
        accounts,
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

/** The organization's account at the service. */
const serviceAccountAt = Effect.fnUntraced(function* (serviceId: ServiceId) {
  const sbx = yield* SbxClient;
  const serviceAccounts = yield* sbx.call(sbx.client.service.accounts());
  const serviceAccount = serviceAccounts.find((account) => account.serviceId === serviceId);
  if (serviceAccount !== undefined) return serviceAccount;
  return yield* new ServiceAccountMissing({
    serviceId,
    settingsUrl: `${yield* sbx.organizationUrl}/settings/services`,
  });
});

const choicesCommand = Command.make(
  "choices",
  {
    service: Argument.Literals("service", ServiceId.literals).pipe(
      Argument.withDescription("The service, as a recipe names it"),
    ),
    setting: Argument.String("setting").pipe(
      Argument.withDescription("What the account leaves to each recipe, such as project"),
    ),
    within: Flag.KeyValuePair("within").pipe(
      Flag.withDescription("What the setting depends on, such as project=web for an environment"),
      Flag.optional,
    ),
  },
  Effect.fn("service choices")(function* ({ service, setting, within }) {
    const sbx = yield* SbxClient;
    const serviceAccount = yield* serviceAccountAt(service);
    const settingChoices = yield* sbx.call(
      sbx.client.service.openSettingChoices({
        params: { serviceAccountId: serviceAccount.id },
        payload: { setting, settings: Option.getOrElse(within, () => ({})) },
      }),
    );
    if (settingChoices.length === 0) {
      yield* Console.log(`The ${serviceAccount.serviceName} key reaches no ${setting}.`);
      return;
    }
    yield* Console.log(
      textTable([["VALUE", "NAME"], ...settingChoices.map(({ value, label }) => [value, label])]),
    );
  }),
).pipe(
  Command.withDescription(
    "What a recipe can name for a setting the organization's account leaves open, such as a database service's projects",
  ),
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
    const serviceAccount = yield* serviceAccountAt(service);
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
  Command.withSubcommands([listCommand, checkCommand, choicesCommand]),
);
