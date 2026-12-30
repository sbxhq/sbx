import type { RepositoryDetails } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { useConnections } from "../connections/use-connections.ts";
import { RecipeVisual } from "../onboarding/recipe-visual.tsx";
import { SetupStatus } from "../onboarding/setup-status.tsx";
import { SetupSteps } from "../onboarding/setup-steps.tsx";
import { useSlug } from "../organizations/use-slug.ts";
import { VisualPane } from "../shared/visual-pane.tsx";
import { AgentPrompt } from "./agent-prompt.tsx";
import { RunsOn } from "./runs-on.tsx";

type SetupStep = "agent" | "sandbox";

/**
 * Setting up a repository as Get started does, with its pieces: one step at a time, the prompt and
 * then the timeline its agent ticks, beside the recipe they make. Copying the prompt starts
 * following the setup, as Continue does, so the setup outlasts the recipe being saved.
 */
export function RepositorySetup(props: {
  repository: RepositoryDetails;
  followed: boolean;
  /** Whether a sandbox of it is up, which is all the setup is for. */
  running: boolean;
  onFollow: () => void;
  onFinish: () => void;
}) {
  const { repository } = props;
  const slug = useSlug();
  const connections = useConnections();
  const [step, setStep] = useState<SetupStep>(() => {
    if (props.followed) return "sandbox";
    return "agent";
  });
  const [tested, setTested] = useState(false);
  const follow = () => {
    props.onFollow();
    setStep("sandbox");
  };
  // One provider is no choice, and a repository added with it runs there already.
  const choosesProvider =
    connections.data !== undefined &&
    (connections.data.length > 1 || repository.connectionId === null);
  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <div className="grid content-start gap-8">
        <SetupSteps
          steps={[
            { id: "agent", label: "Agent", done: props.followed, reachable: true },
            { id: "sandbox", label: "Sandbox", done: props.running, reachable: props.followed },
          ]}
          current={step}
          onOpen={setStep}
        />
        {step === "agent" && (
          <>
            {choosesProvider && <RunsOn repository={repository} />}
            <AgentPrompt repository={repository} onCopied={props.onFollow} />
            <div className="flex justify-end">
              <Button onClick={follow}>Continue</Button>
            </div>
          </>
        )}
        {step === "sandbox" && (
          <>
            <SetupStatus
              repositoryId={repository.id}
              test={{ tested, onTest: () => setTested(true) }}
            />
            <div className="flex items-center justify-between gap-3">
              <Button variant="outline" onClick={() => setStep("agent")}>
                Back
              </Button>
              {props.running && <Button onClick={props.onFinish}>Finish</Button>}
              {!props.running && (
                // The agent may ask for a secret only the person has.
                <Button
                  variant="ghost"
                  nativeButton={false}
                  render={
                    <Link
                      to="/$slug/repositories/$repositoryId"
                      params={{ slug, repositoryId: repository.id }}
                      search={{ tab: "variables" }}
                    />
                  }
                >
                  Environment variables
                </Button>
              )}
            </div>
          </>
        )}
      </div>
      <div className="hidden h-136 lg:block">
        <VisualPane>
          <RecipeVisual repository={repository} />
        </VisualPane>
      </div>
    </div>
  );
}
