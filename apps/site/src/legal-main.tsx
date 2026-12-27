import "./legal/legal.css";
import imprint from "./legal/imprint.md";
import privacy from "./legal/privacy.md";
import terms from "./legal/terms.md";
import { LegalPage } from "./legal-page.tsx";
import { renderPage } from "./render-page.tsx";

const legalPages = { terms, privacy, imprint };

const legalPage = Object.entries(legalPages).find(([name]) => name === document.body.dataset.page);
if (legalPage === undefined) throw new Error("the page's body names no legal page");

renderPage(<LegalPage html={legalPage[1]} />);
