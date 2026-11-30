import { createHash, timingSafeEqual } from "node:crypto";

// ---------------------------------------------------------------------------
// Who may call the MCP server (app/api/mcp/route.ts): a caller with a key.
//
// MCP_API_KEYS is a comma-separated list of `name=key` pairs, e.g.
//   titus-python=<hex>,alex=<hex>
// The caller sends `Authorization: Bearer <key>`. Fails closed: with the variable
// unset, or nothing valid left in it, every request is refused.
//
// Nothing here logs. A presented token, a configured key and a caller's IP must
// never reach a log line; the route logs the key's *name* and nothing else.
// ---------------------------------------------------------------------------

/** What the caller sees on a refusal (401). */
export const PRIVATE_MESSAGE = "This MCP server is private. Write to tituslhy@gmail.com for a key.";
/** The WWW-Authenticate challenge: Bearer only, no resource_metadata, no OAuth discovery. */
export const AUTH_CHALLENGE = 'Bearer realm="titus-writing"';

const MIN_KEY_CHARS = 32;
const NAME = /^[a-z0-9_-]{1,40}$/;

type Entry = { name: string; digest: Buffer };

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest();

/**
 * The valid entries of a raw MCP_API_KEYS value. Spaces are trimmed and blanks skipped. An entry with no `=`,
 * an empty or malformed name (not [a-z0-9_-], 1 to 40 characters), or a key under 32 characters is ignored,
 * never an error. Split on the FIRST `=` only, so a key may itself contain `=` (base64 padding).
 */
export function parseKeys(raw: string | undefined): Entry[] {
  const entries: Entry[] = [];
  for (const part of (raw ?? "").split(",")) {
    const pair = part.trim();
    const eq = pair.indexOf("=");
    if (eq === -1) continue;
    const name = pair.slice(0, eq).trim();
    const key = pair.slice(eq + 1).trim();
    if (!NAME.test(name) || key.length < MIN_KEY_CHARS) continue;
    entries.push({ name, digest: sha256(key) });
  }
  return entries;
}

// Memoised on the raw string: a changed variable (a redeploy) is picked up on the next request.
let memo: { raw: string | undefined; entries: Entry[] } | undefined;

function configured(): Entry[] {
  const raw = process.env.MCP_API_KEYS;
  if (!memo || memo.raw !== raw) memo = { raw, entries: parseKeys(raw) };
  return memo.entries;
}

/** The token from an `Authorization: Bearer <token>` header (scheme case-insensitive), or null when absent or empty. */
export function bearerToken(header: string | null): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? "");
  return match ? match[1] : null;
}

/**
 * The name of the configured key this request presents, or null (refuse). Both sides are hashed with sha256
 * and the digests compared with timingSafeEqual (always 32 bytes, so it cannot throw on a length mismatch),
 * and every configured key is checked, with no early exit, so the time taken does not say which key was close.
 */
export function authenticate(header: string | null): string | null {
  const entries = configured();
  const token = bearerToken(header);
  if (entries.length === 0 || token === null) return null;
  const presented = sha256(token);
  let client: string | null = null;
  for (const entry of entries) {
    if (timingSafeEqual(presented, entry.digest) && client === null) client = entry.name;
  }
  return client;
}

/** The 401 for a request that presented no key, a wrong key, or hit a server with no keys configured. */
export function refusal(): Response {
  return new Response(JSON.stringify({ error: PRIVATE_MESSAGE }), {
    status: 401,
    headers: { "content-type": "application/json", "www-authenticate": AUTH_CHALLENGE },
  });
}
