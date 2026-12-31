import { RepositoryId } from "@sbx/contract";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";

const SetupRepository = Schema.fromJsonString(
  Schema.Struct({ repositoryId: RepositoryId, dismissed: Schema.Boolean }),
);
type SetupRepository = typeof SetupRepository.Type;

const storageKey = "sbx-setup";
const listeners = new Set<() => void>();

const read = (): string | null => {
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return null;
  }
};

const write = (setupRepository: SetupRepository) => {
  try {
    localStorage.setItem(storageKey, Schema.encodeSync(SetupRepository)(setupRepository));
  } catch {
    return;
  }
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
};

const decode = Schema.decodeUnknownOption(SetupRepository);

/**
 * The repository whose setup the person started with Continue, kept in this browser: the Setup
 * guide follows it on every page until it is dismissed. A repository of another organization
 * isn't in the list the guide reads, so switching teams hides it.
 */
export const useSetupRepository = () => {
  const storedRepository = useSyncExternalStore(subscribe, read);
  if (storedRepository === null) return null;
  return Option.getOrNull(decode(storedRepository));
};

/** Whether this browser follows the repository's setup, outside a component. */
export const isSetupFollowed = (repositoryId: RepositoryId) => {
  const setupRepository = Option.getOrNull(decode(read()));
  return setupRepository?.repositoryId === repositoryId && !setupRepository.dismissed;
};

export const startSetup = (repositoryId: RepositoryId) => write({ repositoryId, dismissed: false });

export const dismissSetup = (repositoryId: RepositoryId) =>
  write({ repositoryId, dismissed: true });
