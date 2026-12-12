/** @jest-environment node */

import { AgentCard } from "@a2a-js/sdk";
import { A2A_CARD_URL, A2A_PATH, A2A_URL } from "@/lib/content";
import { CURRENT_ROLE, EMAIL } from "@/lib/profile";
import { agentCardJson, agentCardWire, buildAgentCard } from "./a2a-card";

const BASE = "https://x.test";
const OTHER_BASE = "https://preview-abc.vercel.app";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the wire JSON is walked loosely in these tests
type Wire = Record<string, any>;

function wire(base = BASE): Wire {
  return agentCardWire(base) as Wire;
}

// Every string value anywhere in the card, including nested keys' values.
function allStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(allStrings);
  if (value && typeof value === "object") return Object.values(value).flatMap(allStrings);
  return [];
}

describe("A2A path constants (lib/content.ts)", () => {
  it("exposes the exact public A2A paths and URLs", () => {
    expect(A2A_PATH).toBe("/colophon/a2a");
    expect(A2A_URL).toBe("https://introducing-titus.vercel.app/api/a2a");
    expect(A2A_CARD_URL).toBe("https://introducing-titus.vercel.app/.well-known/agent-card.json");
  });
});

describe("agentCardWire", () => {
  it("names the agent Ask Titus at version 1.0.0", () => {
    const card = wire();
    expect(card.name).toBe("Ask Titus");
    expect(card.version).toBe("1.0.0");
  });

  it("describes the agent in the first person as private, pointing to Titus for a key", () => {
    const card = wire();
    expect(card.description).toMatch(/\bI\b/);
    expect(card.description).toMatch(/private/i);
    expect(card.description).toContain(EMAIL);
  });

  it("says it answers each message on its own", () => {
    expect(wire().description).toContain("each message on its own");
  });

  it("mentions the current role from lib/profile.ts", () => {
    expect(wire().description).toContain(CURRENT_ROLE.role);
  });

  it("serves the JSON-RPC interface at baseUrl/api/a2a, protocol 1.0", () => {
    expect(wire(BASE).supportedInterfaces[0]).toEqual({
      url: `${BASE}/api/a2a`,
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0",
      tenant: "",
    });
  });

  it("uses the baseUrl for the interface URL for two different bases", () => {
    expect(wire(BASE).supportedInterfaces[0].url).toBe("https://x.test/api/a2a");
    expect(wire(OTHER_BASE).supportedInterfaces[0].url).toBe("https://preview-abc.vercel.app/api/a2a");
  });

  it("advertises streaming and not push notifications", () => {
    expect(wire().capabilities).toEqual({ streaming: true, pushNotifications: false });
  });

  it("declares the default input and output modes", () => {
    const card = wire();
    expect(card.defaultInputModes).toEqual(["text/plain", "application/json"]);
    expect(card.defaultOutputModes).toEqual(["text/markdown", "application/json"]);
  });

  it("points documentationUrl at the colophon A2A page", () => {
    expect(wire().documentationUrl).toBe("https://introducing-titus.vercel.app/colophon/a2a");
  });

  it("has exactly the skills ask and fit_brief", () => {
    expect(wire().skills.map((s: { id: string }) => s.id)).toEqual(["ask", "fit_brief"]);
  });

  it("gives every skill exactly two non-empty examples and non-empty tags", () => {
    for (const skill of wire().skills) {
      expect(skill.examples).toHaveLength(2);
      for (const example of skill.examples) {
        expect(typeof example).toBe("string");
        expect(example.trim().length).toBeGreaterThan(0);
      }
      expect(Array.isArray(skill.tags)).toBe(true);
      expect(skill.tags.length).toBeGreaterThan(0);
      for (const tag of skill.tags) {
        expect(typeof tag).toBe("string");
        expect(tag.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("describes the ask skill as taking a job description and being traced", () => {
    const ask = wire().skills.find((s: { id: string }) => s.id === "ask");
    expect(ask.description).toMatch(/job description/i);
    expect(ask.description).toMatch(/traced/i);
    expect(ask.inputModes).toEqual(["text/plain"]);
  });

  it("describes the fit_brief skill as taking jobDescription and never being traced", () => {
    const fit = wire().skills.find((s: { id: string }) => s.id === "fit_brief");
    expect(fit.description).toContain("jobDescription");
    expect(fit.description).toMatch(/never traced/i);
    expect(fit.inputModes).toEqual(["application/json"]);
  });

  it("keeps the bearer security scheme and its single requirement", () => {
    const card = wire();
    expect(card.securitySchemes.bearer.httpAuthSecurityScheme.scheme).toBe("Bearer");
    expect(card.securityRequirements).toHaveLength(1);
    expect(card.securityRequirements[0].schemes).toHaveProperty("bearer");
  });

  it("has no emoji and no exclamation marks in any text", () => {
    const emoji = /\p{Extended_Pictographic}/u;
    for (const text of allStrings(wire())) {
      expect(text).not.toMatch(emoji);
      expect(text).not.toContain("!");
    }
  });
});

describe("buildAgentCard", () => {
  it("returns an AgentCard built from the wire card", () => {
    const card = buildAgentCard(BASE);
    // AgentCard is a codec object (fromJSON/toJSON), not a class: check the parsed value instead.
    expect(card.name).toBe("Ask Titus");
    expect(card.supportedInterfaces[0].url).toBe(`${BASE}/api/a2a`);
    expect(card.capabilities?.streaming).toBe(true);
  });
});

describe("agentCardJson", () => {
  it("serialises to plain JSON with no internal $case tags", () => {
    const text = JSON.stringify(agentCardJson("https://x.test"));
    expect(text).not.toContain("$case");
  });

  it("keeps the security scheme and requirement through the SDK round trip", () => {
    const json = agentCardJson(BASE) as Wire;
    expect(json.securitySchemes.bearer.httpAuthSecurityScheme.scheme).toBe("Bearer");
    expect(json.securityRequirements.length).toBe(1);
  });

  it("uses the baseUrl for the interface URL", () => {
    const json = agentCardJson(OTHER_BASE) as Wire;
    expect(json.supportedInterfaces[0].url).toBe("https://preview-abc.vercel.app/api/a2a");
  });
});

describe("AgentCard round trip", () => {
  it("AgentCard.toJSON(buildAgentCard(base)) still carries the security fields", () => {
    const json = AgentCard.toJSON(buildAgentCard(BASE)) as Wire;
    expect(json.securitySchemes.bearer.httpAuthSecurityScheme.scheme).toBe("Bearer");
    expect(json.securityRequirements).toHaveLength(1);
    expect(json.name).toBe("Ask Titus");
    expect(json.skills.map((s: { id: string }) => s.id)).toEqual(["ask", "fit_brief"]);
  });
});
