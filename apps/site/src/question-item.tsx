import { PlusIcon } from "lucide-react";

import { DocsLink } from "./docs-link.tsx";
import type { Question } from "./questions.ts";

export function QuestionItem(props: { question: Question }) {
  return (
    <details className="question group border-b border-border">
      <summary className="title-2 flex cursor-pointer list-none items-center justify-between gap-6 py-6 [&::-webkit-details-marker]:hidden">
        {props.question.question}
        <PlusIcon className="size-5 shrink-0 text-muted-foreground transition-transform duration-200 ease-settle group-open:rotate-45" />
      </summary>
      <div className="flex flex-col items-start gap-3 pb-6">
        <p className="body-3 max-w-xl text-muted-foreground">{props.question.answer}</p>
        <DocsLink href={props.question.docs} topic={props.question.question} />
      </div>
    </details>
  );
}
