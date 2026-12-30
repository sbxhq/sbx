/**
 * The web app's build names each file in `/assets` after its content, so a browser keeps it and
 * never asks again. One this build doesn't have gets the app's page as its answer, which kept
 * under that name would break the app in that browser: it is a 404 instead.
 */
export const assetOf = async (request: Request, fetcher: Fetcher) => {
  const answer = await fetcher.fetch(request);
  if (!new URL(request.url).pathname.startsWith("/assets/")) return answer;
  if (answer.headers.get("content-type")?.startsWith("text/html") === true)
    return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  const kept = new Response(answer.body, answer);
  kept.headers.set("cache-control", "public, max-age=31536000, immutable");
  return kept;
};
