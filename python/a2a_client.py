import asyncio
import os

import httpx
from a2a.client import A2ACardResolver, ClientConfig, ClientFactory
from a2a.helpers import get_artifact_text, get_data_parts, get_message_text, new_data_message, new_text_message
from a2a.types import Role, SendMessageRequest
from dotenv import dotenv_values

# Which site, and its key. Run from the repo root so .env.local is found. For each setting an
# environment variable wins, then .env.local, then the default:
#   A2A_URL  ->  A2A_URL in .env.local  ->  the production site (the agent card is read from <A2A_URL>/.well-known/agent-card.json)
#   A2A_KEY  ->  A2A_KEY in .env.local  ->  the first key of A2A_API_KEYS in .env.local (the bare key, no name)
env = dotenv_values(".env.local")
URL = os.environ.get("A2A_URL") or env.get("A2A_URL") or "https://introducing-titus.vercel.app"
KEY = os.environ.get("A2A_KEY") or env.get("A2A_KEY") or env["A2A_API_KEYS"].split(",")[0].split("=", 1)[1]


async def main():
    # One HTTP client carries the key. The SDK adds the A2A-Version header itself.
    async with httpx.AsyncClient(headers={"Authorization": f"Bearer {KEY}"}, timeout=120) as http:
        # 1. The agent card: public, it says what the agent can do and how to call it.
        card = await A2ACardResolver(http, URL).get_agent_card()
        print(card.name, "-", [skill.id for skill in card.skills])

        client = ClientFactory(ClientConfig(httpx_client=http)).create(card)

        # 2. The skill `ask`: a question as text. Each tool step arrives as a status update, then the answer
        #    streams in as one artifact.
        question = new_text_message("What did you build at Illumina?", role=Role.ROLE_USER)
        async for event in client.send_message(SendMessageRequest(message=question)):
            if event.HasField("status_update") and event.status_update.status.HasField("message"):
                print("  ·", get_message_text(event.status_update.status.message))
            elif event.HasField("artifact_update"):
                # Parts are joined with no separator: the server cuts the text wherever a batch ends.
                print(get_artifact_text(event.artifact_update.artifact, delimiter=""), end="", flush=True)
        print()

        # 3. The skill `fit_brief`: a job description as a data part, never as plain text (text is traced).
        with open(os.path.join(os.path.dirname(__file__), "sample-jd.txt")) as f:
            jd = f.read().strip()
        request = new_data_message({"jobDescription": jd}, role=Role.ROLE_USER)
        async for event in client.send_message(SendMessageRequest(message=request)):
            if event.HasField("artifact_update") and event.artifact_update.artifact.artifact_id == "fit_brief":
                brief = get_data_parts(event.artifact_update.artifact.parts)[0]
                print(f"{brief['roleTitle']} at {brief['company']}: {brief['verdict']}")
                for r in brief["requirements"]:
                    print(f"  {r['fit']:<12} {r['requirement']}  {' '.join(r['links'])}")


if __name__ == "__main__":
    asyncio.run(main())
