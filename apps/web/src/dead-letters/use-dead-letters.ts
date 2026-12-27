import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

/**
 * The organization's dead letters; refreshes every two seconds while a retry runs, and every
 * minute otherwise so one parked while the page is open shows up.
 */
export const deadLettersQuery = queryOptions({
  queryKey: ["dead-letters"],
  queryFn: ({ signal }) => runApi((client) => client.deadLetter.list(), signal),
  refetchInterval: (query) => {
    const anyRetrying = query.state.data?.some((deadLetter) => deadLetter.retrying);
    if (anyRetrying === true) return 2000;
    return 60_000;
  },
});

export const useDeadLetters = () => useQuery(deadLettersQuery);
