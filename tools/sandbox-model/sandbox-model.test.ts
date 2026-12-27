import {
  OperationId,
  ProviderMissing,
  SandboxAction,
  SandboxState,
  newId,
  SandboxEvents,
} from "@sbx/contract";
import {
  AlreadyDone,
  SandboxMachine,
  Removed,
  StaleOperation,
  actions,
  initialRecord,
  nextStep,
  Observed,
  transition,
  type EventType,
  SandboxEvent,
  type Target,
  Transition,
} from "@sbx/server/sandbox/SandboxMachine";
import { ProviderSandboxObservation } from "@sbx/server/connection/provider/ProviderClient";
import { decodeRecord, isInOperation, type Running } from "@sbx/server/sandbox/SandboxRecord";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vite-plus/test";

import {
  accepted,
  canReach,
  changedTo,
  keyOf,
  operationIds,
  rejected,
  type Step,
  violations,
  walk,
} from "./walk.ts";

const newOperationId = () => Schema.decodeSync(OperationId)(newId("operation"));

const model = walk(initialRecord(operationIds[0]));
const records = [...model.records.values()];

const isOutcomeOfAnotherOperation = ({ from, event }: Step) =>
  (SandboxEvent.$is(SandboxEvents.Provisioned)(event) ||
    SandboxEvent.$is(SandboxEvents.Succeeded)(event) ||
    SandboxEvent.$is(SandboxEvents.Failed)(event)) &&
  (!isInOperation(from) || from.operationId !== event.operationId);

const ledTo = (step: Step): Target | undefined => {
  const made = accepted(step.outcome);
  if (made === undefined) return undefined;
  if (Transition.$is("Removed")(made)) return Removed;
  if (Transition.$is("Unchanged")(made)) return AlreadyDone;
  return made.sandbox.state;
};

const graphEntries = Object.entries(SandboxMachine).flatMap(([from, events]) =>
  Object.entries(events).map(([on, target]) => ({ from, on, target })),
);

const describeStep = ({ from, event }: Step) => `${keyOf(from)} --${JSON.stringify(event)}-->`;

