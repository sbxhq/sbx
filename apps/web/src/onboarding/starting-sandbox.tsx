import {
  type SandboxDetails,
  type SandboxProcess,
  type ServiceResourceDetails,
  ServiceResourceStatuses,
  startDetailOf,
  StartStep,
} from "@sbx/contract";
import { StatusDot } from "@sbx/ui/components/status-dot";
import { Text } from "@sbx/ui/components/text";
import { useQuery } from "@tanstack/react-query";

import { sandboxStatusOf } from "../sandboxes/sandbox-status-of.ts";
import { useSandboxProcesses } from "../sandboxes/use-sandbox-processes.ts";
import { sandboxResourcesQuery } from "../sandboxes/use-sandbox-resources.ts";
import { duration } from "../shared/relative-time.ts";
import { useNow } from "../shared/use-now.ts";

const STEP_LABELS: { readonly [Step in StartStep]: string } = {
  machine: "Machine",
  repository: "Repository",
  services: "Services",
  setup: "Setup",
  app: "App",
};

/** The plan adds a service's row as it starts making it, which no other read here would notice. */
const FOLLOW_RESOURCES = 5000;

/**
 * How far a sandbox that isn't up yet is, step by step, and how long it has been at the one it is
 * at: a large repository takes minutes, and a bare "Starting" reads as stuck. Once the start
 * failed, the step it failed at, whose error `SandboxTrouble` shows.
 */
export function StartingSandbox(props: { sandbox: SandboxDetails; hasServices: boolean }) {
  const { sandbox } = props;
  const now = useNow(true);
  const { startProgress } = sandbox;
  const status = sandboxStatusOf(sandbox, now);
  let reachedTone: "progress" | "danger" = "progress";
  if (status.tone === "danger") reachedTone = "danger";
  if (startProgress === null) {
    return (
      <Text role="status" className="flex items-center gap-2">
        <StatusDot tone={reachedTone} />
        {status.label}
      </Text>
    );
  }
  const copying = startDetailOf(startProgress);
  const steps = StartStep.literals.filter((step) => step !== "services" || props.hasServices);
  let reached = steps.indexOf(startProgress.step);
  // Only a recipe that names services shows them, though every start passes that step.
  if (reached === -1) reached = steps.indexOf("setup");
  return (
    <ol className="grid w-full gap-1.5">
      {steps.map((step, index) => {
        let tone: "success" | "progress" | "danger" | "idle" = "idle";
        if (index < reached) tone = "success";
        if (index === reached) tone = reachedTone;
        return (
          <li
            key={step}
            data-tone={tone}
            className="flex items-baseline gap-2 data-[tone=idle]:opacity-50"
            aria-current={currentOf(tone)}
          >
            <StatusDot tone={tone} />
            <Text>{STEP_LABELS[step]}</Text>
            {tone === "progress" && copying !== null && <Text>{copying}</Text>}
            {index === reached && step === "services" && <ServicesMade sandbox={sandbox} />}
            {tone === "progress" && step === "app" && <ProcessesUp sandbox={sandbox} />}
            {tone === "progress" && (
              <Text className="ms-auto tabular-nums">{duration(startProgress.since, now)}</Text>
            )}
            {tone === "danger" && (
              <Text variant="error" className="ms-auto">
                Failed
              </Text>
            )}
          </li>
        );
      })}
    </ol>
  );
}

const currentOf = (tone: string) => {
  if (tone === "progress" || tone === "danger") return "step";
  return undefined;
};

type Tone = "success" | "progress" | "danger";

const serviceToneOf = (serviceResourceDetails: ServiceResourceDetails): Tone => {
  if (serviceResourceDetails.status === ServiceResourceStatuses.Ready) return "success";
  if (serviceResourceDetails.status === ServiceResourceStatuses.Failed) return "danger";
  return "progress";
};

/** The recipe's services, each made at its own pace. */
function ServicesMade(props: { sandbox: SandboxDetails }) {
  const resources = useQuery({
    ...sandboxResourcesQuery(props.sandbox.id),
    refetchInterval: FOLLOW_RESOURCES,
  });
  return (
    <Parts
      parts={(resources.data ?? []).map((resource) => ({
        name: resource.name,
        tone: serviceToneOf(resource),
      }))}
    />
  );
}

/** A process that crashed is started again, so it is no failure yet. */
const processToneOf = (sandboxProcess: SandboxProcess): Tone => {
  if (sandboxProcess.status === "Running") return "success";
  return "progress";
};

/** The recipe's processes, once they start; the step ends when their ports answer. */
function ProcessesUp(props: { sandbox: SandboxDetails }) {
  const processes = useSandboxProcesses(props.sandbox.id, props.sandbox.state);
  const byName = (processes.data ?? []).toSorted((left, right) =>
    left.name.localeCompare(right.name),
  );
  return (
    <Parts
      parts={byName.map((sandboxProcess) => ({
        name: sandboxProcess.name,
        tone: processToneOf(sandboxProcess),
      }))}
    />
  );
}

function Parts(props: { parts: ReadonlyArray<{ name: string; tone: Tone }> }) {
  return (
    <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
      {props.parts.map((part) => (
        <span key={part.name} className="flex items-center gap-1.5">
          <StatusDot tone={part.tone} />
          <Text variant="code">{part.name}</Text>
        </span>
      ))}
    </span>
  );
}
