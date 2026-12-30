import { BunRuntime, BunServices, BunSocket } from "@effect/platform-bun";
import { CliConfig, Command, GlobalFlag, TerminalCapabilities } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { agentsCommand } from "./agent/commands.ts";
import { CliBuild, cliBuild, cliVersion } from "./cliBuild.ts";
import { cleanupCommand } from "./cleanup/commands.ts";
import { completionNamesCommand, completionSetupCommandOf } from "./completion/commands.ts";
import { completionsFlag } from "./completion/completionsFlag.ts";
import { setUpCompletions } from "./completion/setUpCompletions.ts";
import { connectionCommand } from "./connection/commands.ts";
import { envCommand } from "./env/commands.ts";
import { feedbackCommand } from "./feedback/commands.ts";
import { Credentials } from "./login/Credentials.ts";
import { loginCommand, logoutCommand, whoamiCommand } from "./login/commands.ts";
import { Login } from "./login/Login.ts";
import { recipeCommand } from "./recipe/commands.ts";
import { repositoryCommand } from "./repository/commands.ts";
import { sandboxCommand } from "./sandbox/commands.ts";
import { serviceCommand } from "./service/commands.ts";
import { updateCommand } from "./update/commands.ts";
import {
  forwardCommand,
  logsCommand,
  openCommand,
  sshCommand,
  sshConfigCommand,
} from "./ssh/commands.ts";

const commandOf = <const Subcommands extends ReadonlyArray<Command.Command.Any>>(
  subcommands: Subcommands,
) =>
  Command.make("sbx").pipe(
    Command.withDescription("sbx from a terminal: turns any sandbox into your dev environment"),
    Command.withSubcommands(subcommands),
  );

const subcommands = [
  loginCommand,
  logoutCommand,
  whoamiCommand,
  repositoryCommand,
  sandboxCommand,
  recipeCommand,
  envCommand,
  serviceCommand,
  connectionCommand,
  cleanupCommand,
  sshCommand,
  forwardCommand,
  logsCommand,
  openCommand,
  sshConfigCommand,
  agentsCommand,
  updateCommand,
  feedbackCommand,
  completionNamesCommand,
] as const;

/** What tab completion completes: every command but the one that sets it up. */
const completedCommand = commandOf(subcommands);

const sbx = commandOf([...subcommands, completionSetupCommandOf(completedCommand)]);

/** For a release that `install.sh` or `sbx update` didn't set up, as those before it had none. */
const setUpOnFirstUse = Effect.gen(function* () {
  const { canPrompt } = yield* TerminalCapabilities.TerminalCapabilities;
  if (!canPrompt || !CliBuild.$is("Release")(cliBuild)) return;
  const startupFile = yield* setUpCompletions(completedCommand, false);
  if (Option.isNone(startupFile)) return;
  yield* Console.error("Tab completion is on in new terminals.");
  // A home that can't be written to is no reason to fail the command.
}).pipe(Effect.ignore);

sbx.pipe(
  Command.run({ version: cliVersion }),
  (command) => Effect.andThen(setUpOnFirstUse, command),
  Effect.provide(
    Layer.mergeAll(Credentials.layer, Login.layer).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          BunServices.layer,
          CliConfig.layer({
            builtIns: GlobalFlag.BuiltIns.map((builtIn) => {
              if (builtIn === GlobalFlag.Completions) return completionsFlag;
              return builtIn;
            }),
          }),
          FetchHttpClient.layer,
          // Bun's client sends the API key as a header with the WebSocket's handshake.
          BunSocket.layerWebSocketConstructor,
        ),
      ),
    ),
  ),
  BunRuntime.runMain,
);
