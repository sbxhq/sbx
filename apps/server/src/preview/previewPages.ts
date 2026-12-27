import { Port, PreviewName } from "@sbx/contract";
import * as Data from "effect/Data";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

/** sbx's own paths on every preview host: whether the preview is there yet, and signing in. */
export const STATUS_PATH = "/.sbx/status";
export const SIGN_IN_PATH = "/.sbx/sign-in";

const RETRY_AFTER_SECONDS = 2;

const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/**
 * Asks `/.sbx/status` again, backing off to every five seconds, and loads the address again
 * (path, query and hash, without a step in the history) once the port answers, once the sandbox is
 * paused, so that load wakes it, or once the preview has moved to another step.
 */
const pollScriptOf = (step: string | null) => `
const step = ${JSON.stringify(step)};
let delay = 1000;
const poll = async () => {
  try {
    const answer = await fetch("${STATUS_PATH}", { cache: "no-store" });
    const status = await answer.json();
    if (status.ready || status.state === "paused" || (step !== null && status.step !== step)) {
      return location.replace(location.href);
    }
  } catch {}
  delay = Math.min(delay * 1.5, 5000);
  setTimeout(poll, delay);
};
setTimeout(poll, delay);
`;

/** Light or dark as the browser prefers; nothing loaded from elsewhere. */
const STYLE = `
:root { color-scheme: light dark; --background: #fafafa; --foreground: #18181b; --muted: #71717a;
  --border: #e4e4e7; --success: #16a34a; --danger: #dc2626; }
@media (prefers-color-scheme: dark) {
  :root { --background: #09090b; --foreground: #fafafa; --muted: #a1a1aa; --border: #3f3f46;
    --success: #4ade80; --danger: #f87171; }
}
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--background);
  color: var(--foreground); font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif; }
main { max-width: 28rem; padding: 2rem 1.5rem; text-align: center; }
h1 { margin: 0 0 0.5rem; font-size: 1.25rem; font-weight: 600; }
p { margin: 0; color: var(--muted); }
.spinner { width: 1.5rem; height: 1.5rem; margin: 0 auto 1.25rem; border-radius: 50%;
  border: 2px solid var(--border); border-top-color: var(--foreground); animation: spin 0.8s linear infinite; }
.steps { list-style: none; margin: 1.75rem auto 0; padding: 0; display: inline-flex;
  flex-direction: column; gap: 0.75rem; text-align: left; }
.step { display: flex; align-items: center; gap: 0.75rem; color: var(--muted); }
.step.current, .step.failed { color: var(--foreground); font-weight: 500; }
.icon { width: 1rem; height: 1rem; flex: none; display: grid; place-items: center; }
.done .icon { color: var(--success); }
.failed .icon { color: var(--danger); }
.pending .icon::before { content: ""; width: 0.375rem; height: 0.375rem; border-radius: 50%;
  background: var(--border); }
.current .icon::before { content: ""; width: 0.75rem; height: 0.75rem; border-radius: 50%;
  border: 2px solid var(--border); border-top-color: var(--foreground); animation: spin 0.8s linear infinite; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%);
  white-space: nowrap; }
.about { margin-top: 1.5rem; font-size: 0.8125rem; }
.action { margin-top: 1rem; }
.action a { color: var(--foreground); text-underline-offset: 3px; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .spinner, .current .icon::before { animation-duration: 2.4s; }
}
`;

const StepStatus = Schema.Literals(["done", "current", "failed", "pending"]);
type StepStatus = typeof StepStatus.Type;

const Step = Schema.Struct({ label: Schema.String, status: StepStatus });
type Step = typeof Step.Type;

const STEP_ICONS: { readonly [Status in StepStatus]: string } = {
  done: '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>',
  failed:
    '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>',
  current: "",
  pending: "",
};

const STEP_STATUS_TEXT: { readonly [Status in StepStatus]: string } = {
  done: "Done",
  current: "In progress",
  failed: "Failed",
  pending: "Next",
};

const Page = Schema.Struct({
  status: Schema.Int,
  title: Schema.String,
  detail: Schema.String,
  about: Schema.optional(Schema.String),
  /** Where the person can act on what the page says: the sandboxes in sbx. */
  action: Schema.optional(Schema.Struct({ label: Schema.String, href: Schema.String })),
  /** Whether the page waits for the preview: `Retry-After` and polling. */
  waits: Schema.Boolean,
  /** The way to the preview, step by step; without them a waiting page shows a spinner. */
  steps: Schema.optional(Schema.Array(Step)),
  /** The step the page shows, so the poll can tell when it has moved on; null polls only for the port. */
  step: Schema.optional(Schema.NullOr(Schema.String)),
});
type Page = typeof Page.Type;

