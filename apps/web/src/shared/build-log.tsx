import { ScrollArea } from "@sbx/ui/components/scroll-area";
import { Tray, TrayRow } from "@sbx/ui/components/tray";
import { useEffect, useRef } from "react";

/**
 * What a build printed, in the log's scroll area: it follows the newest line until you scroll up,
 * then stays where you left it.
 */
export function BuildLog(props: { label: string; log: string | undefined; empty: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => {
    const element = viewport.current;
    if (element === null || !following.current || props.log === undefined) return;
    element.scrollTop = element.scrollHeight;
  }, [props.log]);
  return (
    <Tray render={<div />}>
      <TrayRow render={<div />} variant="flush">
        <ScrollArea
          className="max-h-80"
          viewportProps={{
            ref: viewport,
            role: "log",
            "aria-label": props.label,
            tabIndex: 0,
            onScroll: (event) => {
              const element = event.currentTarget;
              following.current =
                element.scrollHeight - element.scrollTop - element.clientHeight < 24;
            },
          }}
        >
          <pre className="px-3 pt-2.5 pb-2.5 font-mono text-xs leading-6 whitespace-pre-wrap text-foreground">
            {(props.log ?? "") === "" && (
              <span className="font-sans text-sm text-muted-foreground">{props.empty}</span>
            )}
            {props.log}
          </pre>
        </ScrollArea>
      </TrayRow>
    </Tray>
  );
}
