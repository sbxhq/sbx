/** How often a page reads again while something on it changes state, so a step shows as it ends. */
export const POLL_WHILE_CHANGING = 2000;

/** How often a page reads again at rest, to pick up what someone, an agent or GitHub started. */
export const POLL_AT_REST = 60_000;
