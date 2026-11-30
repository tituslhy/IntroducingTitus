import asyncio
import json
import os

from dotenv import dotenv_values
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

# Which server, and its key. Run from the repo root so .env.local is found. For each setting an
# environment variable wins, then .env.local, then the default:
#   MCP_URL  ->  MCP_URL in .env.local  ->  the local dev server
#   MCP_KEY  ->  the first key of MCP_API_KEYS in .env.local ("name=key,...": the bare key, no name)
env = dotenv_values(".env.local")
URL = os.environ.get("MCP_URL") or env.get("MCP_URL") or "http://localhost:3000/api/mcp"
KEY = os.environ.get("MCP_KEY") or env.get("MCP_KEY") or env["MCP_API_KEYS"].split(",")[0].split("=", 1)[1]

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
        print(json.loads(art.content[0].text)["body"])


if __name__ == "__main__":
    asyncio.run(main())