const KEPT_ERRORS = 10;

const errors: Array<string> = [];

/** Kept for a feedback note, so a report of "it broke" comes with what broke. */
export const recordError = (description: string) => {
  errors.push(`${new Date().toISOString()} ${description.slice(0, 300)}`);
  if (errors.length > KEPT_ERRORS) errors.shift();
};

export const recentErrors = () => errors.join("\n");

export const watchErrors = () => {
  window.addEventListener("error", (event) => recordError(`error: ${event.message}`));
  window.addEventListener("unhandledrejection", (event) =>
    recordError(`unhandled rejection: ${String(event.reason)}`),
  );
  const consoleError = console.error.bind(console);
  // Logs first, and never throws: some values have no string form (`Object.create(null)`).
  console.error = (...args) => {
    consoleError(...args);
    try {
      recordError(`console.error: ${args.map((arg) => String(arg)).join(" ")}`);
    } catch {
      recordError("console.error: (a value with no string form)");
    }
  };
};
