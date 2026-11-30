import asyncio, json, os
from dotenv import load_dotenv, find_dotenv
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

from dotenv import dotenv_values

KEY = dotenv_values(".env.local")["MCP_API_KEYS"].split(",")[0].split("=", 1)[1]
URL = "https://introducing-titus.vercel.app/api/mcp"   # or http://localhost:3000/api/mcp


transport = StreamableHttpTransport(URL, auth=KEY)     # FastMCP adds "Bearer " itself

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