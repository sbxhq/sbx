import {
  BranchName,
  IDLE_TIMEOUT_MINUTES,
  IdleTimeoutMinutes,
  SandboxDetails,
  SandboxName,
  SandboxStatuses,
  type ServiceResourceDetails,
  type RepositoryId,
  failedStepOf,
  fullNameOf,
  nextStepsOf,
  patienceMinutesOf,
  problemOf,
  recipeServiceGapsOf,
  startWordsOf,
} from "@sbx/contract";
import { Argument, Command, Flag } from "effect/cli";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  NoSuchServiceResource,
  RecipeServicesUnnamed,
  RequestRefused,
  SandboxNotReady,
} from "../errors.ts";
import { pickRepository } from "../repository/pickRepository.ts";
import { repositoryArgument, repositoryNamed } from "../repository/repositoryNamed.ts";
import { SbxClient } from "../SbxClient.ts";
import { guideAccounts } from "../service/guideAccounts.ts";
import {
  forwardCommand,
  logsCommand,
  openCommand,
  sandboxArgument,
  sshCommand,
} from "../ssh/commands.ts";
import { SshConfig } from "../ssh/SshConfig.ts";
import { textTable } from "../textTable.ts";
import { listSandboxes } from "./listSandboxes.ts";
import { sandboxNamed } from "./sandboxNamed.ts";

const encodeSandboxes = Schema.encodeSync(
  Schema.fromJsonString(Schema.toCodecJson(Schema.Array(SandboxDetails)), { space: 2 }),
);

const listCommand = Command.make(
  "list",
  {
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the API's answer as JSON"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("sandbox list")(function* ({ json }) {
    const sbx = yield* SbxClient;
    const [{ sandboxes, sandboxesToEnter }, repositories] = yield* Effect.all(
      [listSandboxes(sbx), sbx.call(sbx.client.repository.list())],
      { concurrency: "unbounded" },
    );
    yield* (yield* SshConfig).refresh(sandboxesToEnter);
    if (json) {
      yield* Console.log(encodeSandboxes(sandboxes));
      return;
    }
    if (sandboxes.length === 0) {
      yield* Console.log("No sandboxes.");
      return;
    }
    const repositoryNames = new Map(
      repositories.map((repository) => [repository.id, fullNameOf(repository)]),
    );
    // A plain sandbox has no repository or branch.
    const repositoryNameOf = (repositoryId: RepositoryId | null) => {
      if (repositoryId === null) return "-";
      return repositoryNames.get(repositoryId) ?? repositoryId;
    };
    const sandboxTable = [
      ["SANDBOX", "SSH HOST", "REPOSITORY", "BRANCH", "STATUS", "CREATED"],
      ...sandboxes.map((sandbox) => [
        sandbox.id,
        sandbox.sshHost,
        repositoryNameOf(sandbox.repositoryId),
        sandbox.branch ?? "-",
        sandbox.status,
        sandbox.createdAt.toLocaleString(),
      ]),
    ];
    yield* Console.log(textTable(sandboxTable));
  }),
).pipe(
  Command.withDescription("List the organization's sandboxes"),
  Command.withAlias("ls"),
  Command.provide(Layer.mergeAll(SbxClient.layer, SshConfig.layer)),
);

/** Where `--wait` stops: the sandbox is no longer on its way. */
const SettledStatus = Schema.Literals([
  SandboxStatuses.Ready,
  SandboxStatuses.Unverified,
  SandboxStatuses.ApplicationStopped,
  SandboxStatuses.ApplicationFailed,
  SandboxStatuses.Unprepared,
  SandboxStatuses.Paused,
  SandboxStatuses.Failed,
]);

const ReadyStatus = Schema.Literals([SandboxStatuses.Ready, SandboxStatuses.Unverified]);

const WAIT_INTERVAL = Duration.seconds(5);

const statusLineOf = (sandboxDetails: SandboxDetails) =>
  [
    `${sandboxDetails.sshHost}: ${sandboxDetails.status}`,
    ...sandboxDetails.previews.map(
      (sandboxPreview) => `  ${sandboxPreview.name} ${sandboxPreview.url}`,
    ),
  ].join("\n");

