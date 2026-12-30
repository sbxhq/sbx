/**
 * Goes to a page outside sbx, and settles only when the browser's Back shows this one again as it
 * was left, so a button that waits for it is busy until then and works again after.
 */
export const leaveFor = (url: string) =>
  new Promise<void>((resolve) => {
    window.addEventListener("pageshow", () => resolve(), { once: true });
    window.location.assign(url);
  });
