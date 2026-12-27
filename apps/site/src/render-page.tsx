import "./site.css";
import { CookieConsent } from "@sbx/ui/components/cookie-consent";
import { StrictMode, type ReactNode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";

export function renderPage(reactNode: ReactNode) {
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");
  const applyColorScheme = () =>
    document.documentElement.classList.toggle("dark", prefersDark.matches);
  prefersDark.addEventListener("change", applyColorScheme);
  applyColorScheme();

  const root = document.getElementById("root");
  if (root === null) throw new Error("the page has no #root element");

  // The build renders the page into #root (vite.config.ts); `vp dev` leaves it empty.
  const page = <StrictMode>{reactNode}</StrictMode>;
  if (root.hasChildNodes()) hydrateRoot(root, page);
  else createRoot(root).render(page);

  // A root of its own: whether it asks is known only in the browser, so the build can't render it.
  const consentRoot = document.body.appendChild(document.createElement("div"));
  createRoot(consentRoot).render(
    <StrictMode>
      <CookieConsent privacyHref="/privacy" />
    </StrictMode>,
  );
}
