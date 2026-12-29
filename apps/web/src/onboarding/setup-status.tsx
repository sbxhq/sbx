import type { RepositoryId } from "@sbx/contract";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { StatusDot } from "@sbx/ui/components/status-dot";
import { StepMarker } from "@sbx/ui/components/step-marker";
import { Text } from "@sbx/ui/components/text";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";

import { NewSandboxDialog } from "../sandboxes/new-sandbox-dialog.tsx";
import { sandboxStatusOf } from "../sandboxes/sandbox-status-of.ts";
import { ServiceAccountForm } from "../services/service-account-form.tsx";
import { useNow } from "../shared/use-now.ts";
import { type SetupPartId, useSetupProgress } from "./use-setup-progress.ts";
import { useSlug } from "../organizations/use-slug.ts";

/**
 * What the person's agent does, in order, as a timeline: done parts are one line, the first open
 * one says what is happening or holds the one button only the person can press, and the rest wait
 * greyed. One link under it does the setup here, for someone without an agent. `onLeave` closes a
 * popover around it when a link opens another page.
 */
export function SetupStatus(props: { repositoryId: RepositoryId; onLeave?: () => void }) {
  const slug = useSlug();
  const progress = useSetupProgress(props.repositoryId, true);
  const now = useNow(false);
  const [starting, setStarting] = useState(false);
  const { repository, sandbox, missingService } = progress;
  const current = progress.parts.find((part) => !part.done)?.id;
  const sandboxRuns = progress.parts.some((part) => part.id === "sandbox" && part.done);

  const openSandbox = sandbox && (
    <Button
      variant="outline"
      size="sm"
      nativeButton={false}
      render={
        <Link
          to="/$slug/sandboxes/$sandboxId"
          params={{ slug, sandboxId: sandbox.id }}
          onClick={props.onLeave}
        />
      }
    >
      Open
    </Button>
  );
  const [preview] = sandbox?.previews ?? [];
  const sandboxStatus = sandbox && sandboxStatusOf(sandbox, now);

  const body: { [Part in SetupPartId]: ReactNode } = {
    "sign-in": (
      <Waiting message="Approve the sign-in when your agent opens the page.">
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={<Link to="/device" onClick={props.onLeave} />}
        >
          Enter code
        </Button>
      </Waiting>
    ),
    recipe: <Waiting message="Your agent is writing the recipe." />,
    services: (missingService && (
      <Needed
        message={`Your app uses ${missingService.name}. Your agent waits until you connect it.`}
      >
        <ServiceAccountForm
          service={missingService}
          serviceAccount={null}
          footer="inline"
          onDone={() => undefined}
        />
      </Needed>
    )) ?? <Waiting message="Checking what your app needs." />,
    sandbox: (
      <Waiting message={(sandbox && sandboxStatus?.label) ?? "Your agent is starting it."}>
        {openSandbox}
      </Waiting>
    ),
  };
  if (sandboxStatus?.tone === "danger") {
    body.sandbox = (
      <Alert variant="destructive">
        <AlertTitle>{sandboxStatus.label}</AlertTitle>
        <AlertDescription>Your agent can see why and fix the recipe.</AlertDescription>
        <AlertAction>{openSandbox}</AlertAction>
      </Alert>
    );
  }

  let selfServe: ReactNode = (
    <Link
      to="/$slug/repositories/$repositoryId"
      params={{ slug, repositoryId: props.repositoryId }}
      search={{ tab: "recipe" }}
      onClick={props.onLeave}
      className="ix-link"
    >
      Write the recipe here
    </Link>
  );
  if (progress.recipeSaved) {
    selfServe = (
      <button type="button" className="ix-link" onClick={() => setStarting(true)}>
        Start the sandbox here
      </button>
    );
  }

  return (
    <div className="grid gap-5">
      <ol className="grid" aria-busy={progress.loading}>
        {progress.parts.map((part, index) => {
          let state: "done" | "current" | "next" = "next";
          if (part.done) state = "done";
          if (part.id === current) state = "current";
          let tone: "default" | "muted" = "default";
          if (state === "next") tone = "muted";
          return (
            <li key={part.id} className="group/part relative flex gap-3 pb-6 last:pb-0">
              {index < progress.parts.length - 1 && (
                <span
                  aria-hidden="true"
                  className="absolute top-6 bottom-0 left-2.5 border-s border-border"
                />
              )}
              <StepMarker state={state} number={index + 1} className="relative" />
              <div className="grid min-w-0 flex-1 gap-2 pt-0.5">
                <Text
                  variant="title"
                  size="sm"
                  tone={tone}
                  className="flex items-center justify-between gap-3"
                >
                  <span>
                    {part.title}
                    {state === "done" && part.detail !== undefined && (
                      <Text variant="aside"> · {part.detail}</Text>
                    )}
                  </span>
                  {state === "done" && part.id === "sandbox" && openSandbox}
                </Text>
                {state === "done" && part.id === "sandbox" && preview && (
                  <a
                    href={preview.url}
                    target="_blank"
                    rel="noreferrer"
                    className="ix-link flex w-fit max-w-full min-w-0 items-center gap-1"
                  >
                    <Text variant="code" className="truncate">
                      {preview.url.replace(/^https?:\/\//u, "")}
                    </Text>
                    <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0" />
                  </a>
                )}
                {state === "current" && body[part.id]}
              </div>
            </li>
          );
        })}
      </ol>
      {current !== undefined && current !== "sign-in" && !sandboxRuns && (
        <Text render={<p />}>No agent? {selfServe}</Text>
      )}
      {repository !== undefined && (
        <NewSandboxDialog
          open={starting}
          onOpenChange={setStarting}
          repositories={[repository]}
          repositoryId={repository.id}
        />
      )}
    </div>
  );
}

/** What the agent is doing now, with a live dot, and the person's button, the children, if any. */
function Waiting(props: { message: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Text role="status" className="flex items-center gap-2">
        <StatusDot tone="progress" />
        {props.message}
      </Text>
      {props.children}
    </div>
  );
}

/** A step only the person can do; the agent waits for it. */
function Needed(props: { message: string; children: ReactNode }) {
  return (
    <Alert role="status">
      <AlertTitle>{props.message}</AlertTitle>
      <div className="pt-3">{props.children}</div>
    </Alert>
  );
}
