import { buttonVariants } from "@sbx/ui/components/button";
import { cn } from "cn";

import { DitherFigure } from "./dither-figure.tsx";
import { drawGround } from "./draw-ground.ts";
import { signUpUrl } from "./links.ts";
import { Reveal } from "./reveal.tsx";

export function ClosingCall() {
  return (
    <section className="overflow-hidden pt-24">
      <Reveal className="mx-auto flex max-w-6xl flex-col items-center px-6 text-center">
        <h2 className="heading-1 max-w-220">
          <span className="text-muted-foreground">Your agents already get their own branch.</span>{" "}
          Now give them their own environment.
        </h2>
        <a href={signUpUrl} className={cn(buttonVariants(), "button-md mt-8")}>
          Start for free
        </a>
      </Reveal>
      <DitherFigure draw={drawGround} moving className="mt-16 h-40 w-full md:h-56" />
    </section>
  );
}
