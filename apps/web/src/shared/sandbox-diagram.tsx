import { LOCAL_CODING_AGENTS, ServiceRecipes, Services } from "@sbx/contract";
import { CodeIcon, type LucideIcon, MousePointer2Icon, TerminalIcon, ZapIcon } from "lucide-react";

import { SERVICE_ICONS } from "../services/service-icons.ts";

// Drawn on a 560 by 300 grid; everything sits on it by percentage, so the picture scales whole.
const WIDTH = 560;
const HEIGHT = 300;
const WINDOW = { left: 185, right: 375, top: 88, bottom: 206 };
const ROWS = [70, 130, 190, 250];
const LEFT_EDGE = WINDOW.left - 36;
const RIGHT_EDGE = WINDOW.right + 36;

const TONES = [
  { pill: "bg-background ring-border [&>span]:bg-chart-1", line: "text-chart-1" },
  { pill: "bg-background ring-border [&>span]:bg-chart-4", line: "text-chart-4" },
  { pill: "bg-background ring-border [&>span]:bg-chart-3", line: "text-chart-3" },
  { pill: "bg-background ring-border [&>span]:bg-warning", line: "text-warning" },
] as const;

// In the order of the agents a person runs.
const AGENT_ICONS = [TerminalIcon, CodeIcon, MousePointer2Icon, ZapIcon];

type Pill = {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly row: number;
  readonly tone: (typeof TONES)[number];
};

const pillsOf = (labels: ReadonlyArray<string>, icons: ReadonlyArray<LucideIcon>) =>
  labels.map((label, index): Pill => ({
    label,
    icon: icons[index] ?? CodeIcon,
    row: ROWS[index] ?? 0,
    tone: TONES[index % TONES.length] ?? TONES[0],
  }));

const AGENTS = pillsOf(
  LOCAL_CODING_AGENTS.map((codingAgent) => codingAgent.name),
  AGENT_ICONS,
);
// One pill per row, so only the first services sbx offered.
const DRAWN_SERVICES = Object.entries(Services).slice(0, ROWS.length);
const SERVICES = pillsOf(
  DRAWN_SERVICES.map(([name]) => name),
  DRAWN_SERVICES.map(([, serviceId]) => SERVICE_ICONS[ServiceRecipes[serviceId].kind]),
);
const PROCESSES = ["web", "api", "worker"];

// A pill's icon faces the window.
const SIDES = { left: "ps-3 pe-1", right: "flex-row-reverse ps-1 pe-3" } as const;

const percentOf = (value: number, of: number) => `${(value / of) * 100}%`;
const onWindow = (y: number) => Math.min(Math.max(y, WINDOW.top + 26), WINDOW.bottom - 14);

/**
 * What sbx does, as a picture: coding agents on the left work in a sandbox of the app, which gets
 * its own resource at each service on the right. The dashed lines march, and stand still with
 * reduced motion.
 */
export function SandboxDiagram() {
  return (
    <div aria-hidden="true" className="relative aspect-28/15 w-full max-w-2xl">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="absolute inset-0 size-full overflow-visible"
        fill="none"
      >
        {AGENTS.map((pill) => (
          <Connector key={pill.label} from={LEFT_EDGE} to={WINDOW.left} pill={pill} />
        ))}
        {SERVICES.map((pill) => (
          <Connector key={pill.label} from={RIGHT_EDGE} to={WINDOW.right} pill={pill} />
        ))}
      </svg>
      <div
        className="absolute grid grid-rows-[auto_1fr] overflow-hidden rounded-lg bg-background shadow-md ring-1 ring-border"
        style={{
          left: percentOf(WINDOW.left, WIDTH),
          top: percentOf(WINDOW.top, HEIGHT),
          width: percentOf(WINDOW.right - WINDOW.left, WIDTH),
          height: percentOf(WINDOW.bottom - WINDOW.top, HEIGHT),
        }}
      >
        <div className="flex items-center gap-1 border-b px-2.5 py-1.5">
          <span className="size-1.5 rounded-full bg-border" />
          <span className="size-1.5 rounded-full bg-border" />
          <span className="size-1.5 rounded-full bg-border" />
          <span className="flex-1 text-center text-xs text-muted-foreground">fix-login</span>
          <span className="size-1.5 rounded-full bg-success" />
        </div>
        <div className="grid content-center gap-1 px-3 font-mono text-xs">
          {PROCESSES.map((process) => (
            <span key={process} className="grid grid-cols-[4rem_auto] items-center">
              <span className="text-muted-foreground">{process}</span>
              <span className="flex items-center gap-1.5 text-foreground">
                <span className="size-1.5 rounded-full bg-success" />
                running
              </span>
            </span>
          ))}
        </div>
      </div>
      {AGENTS.map((pill) => (
        <PillChip key={pill.label} pill={pill} side="left" />
      ))}
      {SERVICES.map((pill) => (
        <PillChip key={pill.label} pill={pill} side="right" />
      ))}
    </div>
  );
}

/** A dashed elbow from a pill's edge to the window's, with a dot at each end. */
function Connector(props: { from: number; to: number; pill: Pill }) {
  const middle = (props.from + props.to) / 2;
  const pillMiddle = props.pill.row;
  const end = onWindow(pillMiddle);
  return (
    <g className={props.pill.tone.line}>
      <path
        d={`M ${props.from} ${pillMiddle} C ${middle} ${pillMiddle}, ${middle} ${end}, ${props.to} ${end}`}
        className="sbx-flow"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
      />
      <circle cx={props.from} cy={pillMiddle} r={2.5} fill="currentColor" />
      <circle cx={props.to} cy={end} r={2.5} fill="currentColor" />
    </g>
  );
}

function PillChip(props: { pill: Pill; side: "left" | "right" }) {
  const { pill } = props;
  let position: { left?: string; right?: string } = { left: percentOf(RIGHT_EDGE, WIDTH) };
  if (props.side === "left") position = { right: percentOf(WIDTH - LEFT_EDGE, WIDTH) };
  return (
    <span
      className={`absolute flex -translate-y-1/2 items-center gap-2 rounded-full py-1 text-sm font-medium whitespace-nowrap text-foreground ring-1 ${pill.tone.pill} ${SIDES[props.side]}`}
      style={{ ...position, top: percentOf(pill.row, HEIGHT) }}
    >
      {pill.label}
      <span className="grid size-6 place-items-center rounded-full text-background">
        <pill.icon className="size-3.5" />
      </span>
    </span>
  );
}
