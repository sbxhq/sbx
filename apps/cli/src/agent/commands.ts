import { AgentAccountDetails, type AgentVendorDetails } from "@sbx/contract";
import { Argument, Command, Flag, Prompt } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

import { AgentKeyMissing, NoSuchAgentAccount, NoSuchAgentVendor } from "../errors.ts";
import { SbxClient } from "../SbxClient.ts";

const encodeAgentAccounts = Schema.encodeSync(
  Schema.toCodecJson(Schema.Array(AgentAccountDetails)),
);

const statusOf = (agentAccountDetails: AgentAccountDetails) => {
  if (agentAccountDetails.keyStatus === "accepted") return "connected";
  if (agentAccountDetails.keyStatus === "rejected") return "refused";
  if (agentAccountDetails.controllerProblem !== null) return "not connected";
  return "starting";
};

const listCommand = Command.make(
  "list",
  {
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the API's answer as JSON"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("agents list")(function* ({ json }) {
    const sbx = yield* SbxClient;
    const agentAccounts = yield* sbx.call(sbx.client.agent.agentAccounts());
    if (json) {
      yield* Console.log(JSON.stringify(encodeAgentAccounts(agentAccounts), null, 2));
      return;
    }
    if (agentAccounts.length === 0) {
      yield* Console.log("No agent accounts. sbx agents add <agent> adds one.");
      return;
    }
    const accountTable = [
      ["ACCOUNT", "AGENT", "STATUS", "REPORTED"],
      ...agentAccounts.map((agentAccount) => [
        agentAccount.id,
        agentAccount.vendorId,
        statusOf(agentAccount),
        agentAccount.reportedAt?.toLocaleString() ?? "not yet",
      ]),
    ];
    const widths = accountTable[0]?.map((_, column) =>
      Math.max(...accountTable.map((row) => row[column]?.length ?? 0)),
    );
    yield* Console.log(
      accountTable
        .map((row) =>
          row
            .map((cell, column) => cell.padEnd(widths?.[column] ?? 0))
            .join("  ")
            .trimEnd(),
        )
        .join("\n"),
    );
    for (const agentAccount of agentAccounts) {
      if (agentAccount.controllerProblem === null) continue;
      yield* Console.log(`\n${agentAccount.vendorName}: ${agentAccount.controllerProblem}`);
    }
    const agentVendors = yield* sbx.call(sbx.client.agent.agentVendors());
    for (const agentAccount of agentAccounts) {
      const agentVendor = agentVendors.find(
        (vendorDetails) => vendorDetails.id === agentAccount.vendorId,
      );
      if (agentVendor === undefined) continue;
      yield* Console.log(
        `\n${agentVendor.name} ${agentVendor.sessionTypeLabel.toLowerCase()}: ${agentVendor.sessionTypeHelp}`,
      );
      if (agentAccount.sessionTypes.length === 0) {
        yield* Console.log("  None yet: each repository the team adds to sbx becomes one.");
        continue;
      }
      const nameWidth = Math.max(
        ...agentAccount.sessionTypes.map((sessionType) => sessionType.name.length),
      );
      for (const sessionType of agentAccount.sessionTypes) {
        yield* Console.log(
          `  ${sessionType.name.padEnd(nameWidth)}  ${sessionType.repositoryFullName}`,
        );
      }
    }
  }),
).pipe(
  Command.withDescription("List your accounts at coding agents"),
  Command.withAlias("ls"),
  Command.provide(SbxClient.layer),
);

const readKey = Effect.fn("readKey")(function* (agentVendorDetails: AgentVendorDetails) {
  const stdio = yield* Stdio.Stdio;
  if (!(yield* stdio.stdinIsTerminal)) {
    return (yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString)).trim();
  }
  yield* Console.log(`${agentVendorDetails.keyHelp}\n${agentVendorDetails.keyUrl}\n`);
  const promptedKey = yield* Prompt.run(
    Prompt.Password({
      message: `${agentVendorDetails.name} ${agentVendorDetails.keyLabel.toLowerCase()}`,
    }),
  );
  return Redacted.value(promptedKey).trim();
});

const addCommand = Command.make(
  "add",
  {
    vendorName: Argument.String("agent").pipe(
      Argument.withDescription("The coding agent, as sbx agents add --help lists them"),
    ),
  },
  Effect.fn("agents add")(function* ({ vendorName }) {
    const sbx = yield* SbxClient;
    const agentVendors = yield* sbx.call(sbx.client.agent.agentVendors());
    const agentVendor = agentVendors.find(
      (vendorDetails) => vendorDetails.id === vendorName.toLowerCase(),
    );
    if (agentVendor === undefined) {
      return yield* new NoSuchAgentVendor({
        vendorName,
        vendorIds: agentVendors.map((vendorDetails) => vendorDetails.id),
      });
    }
    const pastedKey = yield* readKey(agentVendor);
    if (pastedKey === "") return yield* new AgentKeyMissing({ keyLabel: agentVendor.keyLabel });
    const agentAccount = yield* sbx.call(
      sbx.client.agent.addAgentAccount({
        payload: { vendorId: agentVendor.id, key: Redacted.make(pastedKey) },
      }),
    );
    yield* Console.log(
      `Added ${agentAccount.vendorName} (${agentAccount.id}). Its runner connects within a minute; sbx agents list shows when it has.`,
    );
  }),
).pipe(
  Command.withDescription(
    "Add your account at a coding agent: paste its key when asked, or pipe it in",
  ),
  Command.provide(SbxClient.layer),
);

const removeCommand = Command.make(
  "remove",
  {
    accountName: Argument.String("account").pipe(
      Argument.withDescription("Its id, or the agent it is for"),
    ),
  },
  Effect.fn("agents remove")(function* ({ accountName }) {
    const sbx = yield* SbxClient;
    const agentAccounts = yield* sbx.call(sbx.client.agent.agentAccounts());
    const agentAccount = agentAccounts.find(
      (accountDetails) =>
        accountDetails.id === accountName || accountDetails.vendorId === accountName.toLowerCase(),
    );
    if (agentAccount === undefined) return yield* new NoSuchAgentAccount({ accountName });
    yield* sbx.call(
      sbx.client.agent.removeAgentAccount({ params: { agentAccountId: agentAccount.id } }),
    );
    yield* Console.log(`Removed ${agentAccount.vendorName}; its runner stops within a minute.`);
  }),
).pipe(
  Command.withDescription("Remove one of your agent accounts and stop its runner"),
  Command.withAlias("rm"),
  Command.provide(SbxClient.layer),
);

export const agentsCommand = Command.make("agents").pipe(
  Command.withDescription("Your own accounts at coding agents, whose runners sbx keeps connected"),
  Command.withSubcommands([listCommand, addCommand, removeCommand]),
);
