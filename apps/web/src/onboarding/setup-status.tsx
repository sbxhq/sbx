import { letsIn, type RepositoryId, type SandboxDetails } from "@sbx/contract";
import { Alert, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { StatusDot } from "@sbx/ui/components/status-dot";
import { StepMarker } from "@sbx/ui/components/step-marker";
import { TrayRowCode } from "@sbx/ui/components/tray";
import { Text } from "@sbx/ui/components/text";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";

import { DeviceCodeForm } from "../account/device-code-form.tsx";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { NewSandboxDialog } from "../sandboxes/new-sandbox-dialog.tsx";
import { sandboxStatusOf } from "../sandboxes/sandbox-status-of.ts";
import { sshCommandOf } from "../sandboxes/ssh-command-of.ts";
import { CopyButton } from "../shared/copy-button.tsx";
import { useNow } from "../shared/use-now.ts";
import { NeededServices } from "./needed-services.tsx";
import { StartingSandbox } from "./starting-sandbox.tsx";
import { type SetupPartId, useSetupProgress } from "./use-setup-progress.ts";
import { useSlug } from "../organizations/use-slug.ts";

/**
 * What the person's agent does, in order, as a timeline: done parts are one line, the first open
 * one says what is happening or holds the one button only the person can press, and the rest wait
 * greyed. One link under it does the setup here, for someone without an agent. `onLeave` closes a
 * popover around it when a link opens another page. Get started passes `test`: the person stays
 * there and tries the running sandbox as a last part, instead of opening its page.
 */
export function SetupStatus(props: {
  repositoryId: RepositoryId;
  onLeave?: () => void;
  test?: { tested: boolean; onTest: () => void };
}) {
  const slug = useSlug();
  const progress = useSetupProgress(props.repositoryId, true);
  const now = useNow(false);
  const [starting, setStarting] = useState(false);
  const userId = useCurrentAccount().data?.user.id;
  const { repository, sandbox, neededServices } = progress;
  const sandboxRuns = progress.parts.some((part) => part.id === "sandbox" && part.done);

  const [preview] = sandbox?.previews ?? [];
  // Without a port to open, only who the sandbox lets in over SSH has something to try.
  const testable =
    sandbox === undefined ||
    preview !== undefined ||
    (userId !== undefined && letsIn(sandbox, userId));
  let parts: ReadonlyArray<{
    id: SetupPartId | "test";
    title: string;
    done: boolean;
    detail?: string;
  }> = progress.parts;
  if (props.test && testable) {
    parts = [...parts, { id: "test", title: "Test", done: sandboxRuns && props.test.tested }];
  }
  const current = parts.find((part) => !part.done)?.id;

  const openSandbox = sandbox && props.test === undefined && (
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
  const sandboxStatus = sandbox && sandboxStatusOf(sandbox, now);

  let servicesBody = <Waiting message="Checking what your app needs." />;
  if (!progress.loading && neededServices.length > 0)
    servicesBody = <NeededServices neededServices={neededServices} />;
  const body: { [Part in SetupPartId | "test"]: ReactNode } = {
    "sign-in": <SignInCli />,
    recipe: <Waiting message="Your agent is writing the recipe." />,
    services: servicesBody,
    sandbox: (
      <Waiting message={(sandbox && sandboxStatus?.label) ?? "Your agent is starting it."}>
        {openSandbox}
      </Waiting>
    ),
    test: null,
  };
  if (sandbox && sandboxStatus?.tone === "progress") {
    body.sandbox = (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <StartingSandbox sandbox={sandbox} hasServices={neededServices.length > 0} />
        {openSandbox}
      </div>
    );
  }
  if (sandbox && sandboxStatus?.tone === "danger") {
    body.sandbox = (
      <Failed
        sshHost={sandbox.sshHost}
        label={sandboxStatus.label}
        problem={sandboxStatus.problem ?? "It gave no reason."}
      />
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
        {parts.map((part, index) => {
          let state: "done" | "current" | "next" = "next";
          if (part.done) state = "done";
          if (part.id === current) state = "current";
          let tone: "default" | "muted" = "default";
          if (state === "next") tone = "muted";
          return (
            <li key={part.id} className="group/part relative flex gap-3 pb-6 last:pb-0">
              {index < parts.length - 1 && (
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
                  {part.id === "test" && sandboxRuns && sandbox && props.test && (
                    // Taller than the title, which stays level with its marker.
                    <span className="-my-1">
                      <TestSandbox sandbox={sandbox} onTest={props.test.onTest} />
                    </span>
                  )}
                </Text>
                {state === "done" && part.id === "sandbox" && !props.test && preview && (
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
      {current !== undefined &&
        current !== "sign-in" &&
        sandboxStatus?.tone !== "progress" &&
        !sandboxRuns && <Text render={<p />}>No agent? {selfServe}</Text>}
      {repository !== undefined && (
        <NewSandboxDialog
          open={starting}
          onOpenChange={setStarting}
          repositories={[repository]}
          repositoryId={repository.id}
          staysOnPage={props.test !== undefined}
        />
      )}
    </div>
  );
}

/** Tries the sandbox beside this page: its app in a new tab, or without a port its SSH command. */
function TestSandbox(props: { sandbox: SandboxDetails; onTest: () => void }) {
  const [preview] = props.sandbox.previews;
  if (preview === undefined) {
    return (
      <CopyButton
        size="sm"
        label="Copy SSH command"
        value={sshCommandOf(props.sandbox)}
        onCopied={props.onTest}
      />
    );
  }
  return (
    <Button
      variant="outline"
      size="sm"
      nativeButton={false}
      render={<a href={preview.url} target="_blank" rel="noreferrer" onClick={props.onTest} />}
    >
      Open your app
      <ArrowUpRightIcon aria-hidden="true" />
    </Button>
  );
}

/** The agent's `sbx login`, approved here with the code it shows; the part is done once its key exists. */
function SignInCli() {
  const [approved, setApproved] = useState(false);
  if (approved) return <Waiting message="Approved. Your agent is signing in." />;
  return (
    <div className="grid gap-3">
      <Waiting message="Enter the code your agent shows." />
      <DeviceCodeForm inline onApproved={() => setApproved(true)} />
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

/** For the person's agent: what went wrong, and how to try the fix. */
const fixPromptOf = (sshHost: string, problem: string) => `My sbx sandbox ${sshHost} didn't come up:

${problem}

Fix the cause. If the recipe changes, save it with \`sbx recipe save <owner/name>\`.
Then run \`sbx sandbox restart ${sshHost}\`. If only I can fix it, tell me what to do.`;

/** Why the sandbox didn't come up, all of it, to hand to the person's agent. */
function Failed(props: { sshHost: string; label: string; problem: string }) {
  return (
    <Alert>
      <AlertTitle>
        <span className="flex items-center gap-2">
          <StatusDot tone="danger" />
          {props.label}
        </span>
      </AlertTitle>
      <TrayRowCode className="mt-1 max-h-48 overflow-auto">{props.problem}</TrayRowCode>
      <div className="pt-2">
        <CopyButton
          size="sm"
          label="Copy for your agent"
          value={fixPromptOf(props.sshHost, props.problem)}
        />
      </div>
    </Alert>
  );
}
