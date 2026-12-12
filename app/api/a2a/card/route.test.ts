/** @jest-environment node */

import { GET } from "./route";

const CARD_URL = "https://preview.vercel.app/api/a2a/card";

describe("GET /api/a2a/card", () => {
  it("responds 200 with the agent card as JSON", async () => {
    const res = await GET(new Request(CARD_URL));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");

    const body = await res.json();
    expect(body.name).toBe("Ask Titus");
    expect(body.supportedInterfaces[0].url).toBe("https://preview.vercel.app/api/a2a");
  });

  it("sets a public five-minute cache header", async () => {
    const res = await GET(new Request(CARD_URL));
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
  });

  it("contains no internal $case tags in the body text", async () => {
    const res = await GET(new Request(CARD_URL));
    const text = await res.text();
    expect(text).not.toContain("$case");
  });

  it("needs no Authorization: a bogus bearer header still gets 200", async () => {
    const res = await GET(
      new Request(CARD_URL, { headers: { Authorization: "Bearer nonsense" } }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.supportedInterfaces[0].url).toBe("https://preview.vercel.app/api/a2a");
  });

  it("uses the request origin for the interface URL on localhost", async () => {
    const res = await GET(new Request("http://localhost:3000/api/a2a/card"));
    const body = await res.json();
    expect(body.supportedInterfaces[0].url).toBe("http://localhost:3000/api/a2a");
  });
});
