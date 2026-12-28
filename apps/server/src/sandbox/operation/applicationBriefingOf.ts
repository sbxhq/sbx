import type { RecipeProcess } from "@sbx/contract";

/** Where the app job is, as the VM is told: a phase while it runs, then its outcome. */
export type BriefedApplicationState =
  | "starting"
  | "healthy"
  | "unverified"
  | "failed"
  | "unprepared";

export type ApplicationPhase = "AwaitServiceResources" | "StartApplication" | "CheckHealth";

const PHASE_LABELS: { readonly [Phase in ApplicationPhase]: string } = {
  AwaitServiceResources: "waiting for its services",
  StartApplication: "running setup and starting its processes",
  CheckHealth: "checking that its ports answer",
};

export type ApplicationBriefing = {
  readonly revision: number;
  readonly applicationState: BriefedApplicationState;
  /** The phase it is in, or failed in; none once it is up. */
  readonly phase: ApplicationPhase | null;
  /** Why it failed or is unprepared: the command's output. */
  readonly detail: string | null;
  readonly at: Date;
  readonly processes: ReadonlyArray<RecipeProcess>;
  readonly serviceNames: ReadonlyArray<string>;
  /** Each preview's name and address. */
  readonly previews: ReadonlyArray<{ readonly name: string; readonly url: string }>;
  /** Names only: the values are the app's, and may be secret. */
  readonly envNames: ReadonlyArray<string>;
  /** Whether this start runs setup: not after a resume whose processes kept running. */
  readonly runsSetup: boolean;
  readonly hasSetup: boolean;
};

const lastLines = (text: string, count: number) =>
  text.trimEnd().split("\n").slice(-count).join("\n");

const processesLineOf = (processes: ReadonlyArray<RecipeProcess>) =>
  processes
    .map((recipeProcess) => {
      const ports = recipeProcess.ports.map((recipePort) => recipePort.port).join(", ");
      if (ports === "") return recipeProcess.name;
      return `${recipeProcess.name} on ${ports}`;
    })
    .join("; ");

const processesSuffixOf = (processes: string) => {
  if (processes === "") return "";
  return `: ${processes}`;
};

const previewsLineOf = (applicationBriefing: ApplicationBriefing) =>
  `Previews: ${applicationBriefing.previews.map(({ name, url }) => `${name} ${url}`).join("; ")}.`;

/** What a preview sends the app, and what to do when the app refuses it. */
const PREVIEW_REQUESTS =
  "A preview reaches the app through the provider: `Host` is the provider's address for the port, `X-Forwarded-Host` the preview's, and a request from the preview's own pages has no `Origin` or `Sec-Fetch-*` headers (its `Referer` is the preview's URL). If the app refuses that (a host or origin check), make the change behind a setting the recipe's env sets, commit it on a branch, check it in a sandbox on that branch (`sbx sandbox create <repository> --branch <branch> --wait`), and tell the person which branch the recipe needs merged.";

/** The previews, for the notice while the app starts or runs; none without any. */
const previewLinesOf = (applicationBriefing: ApplicationBriefing) => {
  if (applicationBriefing.previews.length === 0) return [];
  return [previewsLineOf(applicationBriefing), PREVIEW_REQUESTS];
};

/** How an agent passes on where sbx got in its way, once the person agrees. */
const FEEDBACK =
  'When sbx itself gets in your way (a command, the recipe, this sandbox), tell the person and ask whether to send it to sbx\'s team; once they say yes, `sbx-app feedback "<what happened>"` sends it.';

const timeOf = (at: Date) => `${at.toISOString().slice(11, 16)} UTC`;

const setupLineOf = (applicationBriefing: ApplicationBriefing) => {
  if (!applicationBriefing.hasSetup) return "The recipe has no setup.";
  if (!applicationBriefing.runsSetup) {
    return "setup ran before the sandbox paused; its processes kept running.";
  }
  if (applicationBriefing.applicationState === "starting") return "setup runs as part of it.";
  if (applicationBriefing.applicationState === "failed") return "setup was part of this start.";
  return `setup ran (done by ${timeOf(applicationBriefing.at)}).`;
};