describe("sandbox state machine", () => {
  it("explores a finite set of records", () => {
    expect(model.records.size).toBeGreaterThan(10);
    expect(model.records.size).toBeLessThan(1000);
  });

  it("every reachable record keeps the stored-record rules", () => {
    expect(
      records.flatMap((sandbox) => violations(sandbox).map((rule) => `${keyOf(sandbox)}: ${rule}`)),
    ).toEqual([]);
  });

  it("every reachable record is a valid row", () => {
    const invalid = records.filter(
      (sandbox) => !isDeepStrictEqual(decodeRecord(sandbox), Result.succeed(sandbox)),
    );
    expect(invalid.map(keyOf)).toEqual([]);
  });

  it("a row that breaks the rules doesn't decode", () => {
    const running: Running = {
      state: "running",
      operationId: null,
      externalId: "vm-a",
      applicationState: "healthy",
      applicationDetail: null,
      stateDetail: null,
      revision: 3,
    };
    expect(Result.isSuccess(decodeRecord(running))).toBe(true);
    const broken = [
      { ...running, operationId: newOperationId() },
      { ...running, externalId: null },
      { ...running, state: "failed" },
      { ...running, applicationDetail: "only a failed application says why" },
      {
        ...running,
        state: "pausing",
        operationId: newOperationId(),
        applicationState: null,
        externalId: null,
      },
      {
        ...running,
        state: "pausing",
        operationId: newOperationId(),
        applicationState: null,
        stateDetail: ProviderMissing.make({}),
      },
    ];
    expect(broken.filter((brokenRecord) => Result.isSuccess(decodeRecord(brokenRecord)))).toEqual(
      [],
    );
  });

  it("reaches every state", () => {
    const reached = new Set(records.map((sandbox) => sandbox.state));
    expect(SandboxState.literals.filter((state) => !reached.has(state))).toEqual([]);
  });

  it("every change raises the revision by exactly one", () => {
    const skipped = model.steps.filter((step) => {
      const next = changedTo(step.outcome);
      return next !== undefined && next.revision !== step.from.revision + 1;
    });
    expect(skipped.map(describeStep)).toEqual([]);
  });

  it("an event from an operation that no longer owns the sandbox is rejected as stale", () => {
    const notRejectedAsStale = model.steps
      .filter(isOutcomeOfAnotherOperation)
      .filter((step) => !(rejected(step.outcome) instanceof StaleOperation));
    expect(notRejectedAsStale.map(describeStep)).toEqual([]);
  });

  it("a failure that releases the provider sandbox leaves the sandbox pointing at none", () => {
    const releasingFailures = model.steps.filter(
      (step) =>
        SandboxEvent.$is(SandboxEvents.Failed)(step.event) &&
        step.event.releasesProviderSandbox &&
        changedTo(step.outcome)?.state === "failed",
    );
    expect(releasingFailures.length).toBeGreaterThan(0);
    for (const step of releasingFailures) {
      expect(changedTo(step.outcome)?.externalId, describeStep(step)).toBeNull();
    }
  });

  it("a failure that keeps the provider sandbox leaves it recorded", () => {
    for (const step of model.steps) {
      if (!SandboxEvent.$is(SandboxEvents.Failed)(step.event) || step.event.releasesProviderSandbox)
        continue;
      const next = changedTo(step.outcome);
      if (next?.state !== "failed") continue;
      expect(next.externalId, describeStep(step)).toBe(step.from.externalId);
    }
  });

  it("a sandbox can be deleted from every record", () => {
    const deletable = canReach(
      model,
      (_sandbox, step) => step !== undefined && Transition.$is("Removed")(accepted(step.outcome)),
    );
    expect(records.filter((sandbox) => !deletable.has(keyOf(sandbox))).map(keyOf)).toEqual([]);
  });

  it("every record but a deleting one can get back to running", () => {
    const recoverable = canReach(model, (sandbox) => sandbox.state === "running");
    const stuck = records.filter(
      (sandbox) => sandbox.state !== "deleting" && !recoverable.has(keyOf(sandbox)),
    );
    expect(stuck.map(keyOf)).toEqual([]);
  });

  it("once deleting, a sandbox only stays deleting or is removed", () => {
    const escaped = model.steps.filter((step) => {
      const next = changedTo(step.outcome);
      return step.from.state === "deleting" && next !== undefined && next.state !== "deleting";
    });
    expect(escaped.map(describeStep)).toEqual([]);
  });

  it("advances only by an available action and waits for operations in flight", () => {
    for (const sandbox of records) {
      for (const goal of ["running", "workspace", "stopped", "deleted"] as const) {
        for (const retryFailed of [false, true]) {
          const step = nextStep(sandbox.state, goal, retryFailed, sandbox.applicationState ?? null);
          if (step === "ready" || step === "failed" || step === "wait") continue;
          expect(actions(sandbox)).toContain(step);
          if (isInOperation(sandbox)) expect(step).toBe("delete");
        }
      }
    }
  });

  it("starts a failed sandbox once and reports a failure on subsequent polls", () => {
    expect(nextStep("failed", "running", true)).toBe("restart");
    expect(nextStep("failed", "running", false)).toBe("failed");
    expect(nextStep("paused", "running", false)).toBe("resume");
    expect(nextStep("running", "running", true)).toBe("ready");
    expect(nextStep("running", "workspace", true, "starting")).toBe("ready");
    expect(nextStep("running", "workspace", true, "failed")).toBe("ready");
    expect(nextStep("running", "workspace", true, "unprepared")).toBe("restart");
    expect(nextStep("running", "workspace", false, "unprepared")).toBe("failed");
    expect(nextStep("running", "running", false, "unprepared")).toBe("ready");
    expect(nextStep("paused", "workspace", false, "unprepared")).toBe("resume");
  });

  it("waits for the requested state, including for a deletion to finish", () => {
    expect(nextStep("creating", "stopped", false)).toBe("wait");
    expect(nextStep("running", "stopped", false)).toBe("pause");
    expect(nextStep("pausing", "stopped", false)).toBe("wait");
    expect(nextStep("paused", "stopped", false)).toBe("ready");
    expect(nextStep("failed", "stopped", false)).toBe("ready");
    expect(nextStep("deleting", "stopped", false)).toBe("ready");
    expect(nextStep("pausing", "running", false)).toBe("wait");
    expect(nextStep("deleting", "running", false)).toBe("wait");
    expect(nextStep("creating", "deleted", false)).toBe("delete");
    expect(nextStep("deleting", "deleted", false)).toBe("wait");
  });

  it("the offered actions are exactly the ones the machine carries out", () => {
    const operationId = newOperationId();
    const mismatched = records.filter((sandbox) => {
      const carriedOut = SandboxAction.literals.filter((action) => {
        const event = SandboxEvent[action]({ operationId });
        return changedTo(transition(sandbox, event)) !== undefined;
      });
      return JSON.stringify(carriedOut) !== JSON.stringify(actions(sandbox));
    });
    expect(mismatched.map(keyOf)).toEqual([]);
  });

  it("asking for what is already happening or done changes nothing and isn't an error", () => {
    const wrong = model.steps.filter((step) => {
      if (SandboxMachine[step.from.state][step.event._tag] !== AlreadyDone) return false;
      return !Transition.$is("Unchanged")(accepted(step.outcome));
    });
    expect(wrong.map(describeStep)).toEqual([]);
  });

  it("every entry of the graph is used: from its state, its event leads where it says", () => {
    const unused = graphEntries.filter(
      ({ from, on, target }) =>
        !model.steps.some(
          (step) =>
            step.from.state === from &&
            Predicate.isTagged(step.event, on) &&
            ledTo(step) === target,
        ),
    );
    expect(unused.map(({ from, on, target }) => `${from} --${on}--> ${target}`)).toEqual([]);
  });

  it("a command the graph doesn't list for a state is refused there", () => {
    const commands: ReadonlySet<EventType> = new Set([
      ...SandboxAction.literals,
      SandboxEvents.UpdateEnvironment,
    ]);
    const allowed = model.steps.filter(
      (step) =>
        commands.has(step.event._tag) &&
        SandboxMachine[step.from.state][step.event._tag] === undefined &&
        accepted(step.outcome) !== undefined,
    );
    expect(allowed.map(describeStep)).toEqual([]);
  });
});

