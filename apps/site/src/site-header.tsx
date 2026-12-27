import { buttonVariants } from "@sbx/ui/components/button";
import { cn } from "cn";
import { useEffect, useState } from "react";

import { GitHubStars } from "./github-stars.tsx";
import { githubUrl, signInUrl, signUpUrl } from "./links.ts";
import { Logo } from "./logo.tsx";

const sections = [
  { href: "/#how-it-works", label: "How it works" },
  { href: "/#features", label: "Features" },
  { href: "/#pricing", label: "Pricing" },
  { href: "/docs", label: "Docs" },
];

export function SiteHeader() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  // Over the hero the bar has no background of its own; once the page moves, it gets one and a
  // line under it, so the sections never show through its links.
  useEffect(() => {
    const updateScrolled = () => setScrolled(window.scrollY > 8);
    updateScrolled();
    window.addEventListener("scroll", updateScrolled, { passive: true });
    return () => window.removeEventListener("scroll", updateScrolled);
  }, []);

  // The menu sits beside the bar, not in it: the bar's blur would make it the box the menu fills.
  return (
    <>
      <header
        className={cn(
          "fixed inset-x-0 top-0 z-40 border-b border-transparent transition-colors duration-300",
          scrolled && "border-border bg-background/80 backdrop-blur-xl",
        )}
      >
        <div className="relative z-10 mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-6 px-6">
          <div className="flex items-center gap-10">
            <Logo />
            <nav className="hidden items-center gap-6 md:flex">
              {sections.map((section) => (
                <a
                  key={section.href}
                  href={section.href}
                  className="title-4 text-muted-foreground transition-colors duration-300 hover:text-foreground"
                >
                  {section.label}
                </a>
              ))}
            </nav>
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden sm:contents">
              <GitHubStars />
            </span>
            <a
              href={signInUrl}
              className={cn(
                buttonVariants({ variant: "ghost" }),
                "button-sm hidden border-border sm:inline-flex",
              )}
            >
              Sign in
            </a>
            <a href={signUpUrl} className={cn(buttonVariants(), "button-sm")}>
              Get started
            </a>
            <button
              type="button"
              aria-label="Menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(!menuOpen)}
              className="relative z-50 flex size-8 items-center justify-center rounded-md md:hidden"
            >
              <MenuLines open={menuOpen} />
            </button>
          </div>
        </div>
      </header>
      {menuOpen && <MobileMenu onClose={() => setMenuOpen(false)} />}
    </>
  );
}

// Two lines that turn into a cross, so the button changes shape instead of swapping icons.
function MenuLines(props: { open: boolean }) {
  return (
    <span className="relative block h-3 w-4">
      <span
        className={cn(
          "absolute inset-x-0 top-0 h-0.5 rounded-full bg-foreground transition-transform duration-500 ease-settle",
          props.open && "translate-y-1.25 rotate-45",
        )}
      />
      <span
        className={cn(
          "absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-foreground transition-transform duration-500 ease-settle",
          props.open && "-translate-y-1.25 -rotate-45",
        )}
      />
    </span>
  );
}

const mobileLinks = [
  ...sections,
  { href: githubUrl, label: "GitHub" },
  { href: signInUrl, label: "Sign in" },
];

function MobileMenu(props: { onClose: () => void }) {
  return (
    <nav className="fixed inset-0 z-30 flex flex-col gap-2 bg-background/95 px-6 pt-24 backdrop-blur-2xl md:hidden">
      {mobileLinks.map((link, index) => (
        <a
          key={link.href}
          href={link.href}
          onClick={props.onClose}
          style={{ animationDelay: `${Math.min(index * 60, 400)}ms` }}
          className="heading-3 animate-in py-2 fill-mode-both fade-in slide-in-from-bottom-6 duration-500 ease-settle"
        >
          {link.label}
        </a>
      ))}
    </nav>
  );
}
