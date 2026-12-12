import { bearerToken, createKeyring, parseKeys } from "@/lib/api-keys";

// ---------------------------------------------------------------------------
// Who may call the MCP server (app/api/mcp/route.ts): a caller with a key.
//
// MCP_API_KEYS is a comma-separated list of `name=key` pairs, e.g.
//   titus-python=<hex>,alex=<hex>
// The caller sends `Authorization: Bearer <key>`. Fails closed: with the variable
// unset, or nothing valid left in it, every request is refused. The parsing and
// the constant-time check live in lib/api-keys.ts, shared with the A2A agent.
//
// Nothing here logs. A presented token, a configured key and a caller's IP must
// never reach a log line; the route logs the key's *name* and nothing else.
// ---------------------------------------------------------------------------

/** What the caller sees on a refusal (401). */
export const PRIVATE_MESSAGE = "This MCP server is private. Write to tituslhy@gmail.com for a key.";
/** The WWW-Authenticate challenge: Bearer only, no resource_metadata, no OAuth discovery. */
export const AUTH_CHALLENGE = 'Bearer realm="titus-writing"';

const keyring = createKeyring({
  envVar: "MCP_API_KEYS",
  privateMessage: PRIVATE_MESSAGE,
  challenge: AUTH_CHALLENGE,
});

export { bearerToken, parseKeys };

/** The name of the configured key this request presents, or null (refuse). */
export const authenticate = keyring.authenticate;

/** The 401 for a request that presented no key, a wrong key, or hit a server with no keys configured. */
export const refusal = keyring.refusal;
