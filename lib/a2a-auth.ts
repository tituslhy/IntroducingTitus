import { createKeyring } from "@/lib/api-keys";

// ---------------------------------------------------------------------------
// Who may call the A2A agent (app/api/a2a/route.ts): a caller with a key from
// A2A_API_KEYS. Separate from MCP_API_KEYS, so MCP access (cheap) can be given
// without the copilot (costs per message). Rules and format: lib/api-keys.ts.
// ---------------------------------------------------------------------------

/** What the caller sees on a refusal (401). */
export const A2A_PRIVATE_MESSAGE = "This A2A agent is private. Write to tituslhy@gmail.com for a key.";
/** The WWW-Authenticate challenge: Bearer only, no OAuth discovery. */
export const A2A_AUTH_CHALLENGE = 'Bearer realm="titus-agent"';

const keyring = createKeyring({
  envVar: "A2A_API_KEYS",
  privateMessage: A2A_PRIVATE_MESSAGE,
  challenge: A2A_AUTH_CHALLENGE,
});

/** The name of the A2A key this request presents, or null (refuse). */
export const authenticateA2A = keyring.authenticate;

/** The 401 for a request without a valid A2A key. */
export const a2aRefusal = keyring.refusal;
