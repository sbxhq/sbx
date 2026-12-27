import { WebhookStatuses } from "@sbx/contract";
import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

/** Refreshes every two seconds while a webhook is turning on or off. */
export const webhooksQuery = queryOptions({
  queryKey: ["webhooks"],
  queryFn: ({ signal }) => runApi((client) => client.webhook.listWebhooks(), signal),
  refetchInterval: (query) => {
    const anyInFlight = query.state.data?.some(
      (webhook) =>
        webhook.status === WebhookStatuses.Registering ||
        webhook.status === WebhookStatuses.Removing,
    );
    if (anyInFlight === true) return 2000;
    return false;
  },
});

export const useWebhooks = () => useQuery(webhooksQuery);
