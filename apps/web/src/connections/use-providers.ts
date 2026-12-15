import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

/** The providers this server offers. */
export const useProviders = () =>
  useQuery({
    queryKey: ["providers"],
    queryFn: ({ signal }) => runApi((client) => client.connection.providers(), signal),
  });
