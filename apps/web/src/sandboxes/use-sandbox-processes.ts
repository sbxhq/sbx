import {
  ProcessesNotYours,
  ProcessesUnavailable,
  type SandboxId,
  type SandboxState,
} from "@sbx/contract";
import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

/** How often a running sandbox's processes are read again, for a restart or an exit. */
const POLL_PROCESSES = 5000;

/**
 * A sandbox's processes, read again every five seconds while they answer and once whenever the
 * sandbox changes state. An answer that it has none is asked again every five seconds as a retry,
 * which keeps that answer on screen between tries: process-compose may not be up yet just after a
 * start, or one read may time out. Only someone it doesn't let in stops asking. Reading them wakes
 * nothing, so a paused sandbox answers why at once.
 */
const sandboxProcessesQuery = (sandboxId: SandboxId, sandboxState: SandboxState) =>
  queryOptions({
    queryKey: ["sandboxes", sandboxId, "processes", sandboxState],
    queryFn: ({ signal }) =>
      runApi((client) => client.process.list({ params: { sandboxId } }), signal),
    refetchInterval: (query) => {
      if (query.state.status === "success") return POLL_PROCESSES;
      return false;
    },
    retry: (failureCount, error) => {
      if (error instanceof ProcessesNotYours) return false;
      return error instanceof ProcessesUnavailable || failureCount < 3;
    },
    retryDelay: (failureCount, error) => {
      if (error instanceof ProcessesUnavailable) return POLL_PROCESSES;
      return Math.min(1000 * 2 ** failureCount, 30_000);
    },
  });

export const useSandboxProcesses = (sandboxId: SandboxId, sandboxState: SandboxState) =>
  useQuery(sandboxProcessesQuery(sandboxId, sandboxState));
