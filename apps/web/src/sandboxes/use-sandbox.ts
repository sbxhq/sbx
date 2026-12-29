import { isTransientSandboxState, type SandboxId, SandboxStatuses } from "@sbx/contract";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { runApi } from "../shared/run-api.ts";
import { keepUnchanged } from "../shared/keep-unchanged.ts";
import { POLL_AT_REST, POLL_WHILE_CHANGING } from "../shared/polling.ts";
import { sandboxesQuery } from "./use-sandboxes.ts";

/** One sandbox, every two seconds while it changes state or its app starts. */
export const sandboxQuery = (sandboxId: SandboxId) =>
  queryOptions({
    queryKey: ["sandboxes", sandboxId],
    queryFn: ({ signal }) =>
      runApi((client) => client.sandbox.get({ params: { sandboxId } }), signal),
    structuralSharing: keepUnchanged,
    refetchInterval: (query) => {
      const sandbox = query.state.data;
      if (sandbox === undefined) return POLL_AT_REST;
      if (isTransientSandboxState(sandbox.state)) return POLL_WHILE_CHANGING;
      if (sandbox.status === SandboxStatuses.Starting) return POLL_WHILE_CHANGING;
      return POLL_AT_REST;
    },
  });

/** Opened from a list, it shows the list's row while reading its own. */
export const useSandbox = (sandboxId: SandboxId) => {
  const queryClient = useQueryClient();
  return useQuery({
    ...sandboxQuery(sandboxId),
    placeholderData: () =>
      queryClient
        .getQueryData(sandboxesQuery.queryKey)
        ?.find((sandbox) => sandbox.id === sandboxId),
  });
};

/** What happened to it, oldest first as sbx stores it. */
export const sandboxHistoryQuery = (sandboxId: SandboxId) =>
  queryOptions({
    queryKey: ["sandboxes", sandboxId, "history"],
    queryFn: ({ signal }) =>
      runApi((client) => client.sandbox.history({ params: { sandboxId } }), signal),
  });

/** Read again while the sandbox changes state, and once more when it stops, for its last step. */
export const useSandboxHistory = (sandboxId: SandboxId, changing: boolean) => {
  const history = useQuery({
    ...sandboxHistoryQuery(sandboxId),
    refetchInterval: () => {
      if (changing) return POLL_WHILE_CHANGING;
      return false;
    },
  });
  const { refetch } = history;
  const wasChanging = useRef(changing);
  useEffect(() => {
    if (wasChanging.current && !changing) void refetch();
    wasChanging.current = changing;
  }, [changing, refetch]);
  return history;
};
