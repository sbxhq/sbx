const utc = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "UTC",
});

/** When something happened, as the emails say it: "16 December 2026 at 18:55 UTC". */
export const atText = (at: Date) => `${utc.format(at)} UTC`;
