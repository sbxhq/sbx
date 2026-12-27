import type * as React from "react";
import { useRef, useState } from "react";

const indexFor = (key: string, index: number, count: number) => {
  if (key === "ArrowUp") return Math.max(index - 1, 0);
  if (key === "ArrowDown") return Math.min(index + 1, count - 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return undefined;
};

/**
 * One Tab stop for a list of link rows: arrows, Home and End move between them, and the focused
 * row's ⋯ is the next Tab stop. Spread `rowLink(index)` on each link and pass `tabIndexOf(index)`
 * to its menu.
 */
export const useRovingFocus = (count: number) => {
  const [active, setActive] = useState(0);
  const links = useRef<Array<HTMLAnchorElement | null>>([]);
  const current = Math.min(active, Math.max(count - 1, 0));
  const tabIndexOf = (index: number) => {
    if (index === current) return 0;
    return -1;
  };
  const rowLink = (index: number) => ({
    ref: (element: HTMLAnchorElement | null) => {
      links.current[index] = element;
    },
    tabIndex: tabIndexOf(index),
    onFocus: () => setActive(index),
    onKeyDown: (event: React.KeyboardEvent<HTMLAnchorElement>) => {
      const next = indexFor(event.key, index, count);
      if (next === undefined) return;
      event.preventDefault();
      setActive(next);
      links.current[next]?.focus();
    },
  });
  return { rowLink, tabIndexOf };
};
