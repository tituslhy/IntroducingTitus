/**
 * @jest-environment node
 */

import { AUTH_CHALLENGE, PRIVATE_MESSAGE, authenticate, bearerToken, parseKeys, refusal } from "@/lib/mcp-auth";

// Two real-looking keys (>= 32 characters each). Fake, but shaped like the ones issued.
const KEY = "titus-key-" + "0123456789abcdef".repeat(2);
const OTHER = "alex-key-" + "fedcba9876543210".repeat(2);

const ORIGINAL = process.env.MCP_API_KEYS;

function setKeys(value: string | undefined) {
  if (value === undefined) delete process.env.MCP_API_KEYS;
  else process.env.MCP_API_KEYS = value;
}

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.MCP_API_KEYS;
  else process.env.MCP_API_KEYS = ORIGINAL;
});

const names = (raw: string | undefined) => parseKeys(raw).length;

describe("parseKeys", () => {
  it("reads a single name=key pair", () => {
    expect(parseKeys(`titus=${KEY}`)).toHaveLength(1);
    setKeys(`titus=${KEY}`);
    expect(authenticate(`Bearer ${KEY}`)).toBe("titus");
  });

  it("reads several pairs, each with its own name", () => {
    setKeys(`titus=${KEY},alex=${OTHER}`);
    expect(authenticate(`Bearer ${KEY}`)).toBe("titus");
    expect(authenticate(`Bearer ${OTHER}`)).toBe("alex");
  });

  it("trims spaces around names, keys and entries, and skips blank entries", () => {
    setKeys(`  titus = ${KEY} ,, , alex=${OTHER}  ,`);
    expect(parseKeys(process.env.MCP_API_KEYS)).toHaveLength(2);
    expect(authenticate(`Bearer ${KEY}`)).toBe("titus");
    expect(authenticate(`Bearer ${OTHER}`)).toBe("alex");
  });

  it("ignores an entry with no '='", () => {
    expect(parseKeys(KEY)).toHaveLength(0);
    expect(parseKeys(`titus${KEY}`)).toHaveLength(0);
  });

  it("ignores an entry with an empty name", () => {
    expect(parseKeys(`=${KEY}`)).toHaveLength(0);
    expect(parseKeys(`   =${KEY}`)).toHaveLength(0);
  });

  it.each([
    ["uppercase letters", "Titus"],
    ["a space inside the name", "ti tus"],
    ["a dot", "ti.tus"],
    ["a slash", "ti/tus"],
    ["41 characters", "a".repeat(41)],
  ])("ignores a name with %s", (_label, name) => {
    expect(names(`${name}=${KEY}`)).toBe(0);
  });

  it("accepts lowercase letters, digits, underscore and hyphen, and a 40-character name", () => {
    expect(names(`ab_9-z=${KEY}`)).toBe(1);
    expect(names(`${"a".repeat(40)}=${KEY}`)).toBe(1);
  });

  it("ignores a key under 32 characters and keeps one of exactly 32", () => {
    expect(names(`titus=${"k".repeat(31)}`)).toBe(0);
    expect(names(`titus=${"k".repeat(32)}`)).toBe(1);
  });

  it("ignores an entry whose key is blank after trimming", () => {
    expect(names("titus=   ")).toBe(0);
  });

  it("keeps a key that contains '=' whole (base64 padding)", () => {
    const padded = "b64" + "Zm9vYmFy".repeat(5) + "==";
    setKeys(`titus=${padded}`);
    expect(authenticate(`Bearer ${padded}`)).toBe("titus");
    // Truncated at the first '=' it would be a different key: refused.
    expect(authenticate(`Bearer ${padded.slice(0, padded.indexOf("="))}`)).toBeNull();
  });

  it("keeps both entries when two share a name, and each key works under that name", () => {
    setKeys(`dup=${KEY},dup=${OTHER}`);
    expect(parseKeys(process.env.MCP_API_KEYS)).toHaveLength(2);
    expect(authenticate(`Bearer ${KEY}`)).toBe("dup");
    expect(authenticate(`Bearer ${OTHER}`)).toBe("dup");
  });

  it("returns nothing for an unset or empty value", () => {
    expect(parseKeys(undefined)).toEqual([]);
    expect(parseKeys("")).toEqual([]);
    expect(parseKeys(" , ,, ")).toEqual([]);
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

  it("returns null for another scheme", () => {
    expect(bearerToken(`Basic ${KEY}`)).toBeNull();
    expect(bearerToken(KEY)).toBeNull();
  });

  it("returns null when there is no token", () => {
    expect(bearerToken("Bearer")).toBeNull();
    expect(bearerToken("Bearer ")).toBeNull();
    expect(bearerToken("Bearer    ")).toBeNull();
  });

  it("returns null for a missing header", () => {
    expect(bearerToken(null)).toBeNull();
    expect(bearerToken("")).toBeNull();
  });

  it("returns null when the token holds a space", () => {
    expect(bearerToken(`Bearer ${KEY} extra`)).toBeNull();
  });
});

describe("authenticate", () => {
  it("returns the key's name for the right key", () => {
    setKeys(`titus=${KEY}`);
    expect(authenticate(`Bearer ${KEY}`)).toBe("titus");
  });

  it("returns the matched name for each of several keys", () => {
    setKeys(`titus=${KEY},alex=${OTHER}`);
    expect(authenticate(`Bearer ${KEY}`)).toBe("titus");
    expect(authenticate(`Bearer ${OTHER}`)).toBe("alex");
  });

  it("returns null when the env variable is unset, for any token", () => {
    setKeys(undefined);
    expect(authenticate(`Bearer ${KEY}`)).toBeNull();
    expect(authenticate("Bearer anything-at-all")).toBeNull();
  });

  it("returns null when the env variable is empty, for any token", () => {
    setKeys("");
    expect(authenticate(`Bearer ${KEY}`)).toBeNull();
  });

  it("returns null when every entry is malformed, even if the token matches a malformed key", () => {
    setKeys(`no-equals-${KEY},=${KEY},Bad Name=${KEY},short=abc`);
    expect(authenticate(`Bearer ${KEY}`)).toBeNull();
    expect(authenticate("Bearer abc")).toBeNull();
  });

  it("does not accept a malformed entry's key next to a valid one", () => {
    setKeys(`Bad Name=${OTHER},titus=${KEY}`);
    expect(authenticate(`Bearer ${OTHER}`)).toBeNull();
    expect(authenticate(`Bearer ${KEY}`)).toBe("titus");
  });

  it("returns null for a key that is a prefix of a real key", () => {
    setKeys(`titus=${KEY}`);
    expect(authenticate(`Bearer ${KEY.slice(0, -1)}`)).toBeNull();
    expect(authenticate(`Bearer ${KEY.slice(0, 32)}`)).toBeNull();
  });

  it("returns null for a longer string that starts with a real key", () => {
    setKeys(`titus=${KEY}`);
    expect(authenticate(`Bearer ${KEY}x`)).toBeNull();
    expect(authenticate(`Bearer ${KEY}${KEY}`)).toBeNull();
  });

  it("returns null for a wrong key", () => {
    setKeys(`titus=${KEY}`);
    expect(authenticate(`Bearer ${"z".repeat(KEY.length)}`)).toBeNull();
  });

  it("accepts the scheme in any letter case", () => {
    setKeys(`titus=${KEY}`);
    expect(authenticate(`bearer ${KEY}`)).toBe("titus");
    expect(authenticate(`BEARER ${KEY}`)).toBe("titus");
  });

  it("returns null for Basic auth, a bare Bearer, Bearer with a blank token, and a missing header", () => {
    setKeys(`titus=${KEY}`);
    expect(authenticate(`Basic ${KEY}`)).toBeNull();
    expect(authenticate("Bearer")).toBeNull();
    expect(authenticate("Bearer ")).toBeNull();
    expect(authenticate(null)).toBeNull();
  });

  it("picks up a changed env value on the next call (memoised on the raw string)", () => {
    setKeys(`titus=${KEY}`);
    expect(authenticate(`Bearer ${KEY}`)).toBe("titus");

    setKeys(`alex=${OTHER}`);
    expect(authenticate(`Bearer ${KEY}`)).toBeNull();
    expect(authenticate(`Bearer ${OTHER}`)).toBe("alex");
  });
});

describe("refusal", () => {
  it("is a 401 with the private message as JSON", async () => {
    const res = refusal();
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({ error: PRIVATE_MESSAGE });
    expect(PRIVATE_MESSAGE).toBe("This MCP server is private. Write to tituslhy@gmail.com for a key.");
  });

  it("sends exactly the Bearer challenge, with no resource_metadata", () => {
    const res = refusal();
    expect(res.headers.get("www-authenticate")).toBe('Bearer realm="titus-writing"');
    expect(AUTH_CHALLENGE).toBe('Bearer realm="titus-writing"');
    expect(res.headers.get("www-authenticate")).not.toMatch(/resource_metadata/);
  });
});
