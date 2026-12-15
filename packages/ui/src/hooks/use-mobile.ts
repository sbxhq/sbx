import * as React from "react";

const MOBILE_QUERY = "(max-width: 767px)";

const subscribe = (onChange: () => void) => {
  const query = window.matchMedia(MOBILE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

const isMobileNow = () => window.matchMedia(MOBILE_QUERY).matches;

export function useIsMobile() {
  return React.useSyncExternalStore(subscribe, isMobileNow, () => false);
}
