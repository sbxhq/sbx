import { Button } from "@sbx/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sbx/ui/components/dialog";
import { FillingBar } from "@sbx/ui/components/filling-bar";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { useAllows } from "../account/use-allows.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { useWaitsForTrial } from "../billing/use-waits-for-trial.ts";
import { useSlug } from "../organizations/use-slug.ts";
import { useRepositories } from "../repositories/use-repositories.ts";
import { useSandboxes } from "../sandboxes/use-sandboxes.ts";
import { skipGetStarted, skippedGetStarted } from "./skipped-get-started.ts";

/**
 * Leads into Get started from an empty Sandboxes, once per organization, for who may connect a
 * provider: a new person in their own, and whoever made a team in it. A new person meets it on any
 * page while their trial starts, and can't close it then. Either answer, or closing it, is
 * remembered, and Get started stays a button on the page and in the sidebar.
 */
export function WelcomeDialog() {
  const slug = useSlug();
  const matchRoute = useMatchRoute();
  const waitsForTrial = useWaitsForTrial();
  const organization = useCurrentAccount().data?.currentOrganization;
  const setsUp = useAllows("manageConnections");
  const sandboxes = useSandboxes();
  const repositories = useRepositories();
  const [answered, setAnswered] = useState(() => skippedGetStarted());
  const isNew =
    setsUp.allowed &&
    organization?.onboardedAt === null &&
    sandboxes.data?.length === 0 &&
    repositories.data?.length === 0 &&
    Boolean(matchRoute({ to: "/$slug/sandboxes", params: { slug } }));
  let title = "Welcome to sbx";
  if (organization?.personal === false) title = `Welcome to ${organization.name}`;
  // Neither changes when they answer, so the dialog keeps what it shows while it fades out.
  const settingUp = waitsForTrial || !isNew;
  const answer = () => {
    if (settingUp) return;
    skipGetStarted();
    setAnswered(true);
  };
  return (
    <Dialog open={waitsForTrial || (isNew && !answered)} onOpenChange={answer}>
      <DialogContent showCloseButton={!settingUp}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription role="status">
            {settingUp && "Setting up your account"}
            {!settingUp && "Set up your first sandbox in a few steps."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          {settingUp && (
            // As tall as the buttons that follow, so the dialog keeps its size.
            <div className="grid h-18 w-full items-center sm:h-8">
              <FillingBar />
            </div>
          )}
          {!settingUp && <WelcomeAnswers onAnswer={answer} />}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WelcomeAnswers(props: { onAnswer: () => void }) {
  const slug = useSlug();
  const getStarted = useRef<HTMLButtonElement>(null);
  // They come after the dialog opened, which already placed the focus.
  useEffect(() => getStarted.current?.focus(), []);
  return (
    <>
      <Button variant="outline" onClick={props.onAnswer}>
        Skip
      </Button>
      <Button
        ref={getStarted}
        nativeButton={false}
        render={
          <Link
            to="/$slug/get-started"
            params={{ slug }}
            preload="render"
            onClick={props.onAnswer}
          />
        }
      >
        Get started
      </Button>
    </>
  );
}
