import { StatusDot } from "@sbx/ui/components/status-dot";
import { StepMarker } from "@sbx/ui/components/step-marker";
import { Text } from "@sbx/ui/components/text";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

import { useSlug } from "../organizations/use-slug.ts";

/*
 * The end of Get started:
 *
 *      0 ms   "You're all set", or that the sandbox is starting, fades in where the step was; on
 *             the right, the app's picture fades to the person's own sandbox alone
 *   1600 ms   the picture grows into the Sandboxes page it was a picture of (`enter-app` in
 *             globals.css); without room for the picture, or with reduced motion, the page fades in
 */
const TIMING = { enterApp: 1600 };

/** Says the setup is done for a moment, then hands over to the app. */
export function FinishedSetup(props: { starting: boolean; onEnterApp: () => void }) {
  const slug = useSlug();
  const router = useRouter();
  const enterApp = useEffectEvent(props.onEnterApp);
  useEffect(() => {
    // Loaded meanwhile, so the picture grows into the page and not into its placeholders.
    void router.preloadRoute({ to: "/$slug/sandboxes", params: { slug } });
  }, [router, slug]);
  useEffect(() => {
    const timer = setTimeout(() => enterApp(), TIMING.enterApp);
    return () => clearTimeout(timer);
  }, []);
  let title = "You're all set";
  if (props.starting) title = "Your sandbox is starting";
  return (
    <div className="flex flex-1 animate-in items-center justify-center gap-3 duration-500 ease-out fade-in slide-in-from-bottom-2">
      {props.starting && <StatusDot tone="progress" />}
      {!props.starting && <StepMarker state="done" number={1} />}
      {/* oxlint-disable-next-line jsx-a11y/heading-has-content -- a render element: Text puts the title inside */}
      <Text variant="page-title" role="status" render={<h1 />}>
        {title}
      </Text>
    </div>
  );
}
