import { createGetUrl } from "fumadocs-core/source";

export const appName = "sbx";
/** Where the docs are served; canonical URLs, OG tags and the sitemap use it. */
export const siteUrl = "https://getsbx.com";
export const docsRoute = "/docs";
const docsImageRoute = "/docs/og";

const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, "image.webp"];

  return { segments, url: getImageUrl(segments, page.locale) };
}
