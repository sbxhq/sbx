import { analyticsRuns, openCookieSettings, subscribeToConsent } from "@sbx/ui/lib/analytics";
import { useSyncExternalStore } from "react";

import { Logo } from "./logo.tsx";

const links = [
  { href: "/docs", label: "Docs" },
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/imprint", label: "Imprint" },
];

export function SiteFooter() {
  // The build renders the page without analytics (render-page.tsx), so hydration starts there too.
  const cookieSettingsShown = useSyncExternalStore(
    subscribeToConsent,
    () => analyticsRuns,
    () => false,
  );
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-4 px-6 py-8 text-sm text-muted-foreground">
        <Logo loading="lazy" />
        <nav className="flex flex-wrap gap-x-6 gap-y-2 md:ml-auto">
          {links.map((link) => (
            <a key={link.href} href={link.href} className="hover:text-foreground">
              {link.label}
            </a>
          ))}
          {cookieSettingsShown && (
            <button type="button" onClick={openCookieSettings} className="hover:text-foreground">
              Cookie settings
            </button>
          )}
        </nav>
      </div>
    </footer>
  );
}
