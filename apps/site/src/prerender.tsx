import imprint from "./legal/imprint.md";
import privacy from "./legal/privacy.md";
import terms from "./legal/terms.md";
import { LandingPage } from "./landing-page.tsx";
import { LegalPage } from "./legal-page.tsx";
import { questions } from "./questions.ts";

/**
 * What each HTML page renders, by file name. `vp build` renders them into the HTML
 * (vite.config.ts), so crawlers that run no JavaScript, AI search's included, read the whole
 * page; the browser then hydrates it.
 */
export const pages = {
  index: <LandingPage />,
  terms: <LegalPage html={terms} />,
  privacy: <LegalPage html={privacy} />,
  imprint: <LegalPage html={imprint} />,
};

/** Structured data the build adds to a page's head, made from what the page shows. */
export const structuredData: { [page: string]: object } = {
  index: {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: questions.map(({ question, answer, docs }) => ({
      "@type": "Question",
      name: question,
      acceptedAnswer: { "@type": "Answer", text: answer, url: `https://getsbx.com${docs}` },
    })),
  },
};
