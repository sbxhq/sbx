const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A day as "12 Mar", in the reader's locale. */
const shortDateFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
});

/** How long ago, short: "just now", "5 min ago", "3 h ago", "yesterday", then the date. */
export const relativeTime = (date: Date, now: number) => {
  const elapsed = now - date.getTime();
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  if (elapsed < 2 * DAY) return "yesterday";
  return shortDateFormat.format(date);
};

/** How long something has lasted: "12 s", "4 min", "2 h 14 min". */
export const duration = (since: Date, now: number) => {
  const elapsed = Math.max(0, now - since.getTime());
  if (elapsed < MINUTE) return `${Math.floor(elapsed / 1000)} s`;
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min`;
  const hours = Math.floor(elapsed / HOUR);
  const minutes = Math.floor((elapsed % HOUR) / MINUTE);
  if (minutes === 0) return `${hours} h`;
  return `${hours} h ${minutes} min`;
};
