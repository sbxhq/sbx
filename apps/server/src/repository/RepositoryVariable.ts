import {
  type ImportRepositoryVariables,
  newId,
  type OrganizationId,
  REPOSITORY_VARIABLE_LIMIT,
  type RepositoryId,
  RepositoryNotFound,
  RepositoryVariableId,
  RepositoryVariableLimitReached,
  RepositoryVariableNotFound,
  type RepositoryVariableType,
  RepositoryVariableTypes,
  type SandboxId,
  type SetRepositoryVariable,
  type UserId,
} from "@sbx/contract";
import { and, asc, eq, sql } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { Database } from "../database/Database.ts";
import { sandboxes } from "../sandbox/schema.ts";
import { organizationSecretPath, SecretName } from "../secret/fields.ts";
import { SecretStore } from "../secret/SecretStore.ts";
import { repositories, repositoryVariables } from "./schema.ts";

const valueSecretOf = (
  organizationId: OrganizationId,
  repositoryVariableId: RepositoryVariableId,
) => [organizationSecretPath(organizationId), SecretName.make(repositoryVariableId)] as const;

type NewVariable = {
  readonly name: string;
  readonly value: Redacted.Redacted;
};

export class RepositoryVariable extends Context.Service<RepositoryVariable>()(
  "@sbx/server/repository/RepositoryVariable",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const secretStore = yield* SecretStore;

      const variableColumns = {
        id: repositoryVariables.id,
        name: repositoryVariables.name,
        type: repositoryVariables.type,
        updatedByUserId: repositoryVariables.updatedByUserId,
        updatedAt: repositoryVariables.updatedAt,
      };

      const requireRepository = Effect.fnUntraced(function* (
        organizationId: OrganizationId,
        repositoryId: RepositoryId,
      ) {
        const [organizationRepository] = yield* database
          .select({ id: repositories.id })
          .from(repositories)
          .where(
            and(eq(repositories.id, repositoryId), eq(repositories.organizationId, organizationId)),
          )
          .pipe(Effect.orDie);
        if (organizationRepository === undefined)
          return yield* new RepositoryNotFound({ message: "There is no such repository." });
      });

      const list = Effect.fn("RepositoryVariable.list")(function* (
        organizationId: OrganizationId,
        repositoryId: RepositoryId,
      ) {
        yield* requireRepository(organizationId, repositoryId);
        const savedVariables = yield* database
          .select(variableColumns)
          .from(repositoryVariables)
          .where(eq(repositoryVariables.repositoryId, repositoryId))
          .orderBy(asc(repositoryVariables.name))
          .pipe(Effect.orDie);
        if (savedVariables.length === 0) return [];
        const storedNames = yield* secretStore
          .listNames(organizationSecretPath(organizationId))
          .pipe(Effect.orDie);
        return yield* Effect.forEach(
          savedVariables,
          Effect.fnUntraced(function* (savedVariable) {
            const valueMissing = !storedNames.includes(SecretName.make(savedVariable.id));
            if (savedVariable.type === RepositoryVariableTypes.Secret || valueMissing) {
              return { ...savedVariable, value: null, valueMissing };
            }
            const storedValue = yield* secretStore
              .get(...valueSecretOf(organizationId, savedVariable.id))
              .pipe(Effect.orDie);
            return {
              ...savedVariable,
              value: Option.getOrNull(Option.map(storedValue, Redacted.value)),
              valueMissing: Option.isNone(storedValue),
            };
          }),
          { concurrency: 5 },
        );
      });

      /**
       * Adds or replaces each row, under the repository's lock so two writers can't pass the limit
       * together; a replacement keeps its id, so its secret value keeps its name.
       */
      const saveVariables = Effect.fnUntraced(function* (
        organizationId: OrganizationId,
        userId: UserId,
        repositoryId: RepositoryId,
        newVariables: ReadonlyArray<NewVariable>,
        repositoryVariableType: RepositoryVariableType,
      ) {
        return yield* database
          .transaction(
            Effect.fnUntraced(function* (transaction) {
              const [lockedRepository] = yield* transaction
                .select({ id: repositories.id })
                .from(repositories)
                .where(
                  and(
                    eq(repositories.id, repositoryId),
                    eq(repositories.organizationId, organizationId),
                  ),
                )
                .for("update");
              if (lockedRepository === undefined)
                return yield* new RepositoryNotFound({ message: "There is no such repository." });
              const existingVariables = yield* transaction
                .select({ name: repositoryVariables.name })
                .from(repositoryVariables)
                .where(eq(repositoryVariables.repositoryId, repositoryId));
              const existingNames = new Set(existingVariables.map(({ name }) => name));
              const addedCount = newVariables.filter(({ name }) => !existingNames.has(name)).length;
              if (existingNames.size + addedCount > REPOSITORY_VARIABLE_LIMIT) {
                return yield* new RepositoryVariableLimitReached({
                  message: `A repository can have at most ${REPOSITORY_VARIABLE_LIMIT} environment variables.`,
                });
              }
              const newRepositoryVariables = yield* Effect.forEach(newVariables, (newVariable) =>
                Schema.decodeEffect(RepositoryVariableId)(newId("repository_variable")).pipe(
                  Effect.orDie,
                  Effect.map((repositoryVariableId) => ({
                    id: repositoryVariableId,
                    organizationId,
                    repositoryId,
                    name: newVariable.name,
                    type: repositoryVariableType,
                    updatedByUserId: userId,
                  })),
                ),
              );
              return yield* transaction
                .insert(repositoryVariables)
                .values(newRepositoryVariables)
                .onConflictDoUpdate({
                  target: [repositoryVariables.repositoryId, repositoryVariables.name],
                  set: {
                    type: sql`excluded.type`,
                    updatedByUserId: sql`excluded.updated_by_user_id`,
                    updatedAt: sql`now()`,
                  },
                })
                .returning(variableColumns);
            }),
          )
          .pipe(Effect.catchTag(["EffectDrizzleQueryError", "SqlError"], Effect.die));
      });

      /** The row before the value, as for keys: a row whose value didn't get stored shows as missing. */
      const writeValues = Effect.fnUntraced(function* <
        Written extends {
          readonly id: RepositoryVariableId;
          readonly name: string;
          readonly type: RepositoryVariableType;
        },
      >(
        organizationId: OrganizationId,
        writtenVariables: ReadonlyArray<Written>,
        newVariables: ReadonlyArray<NewVariable>,
      ) {
        return yield* Effect.forEach(
          writtenVariables,
          Effect.fnUntraced(function* (writtenVariable) {
            const newVariable = newVariables.find(({ name }) => name === writtenVariable.name);
            if (newVariable === undefined) {
              return yield* Effect.die(new Error(`No value for ${writtenVariable.name}`));
            }
            yield* secretStore.put(
              ...valueSecretOf(organizationId, writtenVariable.id),
              newVariable.value,
            );
            let value: string | null = null;
            if (writtenVariable.type === RepositoryVariableTypes.Config) {
              value = Redacted.value(newVariable.value);
            }
            return { ...writtenVariable, value, valueMissing: false };
          }),
          { concurrency: 5 },
        ).pipe(Effect.orDie);
      });

      const set = Effect.fn("RepositoryVariable.set")(function* (
        organizationId: OrganizationId,
        userId: UserId,
        repositoryId: RepositoryId,
        name: string,
        setRepositoryVariable: SetRepositoryVariable,
      ) {
        const newVariables = [{ name, value: setRepositoryVariable.value }];
        const { type } = setRepositoryVariable;
        const writtenVariables = yield* saveVariables(
          organizationId,
          userId,
          repositoryId,
          newVariables,
          type,
        );
        const [savedVariable] = yield* writeValues(organizationId, writtenVariables, newVariables);
        if (savedVariable === undefined) {
          return yield* Effect.die(new Error("Saving the variable returned no row"));
        }
        return savedVariable;
      });

      const importVariables = Effect.fn("RepositoryVariable.importVariables")(function* (
        organizationId: OrganizationId,
        userId: UserId,
        repositoryId: RepositoryId,
        importRepositoryVariables: ImportRepositoryVariables,
      ) {
        const { variables: newVariables, type } = importRepositoryVariables;
        const writtenVariables = yield* saveVariables(
          organizationId,
          userId,
          repositoryId,
          newVariables,
          type,
        );
        return yield* writeValues(organizationId, writtenVariables, newVariables);
      });

      const remove = Effect.fn("RepositoryVariable.remove")(function* (
        organizationId: OrganizationId,
        repositoryId: RepositoryId,
        name: string,
      ) {
        yield* requireRepository(organizationId, repositoryId);
        const [namedVariable] = yield* database
          .select({ id: repositoryVariables.id })
          .from(repositoryVariables)
          .where(
            and(
              eq(repositoryVariables.repositoryId, repositoryId),
              eq(repositoryVariables.name, name),
            ),
          )
          .pipe(Effect.orDie);
        if (namedVariable === undefined) {
          return yield* new RepositoryVariableNotFound({
            message: `There is no environment variable ${name}.`,
          });
        }
        // The value before the row, for the same reason the row is written first.
        yield* secretStore
          .delete(...valueSecretOf(organizationId, namedVariable.id))
          .pipe(Effect.orDie);
        yield* database
          .delete(repositoryVariables)
          .where(eq(repositoryVariables.id, namedVariable.id))
          .pipe(Effect.orDie);
      });

      /** For a removed repository, whose rows went with it. */
      const deleteValues = Effect.fn("RepositoryVariable.deleteValues")(function* (
        organizationId: OrganizationId,
        repositoryVariableIds: ReadonlyArray<RepositoryVariableId>,
      ) {
        yield* Effect.forEach(
          repositoryVariableIds,
          (repositoryVariableId) =>
            secretStore.delete(...valueSecretOf(organizationId, repositoryVariableId)),
          { concurrency: 5, discard: true },
        ).pipe(Effect.orDie);
      });

      /**
       * The env the sandbox's repository adds to its app's commands, read when they run and never
       * journaled; one whose value is missing is left out. `secrets` are the values command output
       * is redacted of.
       */
      const envOf = Effect.fn("RepositoryVariable.envOf")(function* (sandboxId: SandboxId) {
        const sandboxVariables = yield* database
          .select({
            id: repositoryVariables.id,
            organizationId: repositoryVariables.organizationId,
            name: repositoryVariables.name,
            type: repositoryVariables.type,
          })
          .from(repositoryVariables)
          .innerJoin(sandboxes, eq(sandboxes.repositoryId, repositoryVariables.repositoryId))
          .where(eq(sandboxes.id, sandboxId));

        const values = yield* Effect.forEach(
          sandboxVariables,
          (sandboxVariable) =>
            secretStore
              .get(...valueSecretOf(sandboxVariable.organizationId, sandboxVariable.id))
              .pipe(
                Effect.map((storedSecret: Option.Option<Redacted.Redacted>) =>
                  Option.map(storedSecret, Redacted.value),
                ),
              ),
          { concurrency: 5 },
        );
        const env: Record<string, string> = {};
        const secrets: Array<Redacted.Redacted> = [];
        for (const [index, sandboxVariable] of sandboxVariables.entries()) {
          const value = values[index];
          if (value === undefined || Option.isNone(value)) continue;
          env[sandboxVariable.name] = value.value;
          if (sandboxVariable.type === RepositoryVariableTypes.Secret) {
            secrets.push(Redacted.make(value.value));
          }
        }
        return { env, secrets };
      }, Effect.orDie);

      return { list, set, importVariables, remove, deleteValues, envOf };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Database.layer),
    Layer.provide(SecretStore.layer),
  );
}
