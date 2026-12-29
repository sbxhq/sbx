/**
 * Get started's steps, in order: where sandboxes run, GitHub (optional: private repositories and
 * pull requests), what they run, who sets it up, the result, and coding agents (optional, on
 * a plan that has them: their sessions run in sbx).
 */
export const ONBOARDING_STEPS = [
  { id: "provider", label: "Provider", optional: false },
  { id: "github", label: "GitHub", optional: true },
  { id: "repository", label: "Repository", optional: false },
  { id: "agent", label: "Agent", optional: false },
  { id: "sandbox", label: "Sandbox", optional: false },
  { id: "coding-agents", label: "Coding agents", optional: true },
] as const;

export type OnboardingStep = (typeof ONBOARDING_STEPS)[number]["id"];
