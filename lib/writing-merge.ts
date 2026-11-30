import type { FoundArticle } from "@/lib/writing-search";

// ---------------------------------------------------------------------------
// How several topics' rankings become one list. Shared by Ask Titus's
// search_writing (lib/copilot-tools.ts, which re-exports these) and the MCP
// server (lib/mcp-writing.ts), so a fix to the merge is a fix in both. On its
// own so the MCP route doesn't import Ask Titus's whole tool registry.
// ---------------------------------------------------------------------------

/** A found article with every topic whose search matched it, in first-match order. */
export type TopicArticle = FoundArticle & { topics: string[] };

/**
 * Round-robin across topics — 1st of each, then 2nd of each — so no topic's
 * articles crowd another's out. An article matched by several topics appears
 * once, at its first position, listing every topic that matched it.
 */
export function mergeByTopic(rankings: { topic: string; found: FoundArticle[] }[]): TopicArticle[] {
  const merged: TopicArticle[] = [];
  const bySlug = new Map<string, TopicArticle>();
  const depth = Math.max(0, ...rankings.map((r) => r.found.length));
  for (let i = 0; i < depth; i++) {
    for (const { topic, found } of rankings) {
      const a = found[i];
      if (!a) continue;
      const existing = bySlug.get(a.slug);
      if (existing) {
        if (!existing.topics.includes(topic)) existing.topics.push(topic);
        continue;
      }
      const entry = { ...a, topics: [topic] };
      bySlug.set(a.slug, entry);
      merged.push(entry);
    }
  }
  return merged;
}
