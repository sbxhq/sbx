/** The app host's paths that sbx's server answers; the others are the web app's. */
export const isServerPath = (path: string) =>
  path === "/health" || path === "/api" || path.startsWith("/api/");