/** What the app has: its processes, services and env, for the agent not to redo them. */
const contextLinesOf = (applicationBriefing: ApplicationBriefing) => {
  const lines: Array<string> = [];
  if (applicationBriefing.processes.length > 0) {
    lines.push(`Processes: ${processesLineOf(applicationBriefing.processes)}.`);
  }
  if (applicationBriefing.previews.length > 0) lines.push(previewsLineOf(applicationBriefing));
  if (applicationBriefing.serviceNames.length > 0) {
    lines.push(`Services sbx made for it: ${applicationBriefing.serviceNames.join(", ")}.`);
  }
  if (applicationBriefing.envNames.length > 0) {
    lines.push(`Env its commands get: ${applicationBriefing.envNames.join(", ")}.`);
  }
  return lines;
};

const noticeTextOf = (applicationBriefing: ApplicationBriefing) => {
  const { applicationState, phase, detail } = applicationBriefing;
  const processes = processesLineOf(applicationBriefing.processes);
  switch (applicationState) {
    case "starting":
      return [
        `sbx: this sandbox's app starts in the background (${PHASE_LABELS[phase ?? "StartApplication"]}). ${setupLineOf(applicationBriefing)}`,
        "Don't run its setup or start its processes yourself; `sbx-app wait` returns once it is up, `sbx-app status` shows where it is.",
        ...previewLinesOf(applicationBriefing),
        FEEDBACK,
      ].join("\n");
    case "healthy":
    case "unverified":
      return [
        `sbx: this sandbox's app is up${processesSuffixOf(processes)}. ${setupLineOf(applicationBriefing)}`,
        "Don't run setup again or start these processes; `sbx-app status` prints what sbx did.",
        ...previewLinesOf(applicationBriefing),
        FEEDBACK,
      ].join("\n");
    case "failed":
      return [
        `sbx: this sandbox's app failed while ${PHASE_LABELS[phase ?? "StartApplication"]}:`,
        lastLines(detail ?? "no output", 6),
        "Tell the person, since what the app needs (its env, its services) may be missing; `sbx-app status` prints all of it, and a restart in sbx starts the app again.",
        FEEDBACK,
      ].join("\n");
    case "unprepared":
      return [
        "sbx: sbx couldn't check out or prepare the repository in this sandbox:",
        lastLines(detail ?? "no output", 6),
        "Tell the person; a restart in sbx prepares it again. `sbx-app status` prints all of it.",
        FEEDBACK,
      ].join("\n");
  }
};

const statusTextOf = (applicationBriefing: ApplicationBriefing) => {
  const { applicationState, phase, detail } = applicationBriefing;
  const lines = [`State: ${applicationState} (at ${applicationBriefing.at.toISOString()})`];
  if (phase !== null) lines.push(`Phase: ${PHASE_LABELS[phase]}`);
  lines.push(setupLineOf(applicationBriefing), ...contextLinesOf(applicationBriefing));
  if (detail !== null) lines.push("", "Output:", detail.trimEnd());
  lines.push("", FEEDBACK);
  return lines.join("\n");
};

/**
 * What the VM is told about its app: the state, the status `sbx-app status` prints, the notice the
 * shells print once (its id first: one per revision, state and, while it starts, nothing more),
 * and the same as JSON.
 */
export const applicationBriefingOf = (applicationBriefing: ApplicationBriefing) => ({
  state: applicationBriefing.applicationState,
  status: statusTextOf(applicationBriefing),
  notice: `${applicationBriefing.revision}:${applicationBriefing.applicationState}\n${noticeTextOf(applicationBriefing)}`,
  json: JSON.stringify({
    state: applicationBriefing.applicationState,
    phase: applicationBriefing.phase,
    detail: applicationBriefing.detail,
    at: applicationBriefing.at.toISOString(),
    revision: applicationBriefing.revision,
    setup: { exists: applicationBriefing.hasSetup, runs: applicationBriefing.runsSetup },
    processes: applicationBriefing.processes.map((recipeProcess) => ({
      name: recipeProcess.name,
      ports: recipeProcess.ports.map((recipePort) => recipePort.port),
    })),
    previews: applicationBriefing.previews,
    services: applicationBriefing.serviceNames,
    env: applicationBriefing.envNames,
  }),
});
