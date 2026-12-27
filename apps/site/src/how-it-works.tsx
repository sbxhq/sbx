import { cn } from "cn";
import { CheckIcon, FileIcon, FolderGit2Icon, FolderIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Reveal } from "./reveal.tsx";
import { SectionLabel } from "./section-label.tsx";

const steps = [
  { title: "Connect a repository", seconds: 3 },
  { title: "Your agent writes the recipe", seconds: 4 },
  { title: "Every sandbox runs it", seconds: 4.5 },
];

const recipe = [
  "size: medium",
  "prepare: bun install",
  "setup: bun run db:migrate",
  "processes:",
  "  web: bun run dev",
  "  worker: bun run worker",
  "services:",
  "  db: neon",
];

const files = ["src", "package.json", "drizzle.config.ts"];

const sandboxes = ["checkout-redesign", "fix-login", "pull-request-128"];

type StageProps = { step: number; lit: boolean };

const delay = (milliseconds: number) => ({ animationDelay: `${milliseconds}ms` });

// One stage of the flow: the step it belongs to plays its entrance, the others stay readable but dim.
function Stage(props: { lit: boolean; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-background transition-opacity duration-300 ease-out",
        !props.lit && "opacity-40",
      )}
    >
      {props.children}
    </div>
  );
}

function StageTitle(props: { children: React.ReactNode }) {
  return (
    <p className="flex items-center gap-2 border-b border-border px-4 py-3 font-mono text-xs">
      {props.children}
    </p>
  );
}

