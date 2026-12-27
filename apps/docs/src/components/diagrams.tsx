import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/*
 * Diagrams drawn in HTML with the theme's colors, so they follow light and dark, stay sharp and
 * keep their text selectable. Each one is a component the pages place by name.
 */

type Tone = "plain" | "accent" | "success" | "danger" | "quiet";

const TONES: { readonly [T in Tone]: string } = {
  plain: "border-border bg-background",
  accent: "border-primary/40 bg-primary/5",
  success: "border-success/40 bg-success/5",
  danger: "border-destructive/40 bg-destructive/5",
  quiet: "border-dashed border-border bg-background",
};

function Frame(props: { label: string; children: ReactNode; minWidth?: string }) {
  return (
    <figure
      role="img"
      aria-label={props.label}
      // oxlint-disable-next-line shadcn/no-unknown-classes -- Fumadocs' typography skips what sits inside .not-prose
      className="not-prose my-6 overflow-x-auto rounded-xl border bg-card p-5 sm:p-6"
    >
      <div className={cn("flex flex-col gap-5", props.minWidth ?? "min-w-160")}>
        {props.children}
      </div>
    </figure>
  );
}

function Box(props: {
  title: ReactNode;
  detail?: ReactNode;
  tone?: Tone;
  mono?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-lg border px-3 py-2 text-sm",
        TONES[props.tone ?? "plain"],
        props.className,
      )}
    >
      <div className={cn("font-medium text-foreground", props.mono && "font-mono text-code")}>
        {props.title}
      </div>
      {props.detail !== undefined && (
        <div className="mt-0.5 text-xs leading-5 text-muted-foreground">{props.detail}</div>
      )}
    </div>
  );
}

function Arrow(props: { label?: string }) {
  return (
    <div className="flex shrink-0 flex-col items-center gap-0.5 px-1 text-muted-foreground">
      {props.label !== undefined && (
        <span className="text-diagram-label leading-none whitespace-nowrap">{props.label}</span>
      )}
      <svg width="28" height="10" viewBox="0 0 28 10" aria-hidden="true" className="block">
        <path d="M0 5h25M21 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    </div>
  );
}

/** A box on the left and a column of boxes it leads to, joined by one bracket. */
function Fan(props: { from: ReactNode; to: ReadonlyArray<ReactNode>; label?: string }) {
  return (
    <div className="flex items-center">
      {props.from}
      <Arrow label={props.label} />
      <div className="flex flex-col gap-2 border-l border-muted-foreground/40 py-1 pl-3">
        {props.to.map((target, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- a fixed list drawn once
          <div key={index} className="flex items-center gap-2">
            <span className="h-px w-3 bg-muted-foreground/40" aria-hidden="true" />
            {target}
          </div>
        ))}
      </div>
    </div>
  );
}

export function HowSbxWorks() {
  return (
    <Frame label="Your repository and its recipe build one template at your provider. Every branch, pull request and agent session gets its own sandbox from it, with a VM, a database branch and a preview.">
      <Fan
        from={
          <div className="flex items-center">
            <Box title="Repository" detail="acme/web on GitHub" />
            <Arrow />
            <Box title="Recipe" detail=".sbx/ in the repository" tone="accent" />
            <Arrow label="Built once" />
            <Box title="Template" detail="at your provider" />
          </div>
        }
        to={[
          <Box key="main" title="Sandbox on main" detail="VM · database branch · preview" />,
          <Box key="fix" title="Sandbox on fix-login" detail="VM · database branch · preview" />,
          <Box
            key="pr"
            title="Sandbox for pull request #42"
            detail="VM · database branch · preview"
          />,
          <Box
            key="agent"
            title="Sandbox for an agent session"
            detail="VM · database branch · preview"
          />,
        ]}
      />
    </Frame>
  );
}

export function AgentSessions() {
  return (
    <Frame label="A coding agent's cloud session asks sbx for a sandbox. sbx makes one from the repository's template, with the app running, and starts the agent's runner in it. Archiving or leaving the session idle pauses the sandbox.">
      <div className="flex items-center">
        <Box title="Agent session" detail="Amp thread, Claude Code session" />
        <Arrow label="Asks sbx" />
        <Box title="sbx" detail="starts a sandbox from the template" tone="accent" />
        <Arrow />
        <Box title="Sandbox" detail="the agent, your running app, previews" tone="success" />
        <Arrow label="Archived or idle" />
        <Box title="Paused" />
      </div>
    </Frame>
  );
}

export function RemoteAccess() {
  return (
    <Frame label="An app on your machine, such as T3 Code, VS Code, Cursor, Zed or a terminal, connects over SSH through sbx, which checks that the sandbox is yours and wakes it, to the sandbox with your checkout and running app.">
      <div className="flex items-center">
        <Box title="Your machine" detail="T3 Code, VS Code, Cursor, Zed, a terminal" />
        <Arrow label="ssh" />
        <Box title="sbx" detail="checks it's yours, wakes it" tone="accent" />
        <Arrow />
        <Box title="Sandbox" detail="your checkout, the running app" tone="success" />
      </div>
    </Frame>
  );
}

/*
 * Flat diagrams drawn as SVG on a fixed grid: a node is a rounded box with one short label, an edge
 * a straight line with a head and at most a few words. They scale with the page and keep the theme.
 */

type NodeTone = "plain" | "success" | "danger";

