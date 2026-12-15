import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

/** The organization's repositories, oldest first. */
export const useRepositories = () =>
  useQuery({
    queryKey: ["repositories"],
    queryFn: ({ signal }) => runApi((client) => client.repository.list(), signal),
  });
