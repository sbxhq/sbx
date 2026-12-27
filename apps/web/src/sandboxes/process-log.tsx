import type { SandboxId } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Dialog, DialogContent, DialogTitle } from "@sbx/ui/components/dialog";
import { ScrollArea } from "@sbx/ui/components/scroll-area";
import { Text } from "@sbx/ui/components/text";
import { Terminal } from "@sbx/ui/components/terminal";
import { Maximize2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { type ProcessLogLine, useProcessLog } from "./use-process-log.ts";

const GROW_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";

const lessMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The window as the row's log, then as itself. It starts moved and clipped so its log covers the
 * row's log exactly, bottom-left corner on bottom-left corner, so the newest lines stay where they
 * were; the rest of the window, its title included, comes into view as the clip opens. Clipping
 * instead of scaling keeps the text sharp and unstretched while it grows.
 */
const growKeyframes = (
  rowLogHTMLElement: HTMLElement,
  windowLogHTMLElement: HTMLElement,
  popupHTMLElement: HTMLElement,
) => {
  const source = rowLogHTMLElement.getBoundingClientRect();
  const log = windowLogHTMLElement.getBoundingClientRect();
  const box = popupHTMLElement.getBoundingClientRect();
  const top = Math.max(0, log.bottom - source.height - box.top);
  const right = Math.max(0, box.right - log.left - source.width);
  const bottom = box.bottom - log.bottom;
  const left = log.left - box.left;
  return [
    {
      transform: `translate(${source.left - log.left}px, ${source.bottom - log.bottom}px)`,
      clipPath: `inset(${top}px ${right}px ${bottom}px ${left}px round 8px)`,
    },
    { transform: "translate(0px, 0px)", clipPath: "inset(0px 0px 0px 0px round 12px)" },
  ];
};

/**
 * A process's live log in its row, a terminal in both themes, with a button that grows it into a
 * window. Both show the one stream, so opening the window opens no second socket.
 */
export function ProcessLog(props: {
  sandboxId: SandboxId;
  processName: string;
  onOpenAgain: () => void;
}) {
  const processLog = useProcessLog(props.sandboxId, props.processName);
  const [expanded, setExpanded] = useState(false);
  const rowLog = useRef<HTMLDivElement>(null);
  const windowLog = useRef<HTMLDivElement>(null);
  // Each window grows once, when it mounts, not again whenever its ref is attached.
  const grownPopup = useRef<Element>(null);
  const popupAnimation = useRef<Animation>(null);
  const closing = useRef(false);
  const shrink = () => {
    // A second Escape or click while it shrinks changes nothing.
    if (closing.current) return;
    closing.current = true;
    // Closed while it still grows: run that same motion back, from where it is now.
    const growing = popupAnimation.current;
    if (growing?.playState === "running") {
      // Played backwards it ends at its start, so it holds there until the window unmounts.
      growing.effect?.updateTiming({ fill: "both" });
      growing.onfinish = () => setExpanded(false);
      growing.reverse();
      return;
    }
    const popup = windowLog.current?.closest("[data-slot=dialog-content]");
    if (
      rowLog.current === null ||
      windowLog.current === null ||
      !(popup instanceof HTMLElement) ||
      lessMotion()
    ) {
      setExpanded(false);
      return;
    }
    const keyframes = growKeyframes(rowLog.current, windowLog.current, popup).toReversed();
    popupAnimation.current = popup.animate(keyframes, {
      duration: 220,
      easing: GROW_EASING,
      fill: "forwards",
    });
    popupAnimation.current.onfinish = () => setExpanded(false);
  };
  const label = `${props.processName} log`;
  return (
    <>
      {!(processLog.stopped && processLog.lines.length === 0) && (
        <Terminal
          ref={rowLog}
          // While the window is open the log lives there; this one stays as the place it returns to.
          data-expanded={expanded}
          // Its height is fixed, so it holds its place while its lines render only in the window.
          className="relative mx-1 mb-1 h-72 data-[expanded=true]:invisible"
        >
          {!expanded && (
            <TerminalLines
              lines={processLog.lines}
              timed={processLog.timed}
              connected={processLog.connected}
              label={label}
            />
          )}
          <Button
            variant="secondary"
            size="icon-sm"
            className="absolute top-2 right-3"
            aria-label={`Expand the ${label}`}
            onClick={() => {
              closing.current = false;
              setExpanded(true);
            }}
          >
            <Maximize2Icon />
          </Button>
        </Terminal>
      )}
      {processLog.stopped && (
        <div className="flex flex-wrap items-center gap-3 px-3 pt-1.5 pb-2.5">
          <Text variant="title" className="min-w-48 flex-1">
            The log stopped.
          </Text>
          <Button variant="outline" onClick={props.onOpenAgain}>
            Open again
          </Button>
        </div>
      )}
      <Dialog
        open={expanded}
        onOpenChange={(open) => {
          if (!open) shrink();
        }}
      >
        <DialogContent
          padding="none"
          size="full"
          // It grows out of the row's log instead; the dialog's own zoom would fight that.
          animated={false}
        >
          <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)]">
            <div className="px-4 pt-4 pb-3">
              <DialogTitle mono>{props.processName}</DialogTitle>
            </div>
            <Terminal
              ref={(element) => {
                windowLog.current = element;
                const popup = element?.closest("[data-slot=dialog-content]");
                if (
                  element === null ||
                  rowLog.current === null ||
                  !(popup instanceof HTMLElement) ||
                  grownPopup.current === popup ||
                  lessMotion()
                ) {
                  return;
                }
                grownPopup.current = popup;
                popupAnimation.current = popup.animate(
                  growKeyframes(rowLog.current, element, popup),
                  {
                    duration: 320,
                    easing: GROW_EASING,
                  },
                );
              }}
              className="mx-1 mb-1 min-h-0"
            >
              <TerminalLines
                lines={processLog.lines}
                timed={processLog.timed}
                connected={processLog.connected}
                label={label}
              />
            </Terminal>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * The lines, following the newest until you scroll up. Long lines wrap: next to the time column
 * where the log has times, else under the line's start with a hanging indent. It fills the
 * block it is in, whose height is fixed, so arriving lines never resize anything.
 */
function TerminalLines(props: {
  lines: ReadonlyArray<ProcessLogLine>;
  timed: boolean;
  connected: boolean;
  label: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const lastScrollTop = useRef(0);
  const newestLineId = props.lines.at(-1)?.id;
  useEffect(() => {
    const element = viewport.current;
    if (element === null || !following.current || newestLineId === undefined) return;
    element.scrollTop = element.scrollHeight;
  }, [newestLineId]);
  return (
    <ScrollArea
      className="h-full"
      viewportProps={{
        ref: viewport,
        role: "log",
        "aria-label": props.label,
        tabIndex: 0,
        // Only a scroll up stops following: lines that arrive between two scroll events push the
        // bottom away without the person moving.
        onScroll: (event) => {
          const element = event.currentTarget;
          if (element.scrollHeight - element.scrollTop - element.clientHeight < 24) {
            following.current = true;
          } else if (element.scrollTop < lastScrollTop.current) {
            following.current = false;
          }
          lastScrollTop.current = element.scrollTop;
        },
      }}
    >
      <Text
        variant="code"
        render={<div />}
        data-timed={props.timed}
        className="grid gap-x-3 py-2 pr-12 pl-3 leading-4.5 data-[timed=true]:grid-cols-[auto_minmax(0,1fr)]"
      >
        {props.lines.length === 0 && !props.connected && <Text>Connecting…</Text>}
        {props.lines.length === 0 && props.connected && <Text>Nothing printed yet.</Text>}
        {props.lines.map((line) => {
          if (!props.timed) {
            return (
              <div key={line.id} className="pl-6 -indent-6 break-words whitespace-pre-wrap">
                {line.text}
              </div>
            );
          }
          return (
            <div key={line.id} className="contents">
              <span className="text-muted-foreground tabular-nums select-none">{line.time}</span>
              <span className="break-words whitespace-pre-wrap">{line.text}</span>
            </div>
          );
        })}
      </Text>
    </ScrollArea>
  );
}
