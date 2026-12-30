// oxlint-disable sbx/no-look-on-elements -- an illustration of the app, drawn at its own scale, not a screen of it
import {
  type ConnectionDetails,
  ImageStatuses,
  type RepositoryDetails,
  type SandboxDetails,
  Services,
  fullNameOf,
} from "@sbx/contract";
import { Avatar, AvatarFallback, AvatarImage } from "@sbx/ui/components/avatar";
import { Badge } from "@sbx/ui/components/badge";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@sbx/ui/components/sidebar";
import { StatusDot } from "@sbx/ui/components/status-dot";
import {
  Tray,
  TrayRow,
  TrayRowDetail,
  TrayRowState,
  TrayRowText,
  TrayRowTitle,
} from "@sbx/ui/components/tray";
import { BoxIcon, FolderGit2Icon } from "lucide-react";
import { type ReactNode, Suspense } from "react";

import { useAgentVendors } from "../agents/use-agent-vendors.ts";
import { RecipeEditorSkeleton } from "../repositories/recipe-editor-skeleton.tsx";
import { useRepository } from "../repositories/use-repository.ts";
import { sandboxStatusOf, type Tone } from "../sandboxes/sandbox-status-of.ts";
import { GitHubMark } from "../shared/github-mark.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { useNow } from "../shared/use-now.ts";
import { RecipeViewer } from "./later-steps.ts";
import type { OnboardingStep } from "./onboarding-steps.ts";

const CAPTIONS: {
  readonly [Step in Exclude<OnboardingStep, "repository">]: { title: string; detail?: string };
} = {
  provider: { title: "Bring your own compute" },
  github: { title: "A sandbox per pull request" },
  agent: { title: "The recipe", detail: "How sbx runs your app." },
  sandbox: { title: "Your first sandbox" },
  "coding-agents": { title: "A sandbox per agent session" },
};

/**
 * The right half of Get started: mostly a preview of the sbx app as the person's choices fill it,
 * cropped at the pane's edge, under a short caption. It is drawn from the app's own pieces (the
 * sidebar's menu, a section, sandbox rows), so it looks like the page it previews. Each step brings
 * its own part into focus and dims the rest; what is real so far (the provider, the repository,
 * the sandbox's status) is shown as it is. The agent's step shows a recipe instead, and the
 * repository's step only a picture. All of that is a picture, so nothing in it takes focus; once
 * the agent saved the recipe, following along shows the recipe itself. Once `finished`, the picture
 * holds only what is real, as it is about to become the page.
 */
export function StepVisual(props: {
  step: OnboardingStep;
  finished: boolean;
  connection: ConnectionDetails | undefined;
  repository: RepositoryDetails | undefined;
  sandbox: SandboxDetails | undefined;
}) {
  const { step, repository } = props;
  if (props.finished) return <Picture {...props} step="sandbox" />;
  if (step === "repository") return <RepositoryArt repository={repository} />;
  if (step === "sandbox" && repository !== undefined) {
    return <FollowedSetup {...props} step={step} repository={repository} />;
  }
  return <Picture {...props} step={step} />;
}

/** The recipe the agent saved, following its later saves; the picture until there is one. */
function FollowedSetup(props: {
  step: Exclude<OnboardingStep, "repository">;
  finished: boolean;
  connection: ConnectionDetails | undefined;
  repository: RepositoryDetails;
  sandbox: SandboxDetails | undefined;
}) {
  // Read on its own: the setup's status keeps this query fresh, not the list the prop is from.
  const repository = useRepository(props.repository.id);
  const recipeSavedAt = repository.data?.recipeSavedAt ?? null;
  if (recipeSavedAt === null) return <Picture {...props} />;
  return (
    <div className="grid h-full content-start gap-8 overflow-y-auto px-12 py-16">
      <Caption title="The recipe" />
      <Suspense fallback={<RecipeEditorSkeleton />}>
        <RecipeViewer repositoryId={props.repository.id} />
      </Suspense>
    </div>
  );
}

