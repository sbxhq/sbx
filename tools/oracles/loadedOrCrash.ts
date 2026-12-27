/**
 * Loads the production modules a preview oracle drives, inside the history: a change that breaks
 * loading one is then an observation the check rejects, not a file that fails to start. It
 * registers no tests.
 */
export const loadedOrCrash = async <Modules>(load: () => Promise<Modules>) => {
  try {
    return { modules: await load() };
  } catch (error) {
    return { crashed: String(error) };
  }
};