const NODE_TONES: { readonly [T in NodeTone]: string } = {
  plain: "fill-card stroke-border",
  success: "fill-success/10 stroke-success/60",
  danger: "fill-destructive/10 stroke-destructive/50",
};

function Svg(props: { label: string; width: number; height: number; children: ReactNode }) {
  return (
    <figure
      // oxlint-disable-next-line shadcn/no-unknown-classes -- Fumadocs' typography skips what sits inside .not-prose
      className="not-prose my-6 rounded-xl border bg-card p-4 sm:p-6"
    >
      <svg
        role="img"
        aria-label={props.label}
        viewBox={`0 0 ${props.width} ${props.height}`}
        className="mx-auto block h-auto w-full"
        style={{ maxWidth: props.width }}
      >
        {props.children}
      </svg>
    </figure>
  );
}

function Node(props: {
  x: number;
  y: number;
  width: number;
  label: string;
  tone?: NodeTone;
  mono?: boolean;
}) {
  return (
    <g>
      <rect
        x={props.x}
        y={props.y}
        width={props.width}
        height={40}
        rx={8}
        strokeWidth={1}
        className={NODE_TONES[props.tone ?? "plain"]}
      />
      <text
        x={props.x + props.width / 2}
        y={props.y + 25}
        textAnchor="middle"
        className={cn("fill-foreground text-diagram font-medium", props.mono && "font-mono")}
      >
        {props.label}
      </text>
    </g>
  );
}

/** A straight edge from one point to another, its head at the end, and a label beside its middle. */
function Edge(props: {
  from: readonly [number, number];
  to: readonly [number, number];
  label?: string;
  labelAt?: readonly [number, number];
  labelAnchor?: "start" | "middle";
}) {
  const [x1, y1] = props.from;
  const [x2, y2] = props.to;
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const head = (turn: number) =>
    `${x2 - 7 * Math.cos(angle + turn)},${y2 - 7 * Math.sin(angle + turn)}`;
  return (
    <g className="text-muted-foreground">
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="currentColor" strokeWidth={1.25} />
      <polygon points={`${x2},${y2} ${head(0.45)} ${head(-0.45)}`} fill="currentColor" />
      {props.label !== undefined && props.labelAt !== undefined && (
        <text
          x={props.labelAt[0]}
          y={props.labelAt[1]}
          textAnchor={props.labelAnchor ?? "middle"}
          className="fill-muted-foreground text-diagram-label"
        >
          {props.label}
        </text>
      )}
    </g>
  );
}

function Bracket(props: { x: number; width: number; y: number; label: string }) {
  const { x, width, y } = props;
  return (
    <g className="text-muted-foreground">
      <path d={`M${x} ${y - 6}v6h${width}v-6`} fill="none" stroke="currentColor" strokeWidth={1} />
      <text
        x={x + width / 2}
        y={y + 18}
        textAnchor="middle"
        className="fill-muted-foreground text-diagram-label"
      >
        {props.label}
      </text>
    </g>
  );
}

export function RecipeFlow() {
  return (
    <Svg
      label="The Dockerfile and prepare run once, into the template. Every time a sandbox starts, setup runs, then the processes, and the sandbox is running."
      width={640}
      height={100}
    >
      <Node x={0} y={10} width={100} label="Dockerfile" mono />
      <Edge from={[100, 30]} to={[128, 30]} />
      <Node x={130} y={10} width={100} label="prepare" mono />
      <Edge from={[230, 30]} to={[258, 30]} />
      <Node x={260} y={10} width={100} label="setup" mono />
      <Edge from={[360, 30]} to={[388, 30]} />
      <Node x={390} y={10} width={100} label="processes" mono />
      <Edge from={[490, 30]} to={[518, 30]} />
      <Node x={520} y={10} width={100} label="Running" tone="success" />
      <Bracket x={0} width={230} y={72} label="Once, into the template" />
      <Bracket x={260} width={360} y={72} label="Every time a sandbox starts" />
    </Svg>
  );
}

export function SandboxStates() {
  return (
    <Svg
      label="A sandbox starts, then runs, or fails when its VM can't start. A running sandbox pauses when unused or paused, and runs again on a preview, SSH or Resume. When setup or the app fails, the VM keeps running."
      width={640}
      height={205}
    >
      <circle cx={14} cy={40} r={6} className="fill-muted-foreground" />
      <Edge from={[20, 40]} to={[48, 40]} />
      <Node x={50} y={20} width={120} label="Starting" />
      <Edge from={[170, 40]} to={[268, 40]} label="App is up" labelAt={[219, 32]} />
      <Node x={270} y={20} width={120} label="Running" tone="success" />
      <Edge from={[390, 32]} to={[488, 32]} label="Unused, or pause" labelAt={[439, 24]} />
      <Edge from={[490, 48]} to={[392, 48]} label="Preview, SSH, resume" labelAt={[441, 70]} />
      <Node x={490} y={20} width={120} label="Paused" />
      <Edge
        from={[110, 60]}
        to={[110, 158]}
        label="VM can't start"
        labelAt={[118, 113]}
        labelAnchor="start"
      />
      <Node x={50} y={160} width={120} label="Failed" tone="danger" />
      <Edge
        from={[330, 60]}
        to={[330, 158]}
        label="Setup or app fails"
        labelAt={[338, 113]}
        labelAnchor="start"
      />
      <Node x={270} y={160} width={120} label="App failed" tone="danger" />
    </Svg>
  );
}
