import { CatchBoundary, useMatchRoute, useSearch } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { useSlug } from "../organizations/use-slug.ts";
import { openTabOf } from "../repositories/repository-search.ts";
import { useRepositories } from "../repositories/use-repositories.ts";
import { useSetupRepository } from "./setup-repository.ts";

// Every signed-in page draws the guide, and few people are in the middle of a setup, whose recipe
// takes a parser to read.
const GuideButton = lazy(() =>
  import("./guide-button.tsx").then((module) => ({ default: module.GuideButton })),
);

/**
 * Stripe's setup guide: a button in the corner of every signed-in page, its ring filling as the
 * agent finishes each part, that opens the setup's status. It shows once the person pressed
 * Continue on Get started, and leaves once a
 * sandbox ran, or when they dismiss it. Get started and the
 * repository's Set up show the same status in the page, so the button stays out of the way there.
 */
export function SetupGuide() {
  const slug = useSlug();
  const setupRepository = useSetupRepository();
  const repositories = useRepositories();
  const matchRoute = useMatchRoute();
  const onGetStarted = Boolean(matchRoute({ to: "/$slug/get-started", params: { slug } }));
  const { tab } =
    useSearch({ from: "/_signed-in/$slug/repositories/$repositoryId", shouldThrow: false }) ?? {};
  const repository = repositories.data?.find((each) => each.id === setupRepository?.repositoryId);
  if (setupRepository === null || setupRepository.dismissed || repository === undefined)
    return null;
  const onSetup =
    Boolean(
      matchRoute({
        to: "/$slug/repositories/$repositoryId",
        params: { slug, repositoryId: repository.id },
      }),
    ) && openTabOf(tab, repository, true) === "setup";
  if (onGetStarted || onSetup) return null;
  return (
    // Without its code there is no guide, and the page it sits on stays.
    <CatchBoundary getResetKey={() => setupRepository.repositoryId} errorComponent={() => null}>
      <Suspense>
        <GuideButton repositoryId={setupRepository.repositoryId} />
      </Suspense>
    </CatchBoundary>
  );
}