const stepsMarkupOf = (steps: ReadonlyArray<Step>) => {
  const stepItems = steps.map((step) => {
    let current = "";
    if (step.status === "current") current = ' aria-current="step"';
    return `<li class="step ${step.status}"${current}><span class="icon">${STEP_ICONS[step.status]}</span><span>${escapeHtml(step.label)}<span class="visually-hidden"> (${STEP_STATUS_TEXT[step.status]})</span></span></li>`;
  });
  return `<ol class="steps" aria-label="Progress">${stepItems.join("")}</ol>`;
};

/** One small page, the same for every client: a browser shows it, a script reads its status. */
const pageOf = (page: Page) => {
  let spinner = "";
  let script = "";
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (page.waits) {
    script = `<script>${pollScriptOf(page.step ?? null)}</script>`;
    headers["retry-after"] = String(RETRY_AFTER_SECONDS);
  }
  let steps = "";
  if (page.steps !== undefined) steps = stepsMarkupOf(page.steps);
  else if (page.waits) spinner = '<div class="spinner" role="status" aria-label="Waiting"></div>';
  let about = "";
  if (page.about !== undefined) about = `<p class="about">${escapeHtml(page.about)}</p>`;
  let action = "";
  if (page.action !== undefined) {
    action = `<p class="action"><a href="${escapeHtml(page.action.href)}">${escapeHtml(page.action.label)}</a></p>`;
  }
  const markup = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${spinner}
<h1>${escapeHtml(page.title)}</h1>
<p>${escapeHtml(page.detail)}</p>
${steps}
${action}
${about}
</main>
${script}
</body>
</html>`;
  return HttpServerResponse.text(markup, {
    status: page.status,
    contentType: "text/html; charset=utf-8",
    headers,
  });
};

/**
 * Where a preview is on its way to answering: first its sandbox, then the app in it, then the
 * preview's port. A failure stops at its step.
 */
export type PreviewProgress = Data.TaggedEnum<{
  StartingSandbox: { readonly doing: SandboxDoing };
  SandboxFailed: {};
  StartingApp: {};
  AppFailed: { readonly applicationState: "failed" | "stopped" | "unprepared" };
  WaitingForPort: {};
  /** The provider didn't answer for the port; the page keeps trying. */
  Unreachable: {};
}>;
export const PreviewProgress = Data.taggedEnum<PreviewProgress>();

const APP_FAILED_LABELS = {
  failed: "App failed to start",
  stopped: "App stopped",
  unprepared: "Preparing the repository failed",
} as const;

const APP_FAILED_PAGES = {
  failed: {
    title: "The app failed to start",
    detail:
      "Its setup or one of its processes failed; sbx shows what they printed. A restart starts the app again.",
  },
  stopped: {
    title: "The app stopped",
    detail: "Its processes have ended. A restart in sbx starts them again.",
  },
  unprepared: {
    title: "The sandbox isn't prepared",
    detail:
      "sbx couldn't check out or prepare the repository in it, so the app never started; sbx shows why. A restart prepares it again.",
  },
} as const;

export type SandboxDoing = "creating" | "restarting" | "updating" | "waking" | "pausing";

const DOING_LABELS: { readonly [Doing in SandboxDoing]: string } = {
  creating: "Creating the sandbox",
  restarting: "Restarting the sandbox",
  updating: "Updating the sandbox",
  waking: "Waking the sandbox up",
  pausing: "Waiting for the sandbox to pause",
};

/** What the status poll compares, so a page reloads once its preview has moved to another step. */
export const progressStepOf = (previewProgress: PreviewProgress) => {
  if (PreviewProgress.$is("StartingSandbox")(previewProgress))
    return `${previewProgress._tag}:${previewProgress.doing}`;
  return previewProgress._tag;
};

/**
 * A preview's port, by the name the recipe gives it, with the process that listens on it and the
 * path that answers once it is up (none: any answer).
 */
export const PreviewPort = Schema.Struct({
  name: PreviewName,
  port: Port,
  health: Schema.NullOr(Schema.String),
  process: Schema.String,
});
export type PreviewPort = typeof PreviewPort.Type;

/** What the page waits for on the preview's port. */
const awaitedOf = (previewPort: PreviewPort) => {
  if (previewPort.health === null) return `${previewPort.name} on port ${previewPort.port}`;
  return `${previewPort.name} to answer ${previewPort.health}`;
};

/** Each step's label as it is now: the sandbox, the app, then the preview. */
const stepOf = (label: string, stepStatus: StepStatus): Step => ({ label, status: stepStatus });

const stepsOf = (
  previewProgress: PreviewProgress,
  previewPort: PreviewPort,
): ReadonlyArray<Step> => {
  const sandboxRunning = stepOf("Sandbox running", "done");
  const appRunning = stepOf("App running", "done");
  const appPending = stepOf("Start the app", "pending");
  const portPending = stepOf(`Open ${previewPort.name}`, "pending");
  return PreviewProgress.$match(previewProgress, {
    StartingSandbox: ({ doing }) => [
      stepOf(DOING_LABELS[doing], "current"),
      appPending,
      portPending,
    ],
    SandboxFailed: () => [stepOf("Sandbox failed", "failed"), appPending, portPending],
    StartingApp: () => [sandboxRunning, stepOf("Starting the app", "current"), portPending],
    AppFailed: ({ applicationState }) => {
      const label = APP_FAILED_LABELS[applicationState];
      return [sandboxRunning, stepOf(label, "failed"), portPending];
    },
    WaitingForPort: () => [
      sandboxRunning,
      appRunning,
      stepOf(`Waiting for ${awaitedOf(previewPort)}`, "current"),
    ],
    Unreachable: () => [
      sandboxRunning,
      appRunning,
      stepOf(`Reaching ${previewPort.name}`, "current"),
    ],
  });
};

/** Why the preview isn't open while the app runs, and what in the recipe to check if it lasts. */
const waitingDetailOf = ({ name, port, health, process }: PreviewPort) => {
  if (health === null) {
    return `The app runs, but nothing answers on port ${port} yet. If this lasts, check ${name}'s port under the ${process} process in the recipe.`;
  }
  return `The app runs, but ${name} doesn't answer ${health} on port ${port} yet. If this lasts, check ${name}'s port and health path under the ${process} process in the recipe.`;
};

