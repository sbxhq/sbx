import { cn } from "cn";
import { SquareTerminal } from "lucide-react";

import { Reveal } from "./reveal.tsx";
import { SectionLabel } from "./section-label.tsx";
import { LogoMark } from "./logo-mark.tsx";
import { serviceGroups } from "./service-groups.ts";

function ServiceGroups() {
  return (
    <ul className="grid gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-2">
      {serviceGroups.map((group) => (
        <li key={group.label} className="flex flex-col gap-4 bg-card px-4 py-4">
          <h4 className="text-sm font-medium">{group.label}</h4>
          <ul className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
            {group.services.map((service) => (
              <li key={service.id} className="flex items-center gap-2.5 text-sm">
                <LogoMark file={`${service.id}.png`} />
                {service.name}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

const providers = [
  { id: "e2b", file: "e2b.png", name: "E2B" },
  { id: "daytona", file: "daytona.png", name: "Daytona" },
  { id: "modal", file: "modal.png", name: "Modal" },
  { id: "boat", file: "boat.png", name: "Boat" },
  { id: "sprites", file: "sprites.png", name: "Sprites" },
  { id: "superserve", file: "superserve.png", name: "Superserve" },
  { id: "instabox", file: "instabox.png", name: "InstaBox" },
  { id: "vercel", file: "vercel.png", name: "Vercel" },
  { id: "boxd", file: "boxd.png", name: "boxd" },
  { id: "sailboxes", file: "sailboxes.png", name: "Sailboxes" },
  { id: "beam", file: "beam.png", name: "Beam" },
];
const agents = [
  { id: "claude", file: "claude.svg", name: "Claude Code" },
  { id: "codex", file: "codex.svg", name: "Codex" },
  { id: "amp", file: "amp.png", name: "Amp" },
];

function LogoWall(props: {
  logos: ReadonlyArray<{ id: string; file: string; name: string }>;
  className: string;
  children?: React.ReactNode;
}) {
  return (
    <ul
      className={cn(
        "grid gap-px overflow-hidden rounded-xl border border-border bg-border",
        props.className,
      )}
    >
      {props.logos.map((logo) => (
        <li key={logo.id} className="flex items-center gap-3 bg-card px-4 py-4 text-sm font-medium">
          <LogoMark file={logo.file} />
          {logo.name}
        </li>
      ))}
      {props.children}
    </ul>
  );
}

const pullRequests = [
  { number: 128, branch: "new-checkout", ready: true },
  { number: 127, branch: "fix-login", ready: true },
  { number: 126, branch: "search-filters", ready: true },
  { number: 125, branch: "dark-mode", ready: false },
];

// Each open pull request, with its sandbox's preview: the rows line up with the tiles beside it.
function PullRequestList() {
  return (
    <ul className="grid gap-px overflow-hidden rounded-xl border border-border bg-border">
      {pullRequests.map((pullRequest) => (
        <li
          key={pullRequest.number}
          className="flex items-center gap-3 bg-card px-4 py-4 text-sm font-medium"
        >
          <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center">
            <span className={cn("size-2 bg-primary", !pullRequest.ready && "animate-pulse")} />
          </span>
          <span className="text-muted-foreground">#{pullRequest.number}</span>
          <span className="truncate font-mono">{pullRequest.branch}</span>
          <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
            {pullRequest.ready && "Preview ↗"}
            {!pullRequest.ready && "Starting"}
          </span>
        </li>
      ))}
    </ul>
  );
}

function AgentWall() {
  return (
    <LogoWall logos={agents} className="grid-cols-1">
      <li className="flex items-center gap-3 bg-card px-4 py-4 text-sm font-medium">
        <SquareTerminal aria-hidden="true" className="size-6" />
        Any agent over SSH
      </li>
    </LogoWall>
  );
}

const tiles = [
  {
    title: "Branch any service",
    body: <ServiceGroups />,
    wide: true,
  },
  {
    title: "Bring your own compute",
    body: <LogoWall logos={providers} className="grid-cols-2" />,
    wide: false,
  },
  { title: "A preview for every pull request", body: <PullRequestList />, wide: false },
  { title: "Hand it to your agent", body: <AgentWall />, wide: false },
];

export function FeatureGrid() {
  return (
    <section id="features" className="mx-auto max-w-6xl px-6 py-24">
      <Reveal>
        <SectionLabel>What you get</SectionLabel>
        <h2 className="heading-3 max-w-160">The whole environment, for every sandbox</h2>
        <div className="mt-12 grid gap-4 lg:grid-cols-3">
          {tiles.map((tile) => (
            <article
              key={tile.title}
              className={cn(
                "flex flex-col gap-8 rounded-2xl border border-border bg-card p-6",
                tile.wide && "lg:col-span-3",
              )}
            >
              <h3 className="title-2">{tile.title}</h3>
              <div className="mt-auto">{tile.body}</div>
            </article>
          ))}
        </div>
      </Reveal>
    </section>
  );
}
