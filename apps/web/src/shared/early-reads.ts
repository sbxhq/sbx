import { ORGANIZATION_HEADER, type OrganizationId } from "@sbx/contract";

type EarlyRead = {
  readonly headers: { readonly [ORGANIZATION_HEADER]?: string };
  readonly answer: Promise<Response | null>;
};

declare global {
  /** What `index.html` asked for before the app's code ran, by path. */
  var sbxEarlyReads: Record<string, EarlyRead> | undefined;
}

/** After this long an unused answer is old news, as for the query cache. */
const FRESH_FOR = 30_000;

/** Which organization the next page load may read for before its code has run. */
export const rememberOpenedOrganization = (slug: string, organizationId: OrganizationId) => {
  try {
    localStorage.setItem("sbx-opened-organization", JSON.stringify({ slug, id: organizationId }));
  } catch {
    // Without storage, the next load reads as it goes.
  }
};

const takeEarlyRead = (path: string, organizationId: string | null) => {
  const reads = globalThis.sbxEarlyReads;
  const earlyRead = reads?.[path];
  if (reads === undefined || earlyRead === undefined) return undefined;
  if ((earlyRead.headers[ORGANIZATION_HEADER] ?? null) !== organizationId) return undefined;
  delete reads[path];
  if (performance.now() > FRESH_FOR) return undefined;
  return earlyRead.answer;
};

/** What was read for one person is never handed to the next who signs in here. */
export const forgetEarlyReads = () => {
  globalThis.sbxEarlyReads = undefined;
};

/**
 * `fetch`, except that the first read of a path `index.html` already asked for, for the same
 * organization, gets that answer. One that failed is asked again.
 */
export const fetchWithEarlyReads: typeof globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  if (request.method === "GET") {
    const { pathname, search } = new URL(request.url);
    if (search === "") {
      const answer = await takeEarlyRead(pathname, request.headers.get(ORGANIZATION_HEADER));
      if (answer?.ok === true) return answer;
    }
  }
  return globalThis.fetch(input, init);
};
