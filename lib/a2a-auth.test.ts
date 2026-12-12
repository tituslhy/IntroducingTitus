/**
 * @jest-environment node
 */

import { A2A_AUTH_CHALLENGE, A2A_PRIVATE_MESSAGE, a2aRefusal, authenticateA2A } from "@/lib/a2a-auth";

// Two keys (>= 32 characters each). Fake, but shaped like the ones issued.
const KEY = "titus-a2a-" + "0123456789abcdef".repeat(2);
const MCP_ONLY = "titus-mcp-" + "fedcba9876543210".repeat(2);

const ORIGINAL_A2A = process.env.A2A_API_KEYS;
const ORIGINAL_MCP = process.env.MCP_API_KEYS;

function setA2A(value: string | undefined) {
  if (value === undefined) delete process.env.A2A_API_KEYS;
  else process.env.A2A_API_KEYS = value;
}

function setMcp(value: string | undefined) {
  if (value === undefined) delete process.env.MCP_API_KEYS;
  else process.env.MCP_API_KEYS = value;
}

afterEach(() => {
  if (ORIGINAL_A2A === undefined) delete process.env.A2A_API_KEYS;
  else process.env.A2A_API_KEYS = ORIGINAL_A2A;
  if (ORIGINAL_MCP === undefined) delete process.env.MCP_API_KEYS;
  else process.env.MCP_API_KEYS = ORIGINAL_MCP;
});

describe("authenticateA2A", () => {
  it("returns the key's name for a valid key in A2A_API_KEYS", () => {
    setA2A(`titus-python=${KEY}`);
    expect(authenticateA2A(`Bearer ${KEY}`)).toBe("titus-python");
  });

  it("returns null for an MCP key that is set only in MCP_API_KEYS", () => {
    setA2A(undefined);
    setMcp(`titus-python=${MCP_ONLY}`);
    expect(authenticateA2A(`Bearer ${MCP_ONLY}`)).toBeNull();
  });

  it("does not accept an MCP key even when A2A_API_KEYS holds other keys", () => {
    setA2A(`titus-python=${KEY}`);
    setMcp(`titus-python=${MCP_ONLY}`);
    expect(authenticateA2A(`Bearer ${MCP_ONLY}`)).toBeNull();
    expect(authenticateA2A(`Bearer ${KEY}`)).toBe("titus-python");
  });

  it("returns null when A2A_API_KEYS is unset (fails closed), for any token", () => {
    setA2A(undefined);
    setMcp(`titus-python=${KEY}`);
    expect(authenticateA2A(`Bearer ${KEY}`)).toBeNull();
    expect(authenticateA2A("Bearer anything-at-all")).toBeNull();
  });

  it("returns null for a missing or blank header", () => {
    setA2A(`titus-python=${KEY}`);
    expect(authenticateA2A(null)).toBeNull();
    expect(authenticateA2A("")).toBeNull();
    expect(authenticateA2A("Bearer")).toBeNull();
    expect(authenticateA2A("Bearer ")).toBeNull();
  });

  it("returns null for a wrong key", () => {
    setA2A(`titus-python=${KEY}`);
    expect(authenticateA2A(`Bearer ${"z".repeat(KEY.length)}`)).toBeNull();
  });
});

describe("a2aRefusal", () => {
  it("is a 401 with the exact private JSON body", async () => {
    const res = a2aRefusal();
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({
      error: "This A2A agent is private. Write to tituslhy@gmail.com for a key.",
    });
    expect(A2A_PRIVATE_MESSAGE).toBe("This A2A agent is private. Write to tituslhy@gmail.com for a key.");
  });

  it('sends exactly the Bearer challenge, with no resource_metadata', () => {
    const res = a2aRefusal();
    expect(res.headers.get("www-authenticate")).toBe('Bearer realm="titus-agent"');
    expect(A2A_AUTH_CHALLENGE).toBe('Bearer realm="titus-agent"');
    expect(res.headers.get("www-authenticate")).not.toMatch(/resource_metadata/);
  });
});
