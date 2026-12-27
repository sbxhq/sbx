import { ClosingCall } from "./closing-call.tsx";
import { FeatureGrid } from "./feature-grid.tsx";
import { Hero } from "./hero.tsx";
import { HowItWorks } from "./how-it-works.tsx";
import { PlanList } from "./plan-list.tsx";
import { QuestionList } from "./question-list.tsx";
import { SiteFooter } from "./site-footer.tsx";
import { SiteHeader } from "./site-header.tsx";

export function LandingPage() {
  return (
    <div className="flex min-h-svh flex-col">
      <SiteHeader />
      <main className="flex-1">
        <Hero />
        <HowItWorks />
        <FeatureGrid />
        <PlanList />
        <QuestionList />
        <ClosingCall />
      </main>
      <SiteFooter />
    </div>
  );
}
