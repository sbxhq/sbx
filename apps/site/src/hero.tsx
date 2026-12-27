import { buttonVariants } from "@sbx/ui/components/button";
import { cn } from "cn";

import { DitherLandscape } from "./dither-landscape.tsx";
import { signUpUrl } from "./links.ts";

export function Hero() {
  return (
    <section className="hero-height relative isolate overflow-hidden">
      <DitherLandscape className="hero-landscape absolute inset-0 -z-10 size-full" />
      <div className="mx-auto w-full max-w-6xl px-6 pt-28 sm:pt-36 md:pt-44">
        <h1 className="max-w-3xl text-4xl leading-none font-semibold tracking-tight sm:text-5xl md:text-6xl xl:text-7xl">
          <span className="block text-primary">Branch your</span>
          <span className="block text-primary">environment,</span>
          <span className="block">not just your code</span>
        </h1>
        <p className="mt-6 max-w-xl text-lg text-muted-foreground sm:text-xl">
          A full copy of your environment for every coding agent. Your cloud, your keys.
        </p>
        <a href={signUpUrl} className={cn(buttonVariants(), "button-md mt-8 sm:mt-10")}>
          Start for free
        </a>
      </div>
    </section>
  );
}
