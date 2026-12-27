import { useIsFetching } from "@tanstack/react-query";
import { LoaderCircleIcon } from "lucide-react";
import { useEffect, useState } from "react";

const SHOW_AFTER_MS = 300;
const SHOW_AT_LEAST_MS = 500;
/** How long after a page opens a read still counts as refreshing what it showed from the cache. */
const RETURN_VISIT_MS = 5000;

/**
 * A small spinner while a page you came back to reads its cached data again: after 300 ms, so a
 * quick read never flashes it, then for at least 500 ms. The polls that keep a page current read
 * data that is still fresh, so they run quietly. A first visit shows skeleton rows instead.
 */
export function BackgroundSpinner() {
  const [opening, setOpening] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setOpening(false), RETURN_VISIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const refreshing =
    useIsFetching({ predicate: (query) => query.state.data !== undefined && query.isStale() }) >
      0 && opening;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let delay = SHOW_AT_LEAST_MS;
    if (refreshing) delay = SHOW_AFTER_MS;
    const timer = setTimeout(() => setShown(refreshing), delay);
    return () => clearTimeout(timer);
  }, [refreshing]);
  return (
    <span
      role="status"
      className="ms-auto grid size-5 shrink-0 place-items-center text-muted-foreground transition-opacity duration-200 data-[shown=false]:opacity-0"
      data-shown={shown}
    >
      <LoaderCircleIcon aria-hidden="true" className="size-3.5 animate-spin" />
      <span className="sr-only">{shown && "Updating"}</span>
    </span>
  );
}
