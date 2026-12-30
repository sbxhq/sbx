import {
  ConnectionId,
  OrganizationId,
  RepositoryId,
  SandboxId,
  type SandboxState,
  UserId,
} from "@sbx/contract";
import type { StoredSandbox } from "@sbx/server/database/schema";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * What the access oracles share: ids that stay the same from run to run, a sandbox's row, Better
 * Auth's verifications that nothing here reaches, and a program's exit as data. It registers no
 * tests.
 */

const BASE32 = "0123456789abcdefghjkmnpqrstvwxyz";

/** A TypeID suffix for a small number: a fixed time part, the number in the last characters. */
const suffixOf = (number: number) => {
  let digits = "";
  let rest = number;
  for (let index = 0; index < 7; index += 1) {
    digits = `${BASE32[rest % 32] ?? "0"}${digits}`;
    rest = Math.floor(rest / 32);
  }
  return `01h455vb4pex5vsknk0${digits}`;
};

export const userIdOf = (number: number) => Schema.decodeSync(UserId)(`user_${suffixOf(number)}`);
export const sandboxIdOf = (number: number) =>
  Schema.decodeSync(SandboxId)(`sandbox_${suffixOf(number)}`);
export const organizationIdOf = (number: number) =>
  Schema.decodeSync(OrganizationId)(`organization_${suffixOf(number)}`);
export const connectionIdOf = (number: number) =>
  Schema.decodeSync(ConnectionId)(`connection_${suffixOf(number)}`);
export const repositoryIdOf = (number: number) =>
  Schema.decodeSync(RepositoryId)(`repository_${suffixOf(number)}`);

/** A sandbox's row as the database stores it, with what the oracles vary given. */
export const storedSandboxOf = (sandbox: {
  readonly id: SandboxId;
  readonly organizationId: OrganizationId;
  readonly createdByUserId: UserId | null;
  readonly state: SandboxState;
  readonly externalId: string | null;
  readonly pullRequestNumber?: number | null;
  readonly pullRequestHead?: string | null;
}): StoredSandbox => ({
  repositoryId: repositoryIdOf(1),
  connectionId: connectionIdOf(1),
  branch: "main",
  stateDetail: null,
  applicationState: null,
  applicationDetail: null,
  startStep: null,
  startStepAt: null,
  startCopiedPercent: null,
  operationId: null,
  revision: 1,
  lastActiveAt: null,
  name: "main-dec30-1810",
  sshHost: "web-main-dec30-1810.sbx",
  idleTimeoutMinutes: 30,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  pullRequestNumber: null,
  pullRequestHead: null,
  ...sandbox,
});

const unused = () => Effect.die(new Error("The oracle's history never reaches this."));

/** Better Auth's verifications, which `Layer.mock` can't leave out since they are not Effects. */
export const unusedVerifications = {
  reserve: unused,
  create: unused,
  find: unused,
  consume: unused,
  delete: unused,
};

/** How a program ended, as data the oracles observe: its value, its failure's tag, or a defect. */
export type Ending<A> =
  | { readonly kind: "succeeded"; readonly value: A }
  | { readonly kind: "failed"; readonly tag: string; readonly message: string }
  | { readonly kind: "died"; readonly defect: string };

/**
 * Runs a program on its services with no logs, and gives how it ended; nothing it does escapes as
 * a rejection.
 */
export const endingOf = async <A, E extends { readonly _tag: string; readonly message: string }, R>(
  program: Effect.Effect<A, E, R>,
  services: Layer.Layer<R>,
): Promise<Ending<A>> => {
  const exit = await Effect.runPromiseExit(
    program.pipe(Effect.provide(Layer.mergeAll(services, Logger.layer([])))),
  );
  if (Exit.isSuccess(exit)) return { kind: "succeeded", value: exit.value };
  const failure = Cause.findErrorOption(exit.cause);
  if (Option.isSome(failure)) {
    return { kind: "failed", tag: failure.value._tag, message: failure.value.message };
  }
  return { kind: "died", defect: Cause.pretty(exit.cause) };
};

/**
 * Loads an owned module inside a history, so a module that fails to load is a crash the check
 * rejects, not a test file that never ran.
 */
export const loadOwned = async <Module>(
  load: () => Promise<Module>,
): Promise<Module | { readonly crashed: string }> => {
  try {
    return await load();
  } catch (error) {
    return { crashed: String(error) };
  }
};