function Picture(props: {
  step: Exclude<OnboardingStep, "repository">;
  finished: boolean;
  connection: ConnectionDetails | undefined;
  repository: RepositoryDetails | undefined;
  sandbox: SandboxDetails | undefined;
}) {
  const caption = CAPTIONS[props.step];
  return (
    <div inert className="flex h-full flex-col">
      <div className="px-12 pt-16">
        <Caption title={caption.title} detail={caption.detail} />
      </div>
      <div className="relative mt-12 ml-12 min-h-0 flex-1">
        {props.step === "agent" && <Recipe repository={props.repository} />}
        {props.step !== "agent" && <AppPreview {...props} />}
      </div>
    </div>
  );
}

function Caption(props: { title: string; detail?: string | undefined }) {
  return (
    <div className="grid gap-2">
      <p className="font-heading text-2xl font-medium tracking-tight text-balance text-foreground">
        {props.title}
      </p>
      {props.detail !== undefined && (
        <p className="text-base text-pretty text-muted-foreground">{props.detail}</p>
      )}
    </div>
  );
}

function AppPreview(props: {
  step: OnboardingStep;
  finished: boolean;
  connection: ConnectionDetails | undefined;
  repository: RepositoryDetails | undefined;
  sandbox: SandboxDetails | undefined;
}) {
  const { step } = props;
  const now = useNow(false);
  const repositoryName = (props.repository && fullNameOf(props.repository)) ?? "your-org/your-app";
  let first: { label: string; tone: Tone; detail: string } = {
    label: "Not started",
    tone: "idle",
    detail: "You",
  };
  if (props.sandbox !== undefined) {
    const status = sandboxStatusOf(props.sandbox, now);
    const [preview] = props.sandbox.previews;
    first = {
      label: status.label,
      tone: status.tone,
      detail: preview?.url.replace(/^https?:\/\//u, "") ?? "You",
    };
  }
  let ownName = props.repository?.defaultBranch ?? "main";
  if (props.finished) ownName = props.sandbox?.name ?? ownName;
  return (
    <div
      data-slot="app-preview"
      className="absolute top-0 left-0 grid h-136 w-full grid-cols-[12rem_1fr] overflow-hidden rounded-tl-2xl bg-background shadow-xl ring-1 ring-border"
    >
      <div className="bg-sidebar p-2">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive render={<span />}>
              <BoxIcon aria-hidden="true" />
              <span>Sandboxes</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton render={<span />}>
              <FolderGit2Icon aria-hidden="true" />
              <span>Repositories</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </div>
      <div className="grid content-start gap-6 p-6">
        <div className="flex items-center gap-3">
          <span className="text-2xl font-medium tracking-tight text-foreground">Sandboxes</span>
          <Focus on={step === "provider" || props.finished}>
            <ProviderBadge connection={props.connection} />
          </Focus>
        </div>
        <Section>
          <SectionHeader title={repositoryName} />
          <Tray>
            <PreviewRow
              on={step === "sandbox"}
              name={ownName}
              detail={first.detail}
              status={first.label}
              tone={first.tone}
            />
            {!props.finished && <ExampleRows step={step} />}
          </Tray>
        </Section>
      </div>
    </div>
  );
}

/** The sandboxes the team will have next: another branch's, a pull request's and an agent's. */
function ExampleRows(props: { step: OnboardingStep }) {
  const { step } = props;
  const vendors = useAgentVendors();
  const vendor = vendors.data?.[0];
  return (
    <>
      <PreviewRow on={false} name="fix-login" detail="You" status="Running" tone="success" />
      <PreviewRow
        on={step === "github"}
        name="fix-login-form"
        detail="pr-42.preview"
        status="Running"
        tone="success"
      >
        <Badge variant="secondary">
          <GitHubMark />
          Pull request #42
        </Badge>
      </PreviewRow>
      <PreviewRow
        on={step === "coding-agents"}
        name="add-search"
        detail="You"
        status="Running"
        tone="success"
      >
        <Badge variant="secondary">{vendor?.name ?? "Agent"}</Badge>
      </PreviewRow>
    </>
  );
}

/**
 * A sandbox's row as the Sandboxes page draws it, with its kind's badge, the children, beside its
 * name; dimmed unless this step is about it.
 */
function PreviewRow(props: {
  on: boolean;
  name: string;
  children?: ReactNode;
  detail: string;
  status: string;
  tone: Tone;
}) {
  return (
    <TrayRow>
      <div
        className="flex min-w-0 flex-1 items-center gap-3 opacity-35 transition-opacity duration-300 data-[on=true]:opacity-100"
        data-on={props.on}
      >
        <TrayRowText className="flex-1">
          <TrayRowTitle>
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate">{props.name}</span>
              {props.children}
            </span>
          </TrayRowTitle>
          <TrayRowDetail>{props.detail}</TrayRowDetail>
        </TrayRowText>
        <TrayRowState>
          <StatusDot tone={props.tone} />
          {props.status}
        </TrayRowState>
      </div>
    </TrayRow>
  );
}

/** The picked repository's card, fanned over the sandboxes it will have. */
function RepositoryArt(props: { repository: RepositoryDetails | undefined }) {
  const { repository } = props;
  const owner = repository?.owner ?? "your-org";
  const name = repository?.name ?? "your-app";
  return (
    <div inert className="relative grid h-full place-items-center overflow-hidden">
      <div className="absolute size-96 rounded-full bg-primary/15 blur-3xl" />
      <div className="relative h-56 w-96">
        <div className="absolute inset-0 translate-x-10 translate-y-6 rotate-6 rounded-2xl bg-background/60 ring-1 ring-border" />
        <div className="absolute inset-0 -translate-x-10 translate-y-6 -rotate-6 rounded-2xl bg-background/60 ring-1 ring-border" />
        <div className="absolute inset-0 grid content-between rounded-2xl bg-background p-6 shadow-2xl ring-1 ring-border">
          <div className="flex items-center gap-4">
            <Avatar size="lg">
              {repository !== undefined && (
                <AvatarImage src={`https://github.com/${owner}.png?size=96`} alt="" />
              )}
              <AvatarFallback>{owner.slice(0, 1).toUpperCase()}</AvatarFallback>
            </Avatar>
            <div className="grid min-w-0">
              <span className="truncate text-sm text-muted-foreground">{owner}</span>
              <span className="truncate font-heading text-2xl font-medium tracking-tight text-foreground">
                {name}
              </span>
            </div>
          </div>
          <div className="flex items-center justify-between text-sm">
            <span className="flex items-center gap-2 text-muted-foreground">
              <span className="size-4">
                <GitHubMark />
              </span>
              {repository?.defaultBranch ?? "main"}
            </span>
            <span className="flex gap-1.5">
              <StatusDot tone="success" />
              <StatusDot tone="success" />
              <StatusDot tone="success" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function Focus(props: { on: boolean; children: ReactNode }) {
  return (
    <div
      className="opacity-35 transition-opacity duration-300 data-[on=true]:opacity-100"
      data-on={props.on}
    >
      {props.children}
    </div>
  );
}

/** Where the sandboxes run: the connected provider while its base image builds, then built. */
function ProviderBadge(props: { connection: ConnectionDetails | undefined }) {
  const { connection } = props;
  if (connection === undefined) return <Badge variant="outline">Runs on your provider</Badge>;
  let tone: Tone = "progress";
  if (connection.baseImageStatus === ImageStatuses.Built) tone = "success";
  if (connection.baseImageStatus === ImageStatuses.Failed) tone = "danger";
  return (
    <Badge variant="outline">
      <StatusDot tone={tone} />
      Runs on {connection.providerName}
    </Badge>
  );
}

/** The service the example recipe names: the registry's first. */
const [EXAMPLE_SERVICE] = Object.values(Services);

/** What a recipe holds, line by line: what each line is for, beside the line. */
function Recipe(props: { repository: RepositoryDetails | undefined }) {
  const lines: ReadonlyArray<{ code: string; meaning: string }> = [
    { code: "size: medium", meaning: "Machine" },
    { code: "prepare: pnpm install", meaning: "Install" },
    { code: `services:\n  db: ${EXAMPLE_SERVICE}`, meaning: "Database" },
    { code: "processes:\n  web: pnpm dev\n  port: 5173", meaning: "App" },
  ];
  return (
    <Tray className="max-w-md">
      <TrayRow>
        <span className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
          <FolderGit2Icon aria-hidden="true" className="size-3.5" />
          {props.repository?.name ?? "your-app"}/.sbx/sbx.yaml
        </span>
      </TrayRow>
      {lines.map((line) => (
        <TrayRow key={line.meaning} variant="fact">
          <span className="text-muted-foreground">{line.meaning}</span>
          <code className="font-mono text-xs whitespace-pre text-foreground">{line.code}</code>
        </TrayRow>
      ))}
    </Tray>
  );
}