/** Its status, the step of its start and how far that is, such as how much of its files are in. */
const startLineOf = ({ sshHost, status, startProgress }: SandboxDetails) => {
  const statusLine = `${sshHost}: ${status}`;
  if (startProgress === null || failedStepOf({ status, startProgress }) !== null) return statusLine;
  return `${statusLine}, ${startWordsOf(startProgress)}`;
};

/**
 * Watches a sandbox until its app is up. Fails with why and what to do next when it ends without
 * it, or stays at one step for longer than any start takes, so a script never waits for good.
 */
const waitUntilReady = Effect.fnUntraced(function* (startedSandboxDetails: SandboxDetails) {
  const sbx = yield* SbxClient;
  let sandboxDetails = startedSandboxDetails;
  let movedAt = yield* Clock.currentTimeMillis;
  while (!Schema.is(SettledStatus)(sandboxDetails.status)) {
    const patienceMinutes = patienceMinutesOf(sandboxDetails.status);
    const waited = (yield* Clock.currentTimeMillis) - movedAt;
    if (patienceMinutes !== null && waited > Duration.toMillis(Duration.minutes(patienceMinutes))) {
      return yield* new SandboxNotReady({
        outcome: `${sandboxDetails.sshHost} is still ${sandboxDetails.status}, with no progress for ${patienceMinutes} minutes.`,
        problem: problemOf(sandboxDetails),
        nextSteps: nextStepsOf(sandboxDetails),
      });
    }
    yield* Effect.sleep(WAIT_INTERVAL);
    const { status: lastStatus, startProgress: lastProgress } = sandboxDetails;
    const lastStartLine = startLineOf(sandboxDetails);
    sandboxDetails = yield* sbx.call(
      sbx.client.sandbox.get({ params: { sandboxId: sandboxDetails.id } }),
    );
    if (
      sandboxDetails.status !== lastStatus ||
      sandboxDetails.startProgress?.step !== lastProgress?.step
    ) {
      movedAt = yield* Clock.currentTimeMillis;
    }
    const startLine = startLineOf(sandboxDetails);
    // Where it settled is said once, below: with its previews, or as the error.
    if (startLine !== lastStartLine && !Schema.is(SettledStatus)(sandboxDetails.status)) {
      yield* Console.log(startLine);
    }
  }
  if (!Schema.is(ReadyStatus)(sandboxDetails.status)) {
    const failedStep = failedStepOf(sandboxDetails);
    let endedStatus = `${sandboxDetails.sshHost} ended ${sandboxDetails.status}.`;
    if (failedStep !== null) endedStatus = `${endedStatus} ${failedStep}:`;
    return yield* new SandboxNotReady({
      outcome: endedStatus,
      problem: problemOf(sandboxDetails),
      nextSteps: nextStepsOf(sandboxDetails),
    });
  }
  yield* Console.log(statusLineOf(sandboxDetails));
});

const waitFlag = Flag.Boolean("wait").pipe(
  Flag.withDescription("Wait until its app is up, and fail with why if it doesn't come up"),
  Flag.withDefault(false),
);

