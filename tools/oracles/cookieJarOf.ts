/**
 * The cookie jar a browser builds from a response's Set-Cookie headers, read as RFC 6265 §5.2–5.3
 * says, for the preview oracles to compare what the app sent with what the client got. It is the
 * model's own reading, written without sbx's or Effect's cookie code. It registers no tests.
 */

export type CookieJarEntry = {
  readonly name: string;
  readonly value: string;
  readonly path: string;
  /** The Domain attribute's host, or null for a host-only cookie. */
  readonly domain: string | null;
  readonly secure: boolean;
  readonly httpOnly: boolean;
  readonly sameSite: string | null;
  /** Max-Age in seconds, which wins over Expires, or Expires as milliseconds since the epoch. */
  readonly expiry: { readonly maxAge: number } | { readonly expires: number } | null;
};

/** RFC 6265 §5.1.4: the directory of the request's path. */
const defaultPathOf = (requestPath: string) => {
  if (!requestPath.startsWith("/")) return "/";
  const lastSlash = requestPath.lastIndexOf("/");
  if (lastSlash === 0) return "/";
  return requestPath.slice(0, lastSlash);
};

const SAME_SITE_VALUES = new Set(["lax", "strict", "none"]);

/** An attribute's lowercase name and its value, empty when it has none. */
const attributeOf = (attribute: string) => {
  const equals = attribute.indexOf("=");
  if (equals === -1) return [attribute.trim().toLowerCase(), ""];
  return [attribute.slice(0, equals).trim().toLowerCase(), attribute.slice(equals + 1).trim()];
};

/** One Set-Cookie header as a jar entry, or null when a browser ignores it (RFC 6265 §5.2 step 2). */
const entryOf = (setCookie: string, requestPath: string): CookieJarEntry | null => {
  const [pair = "", ...attributes] = setCookie.split(";");
  const equals = pair.indexOf("=");
  if (equals === -1) return null;
  const name = pair.slice(0, equals).trim();
  if (name === "") return null;
  let path = defaultPathOf(requestPath);
  let domain: string | null = null;
  let secure = false;
  let httpOnly = false;
  let sameSite: string | null = null;
  let maxAge: number | null = null;
  let expires: number | null = null;
  for (const attribute of attributes) {
    const [attributeName = "", attributeValue = ""] = attributeOf(attribute);
    if (attributeName === "path" && attributeValue.startsWith("/")) path = attributeValue;
    if (attributeName === "domain" && attributeValue !== "")
      domain = attributeValue.replace(/^\./u, "").toLowerCase();
    if (attributeName === "secure") secure = true;
    if (attributeName === "httponly") httpOnly = true;
    if (attributeName === "samesite" && SAME_SITE_VALUES.has(attributeValue.toLowerCase()))
      sameSite = attributeValue.toLowerCase();
    if (attributeName === "max-age" && /^-?\d+$/u.test(attributeValue))
      maxAge = Number(attributeValue);
    if (attributeName === "expires" && !Number.isNaN(Date.parse(attributeValue)))
      expires = Date.parse(attributeValue);
  }
  let expiry: CookieJarEntry["expiry"] = null;
  if (expires !== null) expiry = { expires };
  if (maxAge !== null) expiry = { maxAge };
  return {
    name,
    value: pair.slice(equals + 1).trim(),
    path,
    domain,
    secure,
    httpOnly,
    sameSite,
    expiry,
  };
};

/**
 * The jar after every header in order: a cookie with the name, domain and path of an earlier one
 * replaces it (RFC 6265 §5.3 step 11), so only the last of each is kept. Sorted, so two jars compare
 * as data whatever order their headers came in.
 */
export const cookieJarOf = (setCookies: ReadonlyArray<string>, requestPath: string) => {
  const jar = new Map<string, CookieJarEntry>();
  for (const setCookie of setCookies) {
    const entry = entryOf(setCookie, requestPath);
    if (entry === null) continue;
    jar.set(JSON.stringify([entry.name, entry.domain, entry.path]), entry);
  }
  return [...jar.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([, entry]) => entry);
};
