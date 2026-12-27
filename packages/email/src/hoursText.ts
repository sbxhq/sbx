/** How long a link stays valid, as the emails say it: "1 hour", "48 hours". */
export const hoursText = (hours: number) => {
  if (hours === 1) return "1 hour";
  return `${hours} hours`;
};
