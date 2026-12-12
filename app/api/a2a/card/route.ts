import { agentCardJson } from "@/lib/a2a-card";

// The agent card, at /.well-known/agent-card.json (next.config.js rewrites that path here). Public: no key.
// The endpoint URL inside it is this request's own origin, so on a Vercel preview the card points at that
// preview and a client can be tried against it end to end.
export function GET(request: Request) {
  return Response.json(agentCardJson(new URL(request.url).origin), {
    headers: { "cache-control": "public, max-age=300" },
  });
}
