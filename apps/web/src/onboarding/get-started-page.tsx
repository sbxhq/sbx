import { KeyStatuses, type RepositoryId, SandboxStatuses } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { StepMarker, StepTab } from "@sbx/ui/components/step-marker";
import { Tray, TrayRowText } from "@sbx/ui/components/tray";
import { Text } from "@sbx/ui/components/text";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Suspense, useState } from "react";

import { useGitHubApp } from "../account/use-github-app.ts";
import { useLinkedGitHubAccount } from "../account/use-linked-github-account.ts";
import { useAgentAccounts } from "../agents/use-agent-accounts.ts";
import { usePlanIncludes } from "../billing/use-plan-includes.ts";
import { useConnections } from "../connections/use-connections.ts";
import { githubRepositoriesQuery } from "../repositories/github-repositories-query.ts";
import { useRepositories } from "../repositories/use-repositories.ts";
import { useSandboxes } from "../sandboxes/use-sandboxes.ts";
import { SbxWordmark } from "../shared/sbx-wordmark.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { SplitLayout } from "../shared/split-layout.tsx";
import { SplitAside } from "../shared/split-aside.tsx";
import { ONBOARDING_STEPS, type OnboardingStep } from "./onboarding-steps.ts";
import {
  AgentPrompt,
  CodingAgentsStep,
  GitHubStep,
  RepositoryStep,
  SetupStatus,
} from "./later-steps.ts";
import { sandboxStatusOf } from "../sandboxes/sandbox-status-of.ts";
import { FinishedSetup } from "./finished-setup.tsx";
import { ProviderStep } from "./provider-step.tsx";
import { dismissSetup, startSetup, useSetupRepository } from "./setup-repository.ts";
import { skipGetStarted } from "./skipped-get-started.ts";
import { StepVisual } from "./step-visual.tsx";
import { useStartedToast } from "./use-started-toast.ts";
import { useSlug } from "../organizations/use-slug.ts";

const STEP_TITLES: { readonly [Step in OnboardingStep]: string } = {
  provider: "Connect a provider",
  github: "Connect GitHub",
  repository: "Pick a repository",
  agent: "Give your agent the prompt",
  sandbox: "Follow along",
  "coding-agents": "Connect coding agents",
};

/**
 * Setting up the first sandbox, offered by the welcome and the sidebar, as a split pane: the step on
 * the left, and on the right what it does, as a picture. Each step opens once the one before is
 * done, and the page opens on the first that isn't; Continue on the agent's step starts the Setup
 * guide, which follows the setup on every other page. Finishing with a sandbox says how it is for a
 * moment, and the picture becomes the app.
 */
