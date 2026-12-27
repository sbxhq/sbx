import { BunRuntime, BunServices } from "@effect/platform-bun";
import { AGENT_JOB_ENDS, AgentAccountId, AgentVendorId } from "@sbx/contract";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClientError } from "effect/http";
import * as Layer from "effect/Layer";

import { controllerOf } from "./controller/controllerOf.ts";
import { DispatchAnswer, type VendorJob } from "./controller/VendorController.ts";
import { SbxClient } from "./SbxClient.ts";

/** Within the five minutes a vendor waits for a job, with time to say why it gave up. */
const PATIENCE = Duration.seconds(270);
const ASK_AGAIN_AFTER = Duration.seconds(2);
/** One request to sbx; a vendor's hook may not bound this process, so nothing else would. */
const REQUEST_TIMEOUT = Duration.seconds(30);

/**
 * Sends the job, then sends it again until its session is where the job ends: every job is safe to
 * repeat. Each new message goes to stdout as it comes, which a vendor shows as the job's progress. A
 * request that doesn't reach sbx is tried again until the patience runs out.
 */
const askSbx = Effect.fnUntraced(
  function* (vendorJob: VendorJob, agentAccountId: AgentAccountId) {
    const sbx = yield* SbxClient;
    const end = AGENT_JOB_ENDS[vendorJob.operation];
    const giveUpAt = (yield* Clock.currentTimeMillis) + Duration.toMillis(PATIENCE);
    let repeated = false;
    let lastMessage = "";
    for (;;) {
      const agentJobOutcome = yield* sbx.agentRunner
        .runAgentJob({ params: { agentAccountId }, payload: { ...vendorJob, repeated } })
        .pipe(
          Effect.timeout(REQUEST_TIMEOUT),
          Effect.catchIf(HttpClientError.isHttpClientError, (error) =>
            Effect.succeed({ state: null, message: `sbx couldn't be reached: ${error.message}` }),
          ),
          Effect.catchTag("TimeoutError", () =>
            Effect.succeed({ state: null, message: "sbx didn't answer in time." }),
          ),
        );
      if (agentJobOutcome.state === end) {
        const done: DispatchAnswer = DispatchAnswer.Done({ message: agentJobOutcome.message });
        return done;
      }
      if ((yield* Clock.currentTimeMillis) >= giveUpAt) {
        if (agentJobOutcome.state === null) {
          return DispatchAnswer.Unreachable({ message: agentJobOutcome.message });
        }
        return DispatchAnswer.NotYet({
          message: `It wasn't done after ${Duration.format(PATIENCE)}: ${agentJobOutcome.message} Trying again picks it up where it is.`,
        });
      }
      if (agentJobOutcome.message !== lastMessage) yield* Console.log(agentJobOutcome.message);
      lastMessage = agentJobOutcome.message;
      repeated = true;
      yield* Effect.sleep(ASK_AGAIN_AFTER);
    }
  },
  Effect.catchTags({
    AgentAccountNotFound: ({ message }) => Effect.succeed(DispatchAnswer.Refused({ message })),
    AgentSessionTypeUnknown: ({ message }) => Effect.succeed(DispatchAnswer.Refused({ message })),
    AgentSessionNotStarted: ({ message }) => Effect.succeed(DispatchAnswer.Refused({ message })),
    AgentSessionNotStartedYet: ({ message }) => Effect.succeed(DispatchAnswer.NotYet({ message })),
    ControllersKeyRefused: ({ message }) => Effect.succeed(DispatchAnswer.Refused({ message })),
  }),
  // Nothing else says the session can't run, so the vendor tries again.
  Effect.catch((error) =>
    Effect.succeed(
      DispatchAnswer.NotYet({
        message: `sbx-dispatch couldn't pass the job on: ${error.message}`,
      }),
    ),
  ),
);

/** The supervisor sets whose controller ran it in the controller's environment, which the job inherits. */
const dispatch = Effect.gen(function* () {
  const vendorId = yield* Config.schema(AgentVendorId, "SBX_AGENT_VENDOR_ID");
  const agentAccountId = yield* Config.schema(AgentAccountId, "SBX_AGENT_ACCOUNT_ID");
  const vendorController = controllerOf(vendorId);
  const vendorJob = yield* vendorController.job;
  const dispatchOutput = yield* vendorController.answerOf(
    yield* askSbx(vendorJob, agentAccountId),
    vendorJob,
  );
  if (dispatchOutput.stdout !== "") yield* Console.log(dispatchOutput.stdout);
  if (dispatchOutput.stderr !== "") yield* Console.error(dispatchOutput.stderr);
  process.exitCode = dispatchOutput.exitCode;
});

dispatch.pipe(
  Effect.provide(Layer.mergeAll(SbxClient.layer, FetchHttpClient.layer, BunServices.layer)),
  BunRuntime.runMain,
);
