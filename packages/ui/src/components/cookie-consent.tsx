import { useSyncExternalStore } from "react";

import { Button } from "@sbx/ui/components/button";
import { Card, CardContent } from "@sbx/ui/components/card";
import { answerConsent, consentSnapshot, subscribeToConsent } from "@sbx/ui/lib/analytics";

/** A small card in the corner; the page stays usable while it asks. */
export function CookieConsent({ privacyHref }: { privacyHref: string }) {
  const consent = useSyncExternalStore(subscribeToConsent, consentSnapshot);
  if (!consent.asking) return null;
  return (
    <Card
      size="sm"
      role="region"
      aria-label="Cookie consent"
      className="fixed bottom-4 left-4 z-50 w-[calc(100%-2rem)] max-w-sm shadow-lg"
    >
      <CardContent className="flex flex-col gap-3">
        <p className="text-muted-foreground">
          This site uses analytics cookies and session recordings. You may opt in or opt out.{" "}
          <a href={privacyHref} className="underline underline-offset-3 hover:text-foreground">
            Learn more<span className="sr-only"> about cookies on this site</span>
          </a>
        </p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => answerConsent("declined")}>
            Deny
          </Button>
          <Button variant="outline" size="sm" onClick={() => answerConsent("accepted")}>
            Accept
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
