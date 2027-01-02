export const routes = [
  {
    id: 'web',
    name: 'Website',
    label: 'Website',
    title: '“Where have you used LangGraph?”',
    text: 'Ask Titus checks my profile and searches my writing with Jev. It can put the roles and articles together in an A2UI card you can explore.',
  },
  {
    id: 'a2a',
    name: 'A2A',
    label: 'Agent to agent',
    title: 'My agent answers yours.',
    text: 'An agent with a key can send the same question over A2A. Ask Titus streams back an answer in my voice, with links to the articles it cites.',
  },
  {
    id: 'mcp',
    name: 'MCP',
    label: 'Model Context Protocol',
    title: 'Your agent does the writing.',
    text: 'With an MCP key, your agent can search by topic, read a section or open a whole article. Jev ranks the matches. Your agent decides what to say.',
  },
  {
    id: 'publishing',
    name: 'Posts',
    label: 'GitHub Actions',
    title: 'I publish on Medium.',
    text: 'GitHub Actions picks up the post. GPT drafts notes for search and Claude checks them against the article. I review the changes before they join the library.',
  },
] as const
