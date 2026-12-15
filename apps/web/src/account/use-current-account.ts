import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

export const useCurrentAccount = () =>
  useQuery({
    queryKey: ["me"],
    queryFn: ({ signal }) => runApi((client) => client.account.me(), signal),
  });
