/**
 * Forwards `getsbx.com/ingest/*` to PostHog, so the landing page and the app send analytics to
 * sbx's own domain, which tracking protection doesn't block as it blocks posthog.com. The Worker
 * runs only for these paths (`run_worker_first` in wrangler.jsonc); every other path is an asset.
 */
const POSTHOG_API_HOST = "us.i.posthog.com";
const POSTHOG_ASSETS_HOST = "us-assets.i.posthog.com";

const posthogHostOf = (path: string) => {
  if (path.startsWith("/static/") || path.startsWith("/array/")) return POSTHOG_ASSETS_HOST;
  return POSTHOG_API_HOST;
};

export default {
  fetch: (request: Request) => {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/ingest/, "");
    const posthogUrl = new URL(`https://${posthogHostOf(path)}${path}${url.search}`);
    const headers = new Headers(request.headers);
    // getsbx.com's cookies are sbx's own; PostHog needs only the visitor's address for the country.
    headers.delete("cookie");
    const visitorAddress = request.headers.get("cf-connecting-ip");
    if (visitorAddress !== null) headers.set("x-forwarded-for", visitorAddress);
    return fetch(posthogUrl, {
      method: request.method,
      headers,
      body: request.body,
      redirect: "manual",
    });
  },
};
