import { buttonVariants } from "@sbx/ui/components/button";
import { cn } from "cn";

import { DitherLandscape } from "./dither-landscape.tsx";
import { DocsLink } from "./docs-link.tsx";
import { signUpUrl } from "./links.ts";

export function Hero() {
  return (
    <section className="hero-height relative isolate overflow-hidden">
      <DitherLandscape className="hero-landscape absolute inset-0 -z-10 size-full" />
      <div className="mx-auto w-full max-w-6xl px-6 pt-28 sm:pt-36 md:pt-44">
        <h1 className="max-w-3xl text-4xl leading-none font-semibold tracking-tight sm:text-5xl xl:text-6xl">
          <span className="block">Turns any sandbox&nbsp;into</span>
          <span className="block text-primary">your dev environment</span>
        </h1>
        <p className="mt-6 max-w-xl text-lg text-pretty text-muted-foreground sm:text-xl">
          Write a recipe once. sbx sets up the rest.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-4 sm:mt-10">
          <a href={signUpUrl} className={cn(buttonVariants(), "button-md")}>
            Start for free
          </a>
          <DocsLink href="/docs" />
        </div>
      </div>
    </section>
  );
}
