import { AgentCard } from "@a2a-js/sdk";
import { A2A_PATH, SITE_URL } from "@/lib/content";
import { CURRENT_ROLE, EMAIL } from "@/lib/profile";

// ---------------------------------------------------------------------------
// The A2A agent card (served at /.well-known/agent-card.json, app/api/a2a/card).
//
// Public by design: A2A clients read it to learn how to call the agent. It says
// how to call it and lets no one in; every call to /api/a2a still needs a key.
// The wording follows lib/profile.ts, so a change of role changes the card.
// It must never claim what the server doesn't do: no memory between messages,
// no push notifications.
// ---------------------------------------------------------------------------

/**
 * The card as A2A 1.0 wire JSON, which is also what the colophon and the article show. `baseUrl` is the origin
 * the card says the agent lives at: production for the handler, the request's own origin for the public route.
 */
export function agentCardWire(baseUrl: string): Record<string, unknown> {
  return {
    name: "Ask Titus",
    description:
      `I'm Titus, ${CURRENT_ROLE.role}. This is the agent behind Ask Titus on my site: it answers questions about my work, experience, projects and writing in my voice, and checks a job description against my record. ` +
      `It is private; write to ${EMAIL} for a key. It answers each message on its own and remembers nothing between them.`,
    version: "1.0.0",
    supportedInterfaces: [
      { url: `${baseUrl}/api/a2a`, protocolBinding: "JSONRPC", protocolVersion: "1.0", tenant: "" },
    ],
    capabilities: { streaming: true, pushNotifications: false },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/markdown", "application/json"],
    documentationUrl: `${SITE_URL}${A2A_PATH}`,
    securitySchemes: {
      bearer: { httpAuthSecurityScheme: { scheme: "Bearer", description: "A key from Titus" } },
    },
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
    skills: [
      {
        id: "ask",
        name: "Ask",
        description:
          "Questions about my work, experience, projects, education and writing, answered in my voice. Send the question as plain text. " +
          "Replies stream: each tool step arrives as a status update, then the answer as markdown, with the articles it cites listed at the end. " +
          "Don't send job descriptions here: plain-text messages are traced in full. Use fit_brief for those.",
        tags: ["career", "experience", "projects", "writing", "genai"],
        examples: ["What did you build at Illumina?", "What have you written about guardrails for agents?"],
        inputModes: ["text/plain"],
        outputModes: ["text/markdown"],
      },
      {
        id: "fit_brief",
        name: "Fit brief",
        description:
          'A job description checked against my record. Send one data part: { "jobDescription": "<80 to 8,000 characters>" }. ' +
          "The reply is a JSON brief (verdict, then each requirement with evidence and links) and a short markdown version. " +
          "Job descriptions are never traced.",
        tags: ["hiring", "recruiting", "fit"],
        examples: [
          '{ "jobDescription": "Senior GenAI Engineer. Build production RAG and multi-agent systems on Kubernetes…" }',
          '{ "jobDescription": "Lead ML Engineer, evaluation and observability for LLM applications…" }',
        ],
        inputModes: ["application/json"],
        outputModes: ["application/json", "text/markdown"],
      },
    ],
  };
}

/** The card as the SDK's own type, for the request handler. */
export function buildAgentCard(baseUrl: string): AgentCard {
  return AgentCard.fromJSON(agentCardWire(baseUrl));
}

/** The card as it goes out. The SDK's `toJSON`, not `JSON.stringify`, which would leak its internal `$case` field. */
export function agentCardJson(baseUrl: string): unknown {
  return AgentCard.toJSON(buildAgentCard(baseUrl));
}
