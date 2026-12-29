/** How often a page reads again while something on it changes state, so a step shows as it ends. */
export const POLL_WHILE_CHANGING = 2000;

/** How often a page reads again at rest, to pick up what someone, an agent or GitHub started. */
export const POLL_AT_REST = 60_000;

/** How often the plan is read again while a new person waits for their trial, which takes seconds. */
export const POLL_FOR_TRIAL = 1000;
