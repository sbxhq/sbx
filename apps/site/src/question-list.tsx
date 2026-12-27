import { buttonVariants } from "@sbx/ui/components/button";
import { cn } from "cn";

import { DocsLink } from "./docs-link.tsx";
import { signUpUrl } from "./links.ts";
import { QuestionItem } from "./question-item.tsx";
import { questions } from "./questions.ts";
import { Reveal } from "./reveal.tsx";
import { SectionLabel } from "./section-label.tsx";

export function QuestionList() {
  return (
    <section id="questions" className="mx-auto max-w-6xl px-6 py-24">
      <Reveal className="mx-auto max-w-3xl">
        <SectionLabel>Questions</SectionLabel>
        <h2 className="heading-3">Things people ask</h2>
        <div className="mt-10 border-t border-border">
          {questions.map((question) => (
            <QuestionItem key={question.question} question={question} />
          ))}
        </div>
        <div className="mt-10 flex flex-wrap items-center gap-4">
          <a href={signUpUrl} className={cn(buttonVariants(), "button-md")}>
            Start for free
          </a>
          <DocsLink href="/docs" />
        </div>
      </Reveal>
    </section>
  );
}
