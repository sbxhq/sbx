import {
  isTransientSandboxState,
  ProcessesNotYours,
  ProcessesUnavailable,
  type SandboxDetails,
  type SandboxProcess,
  SandboxStatuses,
} from "@sbx/contract";
import { BusyButton } from "@sbx/ui/components/busy-button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@sbx/ui/components/collapsible";
import { StatusDot } from "@sbx/ui/components/status-dot";
import {
  Tray,
  TrayRow,
  TrayRowDetail,
  TrayRowLink,
  TrayRowText,
  TrayRowTitle,
} from "@sbx/ui/components/tray";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { relativeTime } from "../shared/relative-time.ts";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { ProcessLog } from "./process-log.tsx";
import type { SandboxAccess } from "./use-sandbox-access.ts";
import { useSandboxAction } from "./use-sandbox-action.ts";
import { useSandboxProcesses } from "./use-sandbox-processes.ts";

type Tone = "success" | "progress" | "idle" | "danger";

/** process-compose's states, by the dot they show; any other reads as idle. */
const TONES: { readonly [status: string]: Tone } = {
  Running: "success",
  Launched: "success",
  Pending: "progress",
  Launching: "progress",
  Restarting: "progress",
  Terminating: "progress",
  Error: "danger",
};

const toneOf = (sandboxProcess: SandboxProcess): Tone => {
  if (sandboxProcess.status === "Completed" && sandboxProcess.exitCode !== 0) return "danger";
  return TONES[sandboxProcess.status] ?? "idle";
};

const detailOf = (sandboxProcess: SandboxProcess, now: number) => {
  const parts = [sandboxProcess.status];
  if (sandboxProcess.startedAt !== null) {
    parts.push(`started ${relativeTime(sandboxProcess.startedAt, now)}`);
  }
  if (sandboxProcess.restarts === 1) parts.push("1 restart");
  if (sandboxProcess.restarts > 1) parts.push(`${sandboxProcess.restarts} restarts`);
  if (sandboxProcess.exitCode !== 0) parts.push(`exit code ${sandboxProcess.exitCode}`);
  return parts.join(" · ");
};

/**
 * The recipe's processes as they run in the VM; each opens its live log in its row. Reading them
 * wakes nothing: a sandbox that isn't running says so, with the button that brings them back.
 */
export function SandboxProcesses(props: {
  sandbox: SandboxDetails;
  access: SandboxAccess;
  now: number;
}) {
  const { sandbox } = props;
  const processes = useSandboxProcesses(sandbox.id, sandbox.state);
  const runAction = useSandboxAction(sandbox);
  // Each log, whether it is open and how often it was opened: a new count is a new socket, so
  // opening one again starts over. A closed log keeps its count while its row shrinks shut.
  const [openings, setOpenings] = useState<
    Readonly<Record<string, { readonly opened: number; readonly open: boolean }>>
  >({});
  const openAgain = (processName: string) =>
    setOpenings((current) => ({
      ...current,
      [processName]: { opened: (current[processName]?.opened ?? 0) + 1, open: true },
    }));
  const close = (processName: string) =>
    setOpenings((current) => ({
      ...current,
      [processName]: { opened: current[processName]?.opened ?? 0, open: false },
    }));
  const changing = isTransientSandboxState(sandbox.state);
  // The VM runs, but its app is still being set up: having no processes yet is no fault to fix.
  const starting = sandbox.status === SandboxStatuses.Starting;
  // A read that fails after one answered keeps its rows, and their open logs, until the next read:
  // one slow read must not close every log. Being refused replaces them, as nothing may be shown.
  // process-compose answers in no fixed order; by name, the rows hold still between reads.
  let listed = processes.data?.toSorted((left, right) => left.name.localeCompare(right.name));
  // A retry in progress keeps the reason the last try failed.
  const lastFailure = processes.error ?? processes.failureReason;
  let failure: Error | null = null;
  if (lastFailure !== null && (listed === undefined || lastFailure instanceof ProcessesNotYours)) {
    failure = lastFailure;
    listed = undefined;
  }
  const noneYet = failure instanceof ProcessesUnavailable || listed?.length === 0;
  let comeBack: React.ReactNode;
  if (props.access.actsOnIt && sandbox.actions.includes("resume")) {
    comeBack = (
      <BusyButton variant="outline" onAction={() => runAction("resume")}>
        Wake up
      </BusyButton>
    );
  }
  if (
    props.access.actsOnIt &&
    comeBack === undefined &&
    !starting &&
    sandbox.actions.includes("restart")
  ) {
    comeBack = (
      <BusyButton variant="outline" onAction={() => runAction("restart")}>
        Restart
      </BusyButton>
    );
  }
  return (
    <Section>
      <SectionHeader title="Processes and logs" />
      <Tray>
        {/* A sandbox between states has no processes to read yet; a stuck one would load forever. */}
        {changing && <RowMessage title="Sandbox isn't running." />}
        {!changing && processes.isPending && failure === null && (
          <SkeletonRows>
            <TrayRowText title="web" detail="Running · started 4 min ago" />
          </SkeletonRows>
        )}
        {!changing && starting && noneYet && <RowMessage title="Processes are starting." />}
        {!changing && !starting && failure instanceof ProcessesUnavailable && (
          <RowMessage title={failure.message}>{comeBack}</RowMessage>
        )}
        {!changing && failure instanceof ProcessesNotYours && (
          <RowMessage title={failure.message} />
        )}
        {!changing &&
          failure !== null &&
          !(failure instanceof ProcessesUnavailable) &&
          !(failure instanceof ProcessesNotYours) && (
            <RowMessage alert title="Couldn't load its processes" detail={errorMessage(failure)}>
              <RetryButton onRetry={() => processes.refetch()} />
            </RowMessage>
          )}
        {!changing && !starting && listed?.length === 0 && (
          <RowMessage title="No processes found." />
        )}
        {!changing &&
          listed?.map((sandboxProcess) => {
            const opening = openings[sandboxProcess.name];
            const open = opening?.open === true;
            let Chevron = ChevronRightIcon;
            if (open) Chevron = ChevronDownIcon;
            return (
              // The trigger says whether the row is open and which log it shows, for screen readers.
              <Collapsible
                key={sandboxProcess.name}
                open={open}
                onOpenChange={(opened) => {
                  if (opened) {
                    openAgain(sandboxProcess.name);
                    return;
                  }
                  close(sandboxProcess.name);
                }}
                render={<TrayRow variant="expandable" />}
              >
                <CollapsibleTrigger
                  render={<TrayRowLink render={<button type="button" />} className="text-start" />}
                >
                  <span className="flex items-center gap-3">
                    <StatusDot tone={toneOf(sandboxProcess)} />
                    <TrayRowText className="flex-1">
                      <TrayRowTitle mono>{sandboxProcess.name}</TrayRowTitle>
                      <TrayRowDetail>{detailOf(sandboxProcess, props.now)}</TrayRowDetail>
                    </TrayRowText>
                    <Chevron aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  </span>
                </CollapsibleTrigger>
                {/* The panel unmounts once it has shrunk shut, which closes the log's socket. */}
                <CollapsibleContent>
                  <ProcessLog
                    key={opening?.opened}
                    sandboxId={sandbox.id}
                    processName={sandboxProcess.name}
                    onOpenAgain={() => openAgain(sandboxProcess.name)}
                  />
                </CollapsibleContent>
              </Collapsible>
            );
          })}
      </Tray>
    </Section>
  );
}
