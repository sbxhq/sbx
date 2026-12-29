import {
  KeyStatuses,
  type RepositoryId,
  recipeServiceLocations,
  type SandboxDetails,
  SandboxStatuses,
} from "@sbx/contract";
import { useQuery } from "@tanstack/react-query";

import { apiKeysQuery } from "../account/use-api-keys.ts";
import { recipeQuery } from "../repositories/use-recipe.ts";
import { repositoryQuery } from "../repositories/use-repository.ts";
import { sandboxesQuery } from "../sandboxes/use-sandboxes.ts";
import { POLL_AT_REST } from "../shared/polling.ts";
import { serviceAccountsQuery } from "../services/use-service-accounts.ts";
import { useServices } from "../services/use-services.ts";

/** While the agent works, what it changes shows within this long. */
const FOLLOW_AGENT = 5000;

export type SetupPartId = "sign-in" | "recipe" | "services" | "sandbox";

const runs = (sandboxDetails: SandboxDetails) =>
  sandboxDetails.status === SandboxStatuses.Ready ||
  sandboxDetails.status === SandboxStatuses.Unverified;

/**
 * How far the setup of one repository is, as the four things the person's agent does in order:
 * sign in, save the recipe, have the services it names connected, start a sandbox. Everything reads
 * again every few seconds until the sandbox runs, since the agent is the one changing it, and also
 * after that while its parts are `shown`: the agent may still change the recipe, such as adding a
 * service.
 */
export const useSetupProgress = (repositoryId: RepositoryId, shown: boolean) => {
  // The list reads at the agent's pace until this repository has a running sandbox, so the one the
  // agent starts shows within seconds.
  const sandboxes = useQuery({
    ...sandboxesQuery,
    refetchInterval: (query) => {
      const ownRuns = query.state.data?.some(
        (sandbox) => sandbox.repositoryId === repositoryId && runs(sandbox),
      );
      if (ownRuns === true) return POLL_AT_REST;
      return FOLLOW_AGENT;
    },
  });
  const own = sandboxes.data?.filter((sandbox) => sandbox.repositoryId === repositoryId) ?? [];
  const running = own.find(runs);
  let refetchInterval = POLL_AT_REST;
  if (shown || running === undefined) refetchInterval = FOLLOW_AGENT;
  const repository = useQuery({ ...repositoryQuery(repositoryId), refetchInterval });
  const recipeSaved = repository.data !== undefined && repository.data.recipeSavedAt !== null;
  const recipe = useQuery({ ...recipeQuery(repositoryId), enabled: recipeSaved, refetchInterval });
  const serviceAccounts = useQuery({ ...serviceAccountsQuery, refetchInterval });
  const apiKeys = useQuery({ ...apiKeysQuery, refetchInterval });
  const services = useServices();

  // Until the saved recipe, the services and their accounts are read, the services part is unknown,
  // not done. Once read it stays known through a failed poll, which would close a key half typed.
  const servicesKnown =
    recipeSaved &&
    recipe.data !== undefined &&
    services.data !== undefined &&
    serviceAccounts.data !== undefined;
  let named: ReturnType<typeof recipeServiceLocations> = [];
  if (recipeSaved) named = recipeServiceLocations(recipe.data?.sbxYaml ?? "");
  // Two resources of one service share its account, so each service is connected once.
  const neededServices = (services.data ?? [])
    .filter((service) => named.some(({ serviceId }) => serviceId === service.id))
    .map((service) => ({
      service,
      serviceAccount:
        serviceAccounts.data?.find((account) => account.serviceId === service.id) ?? null,
    }));
  const serviceName = (serviceId: string) =>
    services.data?.find((service) => service.id === serviceId)?.name ?? serviceId;
  const [newest] = own.toSorted(
    (left, right) => right.createdAt.getTime() - left.createdAt.getTime(),
  );
  const sandbox = running ?? newest;

  const signedIn = (apiKeys.data?.apiKeys.length ?? 0) > 0;
  const servicesDone =
    servicesKnown &&
    neededServices.every(
      ({ serviceAccount }) => serviceAccount?.keyStatus === KeyStatuses.Accepted,
    );
  let servicesDetail = "None in the recipe";
  if (named.length > 0) {
    servicesDetail = named.map(({ serviceId }) => serviceName(serviceId)).join(", ");
  }

  const parts: ReadonlyArray<{ id: SetupPartId; title: string; done: boolean; detail?: string }> = [
    { id: "sign-in", title: "Sign in", done: signedIn },
    { id: "recipe", title: "Recipe", done: recipeSaved },
    { id: "services", title: "Services", done: servicesDone, detail: servicesDetail },
    { id: "sandbox", title: "Sandbox", done: running !== undefined },
  ];
  return {
    repository: repository.data,
    recipeSaved,
    parts,
    done: parts.filter((part) => part.done).length,
    neededServices,
    sandbox,
    signedIn,
    signInKnown: apiKeys.isSuccess,
    loading: repository.isPending || sandboxes.isPending || (recipeSaved && !servicesKnown),
  };
};