// Lines from the left edge to the middle of each of `count` rows, drawn in when `drawn` turns on.
function Connector(props: { count: number; drawn: boolean }) {
  const ends = Array.from(
    { length: props.count },
    (_, index) => ((index + 0.5) / props.count) * 100,
  );
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 40 100"
      preserveAspectRatio="none"
      className={cn(
        "hidden h-full w-10 text-border md:block",
        props.drawn && "draw-in text-primary",
      )}
    >
      {ends.map((end) => (
        <path
          key={end}
          d={`M0 50 C 20 50, 20 ${end}, 40 ${end}`}
          fill="none"
          stroke="currentColor"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

const mappings = [
  { lines: [3, 4], chip: 0 },
  { lines: [5], chip: 1 },
  { lines: [6, 7], chip: 2 },
];
const chips = ["web ↗", "worker", "db branch"];

function RepositoryStage(props: { step: number; lit: boolean }) {
  return (
    <Stage lit={props.lit}>
      <StageTitle>
        <FolderGit2Icon aria-hidden="true" className="size-4" />
        acme/storefront
        <span
          className={cn("ml-auto flex items-center gap-1", props.step === 0 && "step-in")}
          style={delay(900)}
        >
          <CheckIcon aria-hidden="true" className="size-3.5 text-primary" />
          Connected
        </span>
      </StageTitle>
      <ul className="space-y-2.5 p-4 font-mono text-sm">
        {files.map((file, index) => (
          <li
            key={file}
            className={cn("flex items-center gap-2", props.step === 0 && "step-in")}
            style={delay(index * 100)}
          >
            {index === 0 && <FolderIcon aria-hidden="true" className="size-4" />}
            {index > 0 && <FileIcon aria-hidden="true" className="size-4" />}
            {file}
          </li>
        ))}
        <li
          className={cn("flex items-center gap-2", props.step === 1 && "step-in text-primary")}
          style={delay(1200)}
        >
          <FileIcon aria-hidden="true" className="size-4" />
          .sbx/sbx.yaml
        </li>
      </ul>
    </Stage>
  );
}

function RecipeStage(props: StageProps & { lineLit: (line: number) => boolean }) {
  return (
    <Stage lit={props.lit}>
      <StageTitle>
        <FileIcon aria-hidden="true" className="size-4" />
        .sbx/sbx.yaml
      </StageTitle>
      <pre className="p-4 font-mono text-sm leading-relaxed">
        {recipe.map((line, index) => (
          <span
            key={line}
            className={cn(
              "-mx-1 block rounded-sm px-1 transition-colors duration-200 ease-out",
              props.step === 1 && "step-in",
              props.lineLit(index) && "bg-primary/10 text-primary",
            )}
            style={delay(index * 120)}
          >
            {line}
          </span>
        ))}
      </pre>
    </Stage>
  );
}

function SandboxStack(props: StageProps & { chipLit: (chip: number) => boolean }) {
  return (
    <ul className="flex flex-col justify-between gap-3">
      {sandboxes.map((branch, index) => (
        <li
          key={branch}
          className={cn(props.step === 2 && "step-in")}
          style={delay(400 + index * 250)}
        >
          <Stage lit={props.lit}>
            <StageTitle>
              <span aria-hidden="true" className="size-2 bg-primary" />
              {branch}
            </StageTitle>
            <p className="flex gap-2 px-4 py-3 font-mono text-xs whitespace-nowrap">
              {chips.map((chip, chipIndex) => (
                <span
                  key={chip}
                  className={cn(
                    "rounded-md border border-border px-2 py-1 transition-colors duration-200 ease-out",
                    props.chipLit(chipIndex) && "border-primary text-primary",
                  )}
                >
                  {chip}
                </span>
              ))}
            </p>
          </Stage>
        </li>
      ))}
    </ul>
  );
}

// While the sandboxes show, each part of the recipe lights up together with what it became in
// every sandbox: one file, the same environment in each of them.
function Flow(props: { step: number }) {
  const [mapping, setMapping] = useState(-1);
  useEffect(() => {
    if (props.step !== 2) return;
    let index = -1;
    const interval = setInterval(() => {
      index = (index + 1) % mappings.length;
      setMapping(index);
    }, 1100);
    return () => clearInterval(interval);
  }, [props.step]);
  const lineLit = (line: number) =>
    props.step === 2 && mappings[mapping]?.lines.includes(line) === true;
  const chipLit = (chip: number) => props.step === 2 && mappings[mapping]?.chip === chip;
  const stage = (index: number) => ({ step: props.step, lit: props.step === index });
  return (
    <div className="grid gap-4 md:grid-cols-[1fr_auto_1.1fr_auto_1.2fr] md:gap-0">
      <div className="flex flex-col justify-center">
        <RepositoryStage {...stage(0)} />
      </div>
      <Connector count={1} drawn={props.step >= 1} />
      <div className="flex flex-col justify-center">
        <RecipeStage {...stage(1)} lineLit={lineLit} />
      </div>
      <Connector count={sandboxes.length} drawn={props.step === 2} />
      <SandboxStack {...stage(2)} chipLit={chipLit} />
    </div>
  );
}

// The steps play in turn while the section is on screen; picking one starts its turn over.
export function HowItWorks() {
  const sectionRef = useRef<HTMLElement>(null);
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(false);
  const step = steps[active];

  useEffect(() => {
    const section = sectionRef.current;
    if (section === null) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const observer = new IntersectionObserver((entries) => {
      setPlaying(entries.some((entry) => entry.isIntersecting));
    });
    observer.observe(section);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!playing || step === undefined) return;
    const timeout = setTimeout(
      () => setActive((current) => (current + 1) % steps.length),
      step.seconds * 1000,
    );
    return () => clearTimeout(timeout);
  }, [playing, step]);

  return (
    <section ref={sectionRef} id="how-it-works" className="mx-auto max-w-6xl px-6 py-24">
      <Reveal>
        <SectionLabel>How it works</SectionLabel>
        <h2 className="heading-3 max-w-160">One file describes your whole app</h2>
        <ol className="mt-10 grid gap-2 md:grid-cols-3 md:gap-4">
          {steps.map((each, index) => (
            <li key={each.title}>
              <button
                type="button"
                onClick={() => setActive(index)}
                aria-pressed={active === index}
                className={cn(
                  "flex w-full flex-col gap-3 text-left text-muted-foreground transition-colors hover:text-foreground",
                  active === index && "text-foreground",
                )}
              >
                <span className="relative h-px w-full overflow-hidden bg-border">
                  {active === index && (
                    <span
                      key={`${active}-${String(playing)}`}
                      className={cn("absolute inset-0 bg-primary", playing && "step-progress")}
                      style={{ animationDuration: `${each.seconds}s` }}
                    />
                  )}
                </span>
                <span className="flex items-center gap-3">
                  <span className="caption-4 font-mono">{index + 1}</span>
                  <span className="title-3">{each.title}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
        <div key={active} className="mt-8 rounded-2xl border border-border bg-card p-4 md:p-6">
          <Flow step={active} />
        </div>
      </Reveal>
    </section>
  );
}