/**
 * The page for a preview that isn't there yet, the same for every client: 503 while it is on its
 * way, 502 once a step failed, which only sbx can mend. Both keep polling, so a restart in sbx
 * brings the preview here too.
 */
export const progressPage = (
  previewProgress: PreviewProgress,
  previewPort: PreviewPort,
  page: { readonly sandboxesUrl: string; readonly about: string },
) => {
  const steps = stepsOf(previewProgress, previewPort);
  const opens = `This page opens ${previewPort.name} as soon as it answers.`;
  const action = { label: "Open the sandboxes in sbx", href: page.sandboxesUrl };
  const shown = { steps, waits: true, about: page.about, step: progressStepOf(previewProgress) };
  // While the preview is on its way the heading is where it is going; the steps say how far it got.
  const opening = `Opening ${previewPort.name}`;
  return PreviewProgress.$match(previewProgress, {
    StartingSandbox: () => pageOf({ ...shown, status: 503, title: opening, detail: opens }),
    SandboxFailed: () =>
      pageOf({
        ...shown,
        status: 502,
        action,
        title: "The sandbox failed",
        detail: "Its VM is gone or never started. A restart in sbx sets it up again.",
      }),
    StartingApp: () =>
      pageOf({
        ...shown,
        status: 503,
        title: opening,
        detail: `The app's setup runs and its processes start. ${opens}`,
      }),
    AppFailed: ({ applicationState }) =>
      pageOf({ ...shown, status: 502, action, ...APP_FAILED_PAGES[applicationState] }),
    WaitingForPort: () =>
      pageOf({
        ...shown,
        status: 503,
        title: opening,
        detail: waitingDetailOf(previewPort),
      }),
    Unreachable: () =>
      pageOf({
        ...shown,
        status: 503,
        step: null,
        title: opening,
        detail: "The sandbox's provider didn't answer. This page keeps trying.",
      }),
  });
};

export const notFoundPage = () =>
  pageOf({
    status: 404,
    waits: false,
    title: "No sandbox here",
    detail: "This address names no sandbox: it may have been deleted.",
  });

export const noPreviewPage = (name: string, about?: string) =>
  pageOf({
    status: 404,
    waits: false,
    about,
    title: "No such preview",
    detail: `The recipe names no preview called ${name}. A port opens once the recipe lists it under previews.`,
  });

export const reservedPortPage = (port: number, about?: string) =>
  pageOf({
    status: 403,
    waits: false,
    about,
    title: `Port ${port} isn't a preview`,
    detail: "The provider runs its own service on it, which sbx doesn't open.",
  });

export const methodNotAllowedPage = (method: string) =>
  pageOf({
    status: 405,
    waits: false,
    title: "Method not allowed",
    detail: `sbx doesn't forward ${method} requests.`,
  });

export const signInRequiredPage = () =>
  pageOf({
    status: 401,
    waits: false,
    title: "Sign in to open this preview",
    detail:
      "Its repository's previews are for its team. Open it in a browser to sign in, or send an API key in x-api-key.",
  });

export const forbiddenPage = () =>
  pageOf({
    status: 403,
    waits: false,
    title: "You don't have access",
    detail: "This preview is for the team its sandbox belongs to.",
  });

/** Waking the sandbox would run more at once than its organization's plan allows. */
export const runningLimitPage = (message: string, about?: string) =>
  pageOf({
    status: 402,
    waits: false,
    about,
    title: "This sandbox is paused",
    detail: message,
  });

/** A sign-in link used twice or too late: opening the preview again signs in afresh. */
export const signInExpiredPage = (path: string) =>
  pageOf({
    status: 400,
    waits: false,
    title: "This sign-in link has expired",
    detail: `Open the preview again: ${path}`,
  });