const createCommand = Command.make(
  "create",
  {
    repository: repositoryArgument.pipe(Argument.optional),
    branch: Flag.String("branch").pipe(
      Flag.withAlias("b"),
      Flag.withSchema(BranchName),
      Flag.withDescription(
        "Check out this branch, or start it from the default branch when GitHub doesn't have it",
      ),
      Flag.optional,
    ),
    name: Flag.String("name").pipe(
      Flag.withSchema(SandboxName),
      Flag.withDescription("What to call it. Without one, its branch and when it started"),
      Flag.optional,
    ),
    wait: waitFlag,
  },
  Effect.fn("sandbox create")(function* ({ repository, branch, name, wait }) {
    const sbx = yield* SbxClient;
    const repositories = yield* sbx.call(sbx.client.repository.list());
    const repositoryDetails = yield* Option.match(repository, {
      onNone: () => pickRepository(repositories, ["sbx", "sandbox", "create"]),
      onSome: (repositoryName) => repositoryNamed(repositoryName, repositories),
    });
    const [repositoryRecipe, accounts] = yield* Effect.all(
      [
        sbx.call(sbx.client.repository.recipe({ params: { repositoryId: repositoryDetails.id } })),
        guideAccounts,
      ],
      { concurrency: "unbounded" },
    );
    const unnamed = recipeServiceGapsOf(repositoryRecipe.sbxYaml, accounts).filter(
      ({ connected }) => connected,
    );
    if (unnamed.length > 0) {
      return yield* new RecipeServicesUnnamed({
        gapLines: unnamed.map(({ message }) => `- ${message}`),
      });
    }
    const sandboxDetails = yield* sbx.call(
      sbx.client.sandbox.create({
        payload: {
          repositoryId: repositoryDetails.id,
          ...Option.match(branch, { onNone: () => ({}), onSome: (named) => ({ branch: named }) }),
          ...Option.match(name, { onNone: () => ({}), onSome: (named) => ({ name: named }) }),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      }),
    );
    yield* Console.log(statusLineOf(sandboxDetails));
    // Its host is known now, so an editor's host picker lists it before it is up. Only the create
    // decides the exit code: a script that sees a failure would create a second sandbox.
    const sshConfig = yield* SshConfig;
    yield* sshConfig.ensureKey.pipe(
      Effect.andThen(listSandboxes(sbx)),
      Effect.andThen(({ sandboxesToEnter }) => sshConfig.write(sandboxesToEnter)),
      Effect.ignore,
    );
    if (!wait) return;
    yield* waitUntilReady(sandboxDetails);
  }),
).pipe(
  Command.withDescription(
    "Create a sandbox of a repository, on its default branch or another. It is yours alone to get into",
  ),
  Command.provide(Layer.mergeAll(SbxClient.layer, SshConfig.layer)),
);

const restartCommand = Command.make(
  "restart",
  { sandbox: sandboxArgument, wait: waitFlag },
  Effect.fn("sandbox restart")(function* ({ sandbox, wait }) {
    const sbx = yield* SbxClient;
    const sandboxDetails = yield* sandboxNamed(sandbox, yield* sbx.call(sbx.client.sandbox.list()));
    const restarted = yield* sbx.call(
      sbx.client.sandbox.restart({ params: { sandboxId: sandboxDetails.id } }),
    );
    yield* Console.log(`${restarted.sshHost}: ${restarted.status}`);
    if (wait) yield* waitUntilReady(restarted);
  }),
).pipe(
  Command.withDescription(
    "Restart a sandbox: prepare its workspace again and start its app with the recipe as it is now",
  ),
  Command.provide(SbxClient.layer),
);

/** A command that does one thing to one sandbox, as its button in the web app does. */
const actionCommand = (name: "pause" | "resume", done: string, description: string) =>
  Command.make(
    name,
    { sandbox: sandboxArgument },
    Effect.fn(`sandbox ${name}`)(function* ({ sandbox }) {
      const sbx = yield* SbxClient;
      const sandboxDetails = yield* sandboxNamed(
        sandbox,
        yield* sbx.call(sbx.client.sandbox.list()),
      );
      const params = { params: { sandboxId: sandboxDetails.id } };
      if (name === "pause") yield* sbx.call(sbx.client.sandbox.pause(params));
      if (name === "resume") yield* sbx.call(sbx.client.sandbox.resume(params));
      yield* Console.log(`${done} ${sandboxDetails.sshHost}.`);
    }),
  ).pipe(Command.withDescription(description), Command.provide(SbxClient.layer));

const deleteCommand = Command.make(
  "delete",
  {
    sandbox: sandboxArgument,
    yes: Flag.Boolean("yes").pipe(
      Flag.withDescription("Delete it. Without this flag nothing is deleted"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("sandbox delete")(function* ({ sandbox, yes }) {
    const sbx = yield* SbxClient;
    const sandboxDetails = yield* sandboxNamed(sandbox, yield* sbx.call(sbx.client.sandbox.list()));
    if (!yes) {
      yield* Console.log(
        `This deletes ${sandboxDetails.sshHost}, its VM and its services. Run it again with --yes to delete it.`,
      );
      return;
    }
    yield* sbx.call(sbx.client.sandbox.delete({ params: { sandboxId: sandboxDetails.id } }));
    yield* Console.log(`Deleting ${sandboxDetails.sshHost}.`);
    // Out of the host pickers now, not at the next list. The delete is on its way either way.
    const sshConfig = yield* SshConfig;
    yield* listSandboxes(sbx).pipe(
      Effect.andThen(({ sandboxesToEnter }) => sshConfig.refresh(sandboxesToEnter)),
      Effect.ignore,
    );
  }),
).pipe(
  Command.withDescription("Delete a sandbox, its VM and its services"),
  Command.provide(Layer.mergeAll(SbxClient.layer, SshConfig.layer)),
);

const idleTimeoutCommand = Command.make(
  "idle-timeout",
  {
    sandbox: sandboxArgument,
    minutes: Argument.Int("minutes").pipe(
      Argument.withDescription(
        `Minutes it may go unused before sbx pauses it, from ${IDLE_TIMEOUT_MINUTES.minimum} to ${IDLE_TIMEOUT_MINUTES.maximum}`,
      ),
    ),
  },
  Effect.fn("sandbox idle-timeout")(function* ({ sandbox, minutes }) {
    if (!Schema.is(IdleTimeoutMinutes)(minutes)) {
      return yield* new RequestRefused({
        reason: `Pick a number from ${IDLE_TIMEOUT_MINUTES.minimum} to ${IDLE_TIMEOUT_MINUTES.maximum}.`,
      });
    }
    const sbx = yield* SbxClient;
    const sandboxDetails = yield* sandboxNamed(sandbox, yield* sbx.call(sbx.client.sandbox.list()));
    yield* sbx.call(
      sbx.client.sandbox.changeIdleTimeout({
        params: { sandboxId: sandboxDetails.id },
        payload: { idleTimeoutMinutes: minutes },
      }),
    );
    yield* Console.log(`${sandboxDetails.sshHost} pauses after ${minutes} minutes unused.`);
  }),
).pipe(
  Command.withDescription("Change how long a sandbox may go unused before sbx pauses it"),
  Command.provide(SbxClient.layer),
);

/** What a sandbox is doing now, which its history gets a row for only once it is done. */
const currentRowsOf = ({ status, startProgress }: SandboxDetails) => {
  if (Schema.is(SettledStatus)(status)) return [];
  if (startProgress === null) return [["now", status, "", ""]];
  return [
    [
      "now",
      status,
      "",
      `${startWordsOf(startProgress)}, since ${startProgress.since.toLocaleTimeString()}`,
    ],
  ];
};

const historyCommand = Command.make(
  "history",
  { sandbox: sandboxArgument },
  Effect.fn("sandbox history")(function* ({ sandbox }) {
    const sbx = yield* SbxClient;
    const sandboxDetails = yield* sandboxNamed(sandbox, yield* sbx.call(sbx.client.sandbox.list()));
    const entries = yield* sbx.call(
      sbx.client.sandbox.history({ params: { sandboxId: sandboxDetails.id } }),
    );
    yield* Console.log(
      textTable([
        ["WHEN", "WHAT", "STATE", "DETAIL"],
        ...entries.map((entry) => [
          entry.createdAt.toLocaleString(),
          entry.type,
          entry.toState ?? "",
          entry.detail ?? "",
        ]),
        ...currentRowsOf(sandboxDetails),
      ]),
    );
  }),
).pipe(
  Command.withDescription("What happened to a sandbox, oldest first"),
  Command.provide(SbxClient.layer),
);

const serviceResourceNamed = (
  name: string,
  serviceResources: ReadonlyArray<ServiceResourceDetails>,
) => {
  const named = serviceResources.find(
    (serviceResourceDetails) =>
      serviceResourceDetails.name === name || serviceResourceDetails.id === name,
  );
  if (named === undefined) return Effect.fail(new NoSuchServiceResource({ serviceName: name }));
  return Effect.succeed(named);
};

const printServices = Effect.fn("sandbox services list")(function* ({
  sandbox,
}: {
  readonly sandbox: string;
}) {
  const sbx = yield* SbxClient;
  const sandboxDetails = yield* sandboxNamed(sandbox, yield* sbx.call(sbx.client.sandbox.list()));
  const serviceResources = yield* sbx.call(
    sbx.client.serviceResource.list({ params: { sandboxId: sandboxDetails.id } }),
  );
  if (serviceResources.length === 0) {
    yield* Console.log(`${sandboxDetails.sshHost} uses no services.`);
    return;
  }
  yield* Console.log(
    textTable([
      ["NAME", "SERVICE", "STATUS", "ERROR"],
      ...serviceResources.map((serviceResourceDetails) => [
        serviceResourceDetails.name,
        serviceResourceDetails.serviceName,
        serviceResourceDetails.status,
        serviceResourceDetails.error ?? "",
      ]),
    ]),
  );
});

const servicesListCommand = Command.make("list", { sandbox: sandboxArgument }, printServices).pipe(
  Command.withDescription("List what services made for a sandbox"),
  Command.withAlias("ls"),
  Command.provide(SbxClient.layer),
);

const serviceArgument = Argument.String("service").pipe(
  Argument.withDescription("Its name in the recipe (services.<name>)"),
);

const CONFIRMATIONS = { reset: "This resets", delete: "This deletes" } as const;
const CONFIRMATION_ENDINGS = {
  reset: " and wipes its data. Add --yes to do it.",
  delete: " and its data. Add --yes to do it.",
} as const;

/** Reset or delete one of a sandbox's service resources, as its menu in the web app does. */
const serviceActionCommand = (name: "reset" | "delete", verb: string, doing: string) =>
  Command.make(
    name,
    {
      sandbox: sandboxArgument,
      service: serviceArgument,
      yes: Flag.Boolean("yes").pipe(
        Flag.withDescription(`${verb} it. Without this flag nothing changes`),
        Flag.withDefault(false),
      ),
    },
    Effect.fn(`sandbox services ${name}`)(function* ({ sandbox, service, yes }) {
      const sbx = yield* SbxClient;
      const sandboxDetails = yield* sandboxNamed(
        sandbox,
        yield* sbx.call(sbx.client.sandbox.list()),
      );
      const sandboxParams = { sandboxId: sandboxDetails.id };
      const serviceResourceDetails = yield* serviceResourceNamed(
        service,
        yield* sbx.call(sbx.client.serviceResource.list({ params: sandboxParams })),
      );
      if (!yes) {
        yield* Console.log(
          `${CONFIRMATIONS[name]} ${serviceResourceDetails.name}${CONFIRMATION_ENDINGS[name]}`,
        );
        return;
      }
      const params = { ...sandboxParams, serviceResourceId: serviceResourceDetails.id };
      if (name === "reset") yield* sbx.call(sbx.client.serviceResource.reset({ params }));
      if (name === "delete") yield* sbx.call(sbx.client.serviceResource.remove({ params }));
      yield* Console.log(`${doing} ${serviceResourceDetails.name} of ${sandboxDetails.sshHost}.`);
    }),
  ).pipe(
    Command.withDescription(`${verb} a service's resource of a sandbox`),
    Command.provide(SbxClient.layer),
  );

const servicesCommand = Command.make("services", { sandbox: sandboxArgument }, printServices).pipe(
  Command.withDescription("What services made for a sandbox, such as its database branch"),
  Command.withSubcommands([
    servicesListCommand,
    serviceActionCommand("reset", "Reset", "Resetting"),
    serviceActionCommand("delete", "Delete", "Deleting"),
  ]),
  Command.provide(SbxClient.layer),
);

export const sandboxCommand = Command.make("sandbox").pipe(
  Command.withDescription("The organization's sandboxes"),
  Command.withSubcommands([
    listCommand,
    createCommand,
    actionCommand("pause", "Pausing", "Pause a running sandbox"),
    actionCommand("resume", "Waking up", "Wake a paused sandbox"),
    restartCommand,
    deleteCommand,
    idleTimeoutCommand,
    historyCommand,
    servicesCommand,
    sshCommand,
    forwardCommand,
    logsCommand,
    openCommand,
  ]),
);
