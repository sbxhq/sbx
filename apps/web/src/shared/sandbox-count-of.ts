/** How many sandboxes, in words: "No sandboxes", "1 sandbox", "3 sandboxes". */
export const sandboxCountOf = (count: number) => {
  if (count === 0) return "No sandboxes";
  if (count === 1) return "1 sandbox";
  return `${count} sandboxes`;
};
