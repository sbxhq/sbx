import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

export const useServices = () =>
  useQuery({
    queryKey: ["services"],
    queryFn: ({ signal }) => runApi((client) => client.service.services(), signal),
  });
