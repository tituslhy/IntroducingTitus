/**
 * @jest-environment node
 */

import { bearerToken, createKeyring, parseKeys } from "@/lib/api-keys";

// Two keys (>= 32 characters each). Fake, but shaped like the ones issued.
const KEY = "titus-key-" + "0123456789abcdef".repeat(2);
const OTHER = "alex-key-" + "fedcba9876543210".repeat(2);

// Test-only env variable names, so nothing collides with the real MCP_API_KEYS or A2A_API_KEYS.
const VAR_A = "TEST_API_KEYS_A";
const VAR_B = "TEST_API_KEYS_B";

const ORIGINAL_A = process.env[VAR_A];
const ORIGINAL_B = process.env[VAR_B];

function setVar(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  setVar(VAR_A, ORIGINAL_A);
  setVar(VAR_B, ORIGINAL_B);
});

const cfg = (envVar: string, privateMessage = "private", challenge = 'Bearer realm="test"') => ({
  envVar,
  privateMessage,
  challenge,
});

describe("createKeyring isolation", () => {
  it("a key in env A is refused by keyring B, and a key in env B is refused by keyring A", () => {
    const a = createKeyring(cfg(VAR_A));
    const b = createKeyring(cfg(VAR_B));
    setVar(VAR_A, `alpha=${KEY}`);
    setVar(VAR_B, `beta=${OTHER}`);

    expect(a.authenticate(`Bearer ${KEY}`)).toBe("alpha");
    expect(b.authenticate(`Bearer ${KEY}`)).toBeNull();
    expect(b.authenticate(`Bearer ${OTHER}`)).toBe("beta");
    expect(a.authenticate(`Bearer ${OTHER}`)).toBeNull();
  });
});

describe("createKeyring env reads", () => {
  it("picks up a changed env value on the next call", () => {
    const ring = createKeyring(cfg(VAR_A));
    setVar(VAR_A, `titus=${KEY}`);
    expect(ring.authenticate(`Bearer ${KEY}`)).toBe("titus");

    setVar(VAR_A, `alex=${OTHER}`);
    expect(ring.authenticate(`Bearer ${KEY}`)).toBeNull();
    expect(ring.authenticate(`Bearer ${OTHER}`)).toBe("alex");
  });

  it("fails closed when the env variable is unset", () => {
    const ring = createKeyring(cfg(VAR_A));
    setVar(VAR_A, undefined);
    expect(ring.authenticate(`Bearer ${KEY}`)).toBeNull();
  });
});

describe("parseKeys", () => {
  it("reads name=key pairs", () => {
    expect(parseKeys(`titus=${KEY},alex=${OTHER}`)).toHaveLength(2);
  });

  it("ignores an entry with no '='", () => {
    expect(parseKeys(KEY)).toHaveLength(0);
    expect(parseKeys(`titus${KEY}`)).toHaveLength(0);
  });

  it("ignores an entry with a malformed name", () => {
    expect(parseKeys(`Bad Name=${KEY}`)).toHaveLength(0);
    expect(parseKeys(`ti.tus=${KEY}`)).toHaveLength(0);
    expect(parseKeys(`=${KEY}`)).toHaveLength(0);
    expect(parseKeys(`${"a".repeat(41)}=${KEY}`)).toHaveLength(0);
  });

  it("ignores a key under 32 characters and keeps one of exactly 32", () => {
    expect(parseKeys(`titus=${"k".repeat(31)}`)).toHaveLength(0);
    expect(parseKeys(`titus=${"k".repeat(32)}`)).toHaveLength(1);
  });

  it("keeps the valid entries when malformed ones sit beside them", () => {
    const entries = parseKeys(`no-equals-${KEY},Bad Name=${OTHER},short=abc,titus=${KEY}`);
    expect(entries).toHaveLength(1);
  });

  it("returns nothing for an unset or empty value", () => {
    expect(parseKeys(undefined)).toEqual([]);
    expect(parseKeys("")).toEqual([]);
  });
});

describe("bearerToken", () => {
  it("returns the token after 'Bearer '", () => {
    expect(bearerToken(`Bearer ${KEY}`)).toBe(KEY);
  });

  it("accepts the scheme in any letter case", () => {
    expect(bearerToken(`bearer ${KEY}`)).toBe(KEY);
    expect(bearerToken(`BEARER ${KEY}`)).toBe(KEY);
  });

  it("returns null when there is no token", () => {
    expect(bearerToken("Bearer")).toBeNull();
    expect(bearerToken("Bearer ")).toBeNull();
    expect(bearerToken("Bearer    ")).toBeNull();
  });

  it("returns null for another scheme and for a missing header", () => {
    expect(bearerToken(`Basic ${KEY}`)).toBeNull();
    expect(bearerToken(null)).toBeNull();
  });
});

describe("refusal", () => {
  it("is a 401 JSON response with the cfg's private message", async () => {
    const ring = createKeyring(cfg(VAR_A, "Custom private message. Write to someone.", 'Bearer realm="x"'));
    const res = ring.refusal();
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({ error: "Custom private message. Write to someone." });
  });

  it("sends the cfg's challenge in www-authenticate", () => {
    const ring = createKeyring(cfg(VAR_A, "msg", 'Bearer realm="custom-realm"'));
    expect(ring.refusal().headers.get("www-authenticate")).toBe('Bearer realm="custom-realm"');
  });
});
