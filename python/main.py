import asyncio, json, os
from dotenv import dotenv_values
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

# Which server, and its key. Defaults to the local dev server and the first key in .env.local
# (run from the repo root). To call another server set MCP_URL and MCP_KEY (the bare hex, no "name=").
URL = os.environ.get("MCP_URL", "http://localhost:3000/api/mcp")
KEY = os.environ.get("MCP_KEY") or dotenv_values(".env.local")["MCP_API_KEYS"].split(",")[0].split("=", 1)[1]

transport = StreamableHttpTransport(URL, auth=KEY)  # FastMCP adds "Bearer " itself

async def main():
    async with Client(transport) as client:
        print([t.name for t in await client.list_tools()])

        found = await client.call_tool("search_writing", {"topics": ["agent memory"]})
        page = json.loads(found.content[0].text)        # tools return their result as JSON text
        for a in page["articles"]:
            print(a["id"], a["title"])

        # the next 3 articles: pass only the cursor (it never searches again)
        if page.get("cursor"):
            more = await client.call_tool("search_writing", {"cursor": page["cursor"]})
            print([a["title"] for a in json.loads(more.content[0].text)["articles"]])

        # one article in full, or one section of it (keys are in each article's "sections")
        art = await client.call_tool("read_article", {"id": page["articles"][0]["id"]})
        print(json.loads(art.content[0].text)["body"][:300])


if __name__ == "__main__":
    asyncio.run(main())