export function GetStartedPage() {
  const slug = useSlug();
  const navigate = useNavigate();
  const connections = useConnections();
  const repositories = useRepositories();
  const sandboxes = useSandboxes();
  const linkedGitHub = useLinkedGitHubAccount(true);
  const agentAccounts = useAgentAccounts();
  // The App counts as installed once a repository the person reaches names an installation.
  const reachedGitHub = useQuery({
    ...githubRepositoriesQuery(""),
    enabled: Boolean(linkedGitHub.data),
  });
  const githubApp = useGitHubApp();
  const planIncludesAgents = usePlanIncludes("codingAgents");
  // Without sbx's GitHub App there is nothing to connect, and Free has no coding agents, so those
  // steps aren't offered.
  const steps = ONBOARDING_STEPS.filter((each) => {
    if (each.id === "github") return Boolean(githubApp.data);
    if (each.id === "coding-agents") return planIncludesAgents === true;
    return true;
  });
  const setupRepository = useSetupRepository();
  const [chosenId, setChosenId] = useState<RepositoryId | null>(null);
  const [changing, setChanging] = useState(false);
  const [chosenStep, setChosenStep] = useState<OnboardingStep | null>(null);
  const [openedSteps, setOpenedSteps] = useState<ReadonlyArray<OnboardingStep>>([]);
  const [testedSandbox, setTestedSandbox] = useState(false);
  const [finished, setFinished] = useState(false);
  const openStep = (onboardingStep: OnboardingStep) => {
    setChosenStep(onboardingStep);
    setOpenedSteps((earlier) => [...earlier, onboardingStep]);
  };

  const connected = (connections.data ?? []).filter(
    (connection) => connection.keyStatus === KeyStatuses.Accepted,
  );
  const list = repositories.data ?? [];
  let defaultId = setupRepository?.repositoryId;
  if (list.length === 1) defaultId ??= list[0]?.id;
  const picked = list.find((repository) => repository.id === (chosenId ?? defaultId));
  const started =
    picked !== undefined &&
    setupRepository?.repositoryId === picked.id &&
    !setupRepository.dismissed;
  const running = sandboxes.data?.find(
    (sandbox) =>
      sandbox.repositoryId === picked?.id &&
      (sandbox.status === SandboxStatuses.Ready || sandbox.status === SandboxStatuses.Unverified),
  );
  const sandbox = running ?? sandboxes.data?.find((each) => each.repositoryId === picked?.id);
  // It can take minutes, which nobody has to wait out here: the Setup guide says when it is up.
  const starting = sandbox !== undefined && sandboxStatusOf(sandbox, 0).tone === "progress";
  // On the sandbox's own step the page says it already.
  let awaitedSandbox: typeof sandbox;
  if (chosenStep === "coding-agents" && !finished) awaitedSandbox = sandbox;
  useStartedToast(awaitedSandbox, { label: "Test", onClick: () => openStep("sandbox") });
  const done: { readonly [Step in OnboardingStep]: boolean } = {
    provider: connected.length > 0,
    github: reachedGitHub.data?.some((match) => match.installationId !== null) === true,
    repository: picked !== undefined && picked.connectionId !== null && !changing,
    agent: started,
    sandbox: running !== undefined,
    "coding-agents":
      agentAccounts.data?.some((account) => account.keyStatus === KeyStatuses.Accepted) === true,
  };
  const loading = connections.isPending || repositories.isPending || githubApp.isPending;
  // An optional step a later step went past counts as passed.
  const passed = (stepIndex: number) =>
    done[steps[stepIndex]?.id ?? "sandbox"] ||
    (steps[stepIndex]?.optional === true &&
      steps.slice(stepIndex + 1).some((each) => done[each.id]));
  // The page goes no further than the sandbox on its own, so the person sees it running.
  const firstOpen =
    steps.find((each, stepIndex) => each.id === "sandbox" || !passed(stepIndex))?.id ?? "sandbox";
  const step = steps.find((each) => each.id === chosenStep)?.id ?? firstOpen;
  const index = steps.findIndex((each) => each.id === step);
  // A later step can be done already (an agent connected in the settings), but a tick ahead of the
  // person reads as a step they skipped, so it shows once they get there.
  const reachedIndex = Math.max(
    index,
    ...steps.flatMap((each, stepIndex) => {
      if (each.id === firstOpen || openedSteps.includes(each.id)) return [stepIndex];
      return [];
    }),
  );
  const reachable = (stepIndex: number) =>
    steps
      .slice(0, stepIndex)
      // Following along waits on the agent, so it holds up no step after it.
      .every((each) => done[each.id] || each.optional || (each.id === "sandbox" && done.agent));
  const connection = connected.find((each) => each.id === picked?.connectionId) ?? connected[0];

  const enterApp = () => {
    skipGetStarted();
    // The guide would only repeat what the person just finished.
    if (running !== undefined && picked !== undefined) dismissSetup(picked.id);
    void navigate({
      to: "/$slug/sandboxes",
      params: { slug },
      viewTransition: { types: ["enter-app"] },
    });
  };
  const next = () => {
    if (step === "agent" && picked !== undefined) startSetup(picked.id);
    const following = steps[index + 1];
    if (following !== undefined) {
      openStep(following.id);
      return;
    }
    if (running !== undefined || starting) {
      setFinished(true);
      return;
    }
    enterApp();
  };
  let title = STEP_TITLES[step];
  if (step === "sandbox" && running !== undefined) title = "Test your sandbox";
  let nextLabel = "Continue";
  if (step === "github" && !done.github) nextLabel = "Skip";
  if (step === "sandbox" && starting) nextLabel = "Continue meanwhile";
  if (index === steps.length - 1) nextLabel = "Finish";

  const picture = (
    <SplitAside>
      <StepVisual
        step={step}
        finished={finished}
        connection={connection}
        repository={picked}
        sandbox={sandbox}
      />
    </SplitAside>
  );
  if (finished) {
    return (
      <SplitLayout>
        <div className="flex flex-col p-6 md:p-10">
          <header className="flex [&>a]:mb-0">
            <SbxWordmark />
          </header>
          <FinishedSetup starting={running === undefined} onEnterApp={enterApp} />
        </div>
        {picture}
      </SplitLayout>
    );
  }

  return (
    <SplitLayout>
      <div className="flex flex-col gap-10 p-6 md:p-10">
        <header className="flex items-center justify-between gap-3 [&>a]:mb-0">
          <SbxWordmark />
          <Link
            to="/$slug/sandboxes"
            params={{ slug }}
            onClick={skipGetStarted}
            className="ix-link text-sm text-muted-foreground"
          >
            Skip for now
          </Link>
        </header>
        <ol className="flex flex-wrap gap-x-4 gap-y-2" aria-label="Steps">
          {steps.map((each, eachIndex) => (
            <li key={each.id}>
              <StepTab
                disabled={!reachable(eachIndex)}
                aria-current={currentOf(each.id === step)}
                onClick={() => openStep(each.id)}
                aria-label={each.label}
                className="group/step flex items-center gap-2"
              >
                <StepMarker
                  state={markerStateOf(
                    done[each.id] && eachIndex <= reachedIndex,
                    each.id === step,
                  )}
                  number={eachIndex + 1}
                />
                <span className="hidden group-aria-[current=step]/step:inline xl:inline">
                  {each.label}
                </span>
              </StepTab>
            </li>
          ))}
        </ol>
        <div className="grid w-full max-w-xl gap-8">
          {/* oxlint-disable-next-line jsx-a11y/heading-has-content -- a render element: Text puts the title inside */}
          <Text variant="page-title" render={<h1 />}>
            {title}
          </Text>
          {loading && (
            <Tray>
              <SkeletonRows count={3}>
                <TrayRowText title="Loading" />
              </SkeletonRows>
            </Tray>
          )}
          <Suspense>
            {!loading && step === "provider" && (
              <ProviderStep connections={connected} onConnected={() => openStep("provider")} />
            )}
            {!loading && step === "github" && <GitHubStep />}
            {!loading && step === "repository" && (
              <RepositoryStep
                repositories={list}
                connections={connected}
                picked={picked}
                changing={changing}
                onChoose={(repositoryId) => {
                  setChosenId(repositoryId);
                  setChanging(false);
                }}
                onChange={() => setChanging(true)}
              />
            )}
            {!loading && step === "agent" && picked !== undefined && (
              <AgentPrompt repository={picked} />
            )}
            {!loading && step === "coding-agents" && (
              <CodingAgentsStep
                repository={picked}
                finishLabel={nextLabel}
                onBack={() => openStep(steps[index - 1]?.id ?? "provider")}
                onFinish={next}
              />
            )}
            {!loading && step === "sandbox" && picked !== undefined && (
              <SetupStatus
                repositoryId={picked.id}
                test={{ tested: testedSandbox, onTest: () => setTestedSandbox(true) }}
              />
            )}
          </Suspense>
          {step !== "coding-agents" && (
            <div className="flex items-center justify-between gap-3">
              <span>
                {index > 0 && (
                  <Button
                    variant="outline"
                    onClick={() => openStep(steps[index - 1]?.id ?? "provider")}
                  >
                    Back
                  </Button>
                )}
              </span>
              {(done[step] || (step !== "provider" && step !== "repository")) && (
                <Button disabled={loading} onClick={next}>
                  {nextLabel}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
      {picture}
    </SplitLayout>
  );
}

const markerStateOf = (done: boolean, current: boolean) => {
  if (done) return "done";
  if (current) return "current";
  return "next";
};

const currentOf = (current: boolean) => {
  if (current) return "step";
  return undefined;
};