describe("what the provider's view of a VM means", () => {
  const observedSteps = model.steps.flatMap((step) => {
    if (!SandboxEvent.$is(Observed)(step.event)) return [];
    return [{ ...step, event: step.event }];
  });

  it("changes only a running or paused sandbox, and only about the VM it points at", () => {
    const wrong = observedSteps.filter((step) => {
      if (changedTo(step.outcome) === undefined) return false;
      return (
        (step.from.state !== "running" && step.from.state !== "paused") ||
        step.from.externalId !== step.event.externalId
      );
    });
    expect(wrong.map(describeStep)).toEqual([]);
  });

  it("a running or paused sandbox follows what the provider says about its VM", () => {
    const expected: {
      readonly [State in "running" | "paused"]: {
        readonly [Observation in ProviderSandboxObservation]: string | null;
      };
    } = {
      running: {
        running: null,
        starting: null,
        paused: "pausing",
        pausing: "pausing",
        gone: "failed",
        failed: null,
      },
      paused: {
        running: "resuming",
        starting: "resuming",
        paused: null,
        pausing: null,
        gone: "failed",
        failed: null,
      },
    };
    const wrong = observedSteps.filter((step) => {
      if (step.from.state !== "running" && step.from.state !== "paused") return false;
      if (step.from.externalId !== step.event.externalId) return false;
      const made = accepted(step.outcome);
      const target = expected[step.from.state][step.event.observation];
      if (target === null) return !Transition.$is("Unchanged")(made);
      return !Transition.$is("Changed")(made) || made.sandbox.state !== target;
    });
    expect(wrong.map(describeStep)).toEqual([]);
  });

  it("the history records the event an observation led to, never the observation", () => {
    const recordedAs = {
      pausing: SandboxEvents.Pause,
      resuming: SandboxEvents.Resume,
      failed: SandboxEvents.ProviderMissing,
    } as const;
    const wrong = observedSteps.filter((step) => {
      const made = accepted(step.outcome);
      if (!Transition.$is("Changed")(made)) return false;
      const state = made.sandbox.state;
      if (state !== "pausing" && state !== "resuming" && state !== "failed") return true;
      return !SandboxEvent.$is(recordedAs[state])(made.recordedEvent);
    });
    expect(observedSteps.length).toBeGreaterThan(0);
    expect(wrong.map(describeStep)).toEqual([]);
  });
});
