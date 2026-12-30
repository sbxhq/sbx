import { BunRuntime, BunServices, BunSocket } from "@effect/platform-bun";
import { CliConfig, Command, GlobalFlag } from "effect/cli";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";
import * as Layer from "effect/Layer";

import { agentsCommand } from "./agent/commands.ts";
import { cliVersion } from "./cliBuild.ts";
import { cleanupCommand } from "./cleanup/commands.ts";
import { completionNamesCommand } from "./completion/commands.ts";
import { completionsFlag } from "./completion/completionsFlag.ts";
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

const sbx = Command.make("sbx").pipe(
  Command.withDescription("sbx from a terminal: turns any sandbox into your dev environment"),
  Command.withSubcommands([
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
  ]),
);

sbx.pipe(
  Command.run({ version: cliVersion }),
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
