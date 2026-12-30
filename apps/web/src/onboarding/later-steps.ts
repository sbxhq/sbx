import { lazyRouteComponent } from "@tanstack/react-router";

// Get started opens with the provider's step alone, and these load behind it. Code a newer
// deployment replaced reloads the page once.
export const GitHubStep = lazyRouteComponent(() => import("./github-step.tsx"), "GitHubStep");
export const RepositoryStep = lazyRouteComponent(
  () => import("./repository-step.tsx"),
  "RepositoryStep",
);
export const AgentPrompt = lazyRouteComponent(
  () => import("../repositories/agent-prompt.tsx"),
  "AgentPrompt",
);
export const SetupStatus = lazyRouteComponent(() => import("./setup-status.tsx"), "SetupStatus");
export const RecipeViewer = lazyRouteComponent(
  () => import("../repositories/recipe-viewer.tsx"),
  "RecipeViewer",
);
export const CodingAgentsStep = lazyRouteComponent(
  () => import("./coding-agents-step.tsx"),
  "CodingAgentsStep",
);

/** Loaded through the components themselves, so opening a step draws it at once. */
export const preloadLaterSteps = () => {
  void GitHubStep.preload?.();
  void RepositoryStep.preload?.();
  void AgentPrompt.preload?.();
  void SetupStatus.preload?.();
  void RecipeViewer.preload?.();
  void CodingAgentsStep.preload?.();
};
