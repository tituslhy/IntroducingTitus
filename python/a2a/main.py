"""Calls my A2A agent (/api/a2a) with the official a2a-sdk, and checks each answer as it goes.

Run from the repo root while `npm run dev` is running:
    uv run --project python python/a2a/main.py

Each check prints PASS or FAIL with what came back; the script exits 1 if any failed. One run makes
two model calls (an `ask` and a `fit_brief`) and a few Jev searches, and counts against the key's limits
(`ask` 10 a minute, `fit_brief` 5 every 10 minutes).
"""

import asyncio
import os
import sys

import httpx
from a2a.client import A2ACardResolver, AgentCardResolutionError, ClientConfig, ClientFactory
from a2a.helpers import get_artifact_text, get_data_parts, get_message_text, new_data_message, new_text_message
from a2a.types import GetTaskRequest, Role, SendMessageRequest, TaskState
from dotenv import dotenv_values

# Which site, and its key. Run from the repo root so .env.local is found. For each setting an
# environment variable wins, then .env.local, then the default:
#   A2A_URL  ->  A2A_URL in .env.local  ->  the local dev server (the site, not the endpoint)
#   A2A_KEY  ->  A2A_KEY in .env.local  ->  the first key of A2A_API_KEYS in .env.local (the bare key, no name)
env = dotenv_values(".env.local")
URL = (os.environ.get("A2A_URL") or env.get("A2A_URL") or "http://localhost:3000").rstrip("/")
KEY = os.environ.get("A2A_KEY") or env.get("A2A_KEY")
if not KEY:
    first = (env.get("A2A_API_KEYS") or "").split(",")[0]
    if "=" not in first:
        sys.exit("No key: set A2A_KEY, or put A2A_API_KEYS=<name>=<key> in .env.local and run from the repo root.")
    KEY = first.split("=", 1)[1]

QUESTION = "What did you build at Illumina?"
with open(os.path.join(os.path.dirname(__file__), "sample-jd.txt"), encoding="utf-8") as f:
    JOB_DESCRIPTION = f.read().strip()

failures = 0


def check(label: str, ok: bool, got: str = "") -> bool:
    global failures
    failures += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {label}" + (f"  (got {got})" if got else ""))
    return ok


def state_name(state: int) -> str:
    return TaskState.Name(state).removeprefix("TASK_STATE_").lower()


async def main():
    print(f"Site: {URL}  (key of {len(KEY)} characters)\n")

    # 1. The agent card: public, no key. It says what the agent can do and where to call it.
    async with httpx.AsyncClient(timeout=30) as anon:
        try:
            card = await A2ACardResolver(anon, URL).get_agent_card()
        except AgentCardResolutionError as err:
            sys.exit(f"Can't read the agent card at {URL}: is `npm run dev` running? ({err.__cause__ or err})")
        endpoint = card.supported_interfaces[0].url
        skills = sorted(skill.id for skill in card.skills)
        check("1. agent card names Ask Titus with skills ask and fit_brief",
              card.name == "Ask Titus" and skills == ["ask", "fit_brief"], f"{card.name!r}, {skills}")
        if not check("   its endpoint is on this site", endpoint.startswith(URL + "/"), endpoint):
            sys.exit("\nStopped before sending your key: the card points to another site.")

        # 2-4. The door: no key, a wrong key, and a client too old to send the A2A-Version header.
        probe = {"jsonrpc": "2.0", "id": 1, "method": "GetTask", "params": {"id": "probe"}}
        r = await anon.post(endpoint, json=probe)
        check("2. no key is refused (401)", r.status_code == 401, str(r.status_code))
        r = await anon.post(endpoint, json=probe, headers={"Authorization": "Bearer wrong"})
        check("3. a wrong key is refused (401)", r.status_code == 401, str(r.status_code))
        r = await anon.post(endpoint, json=probe, headers={"Authorization": f"Bearer {KEY}"})
        error = r.json().get("error") if r.headers.get("content-type", "").startswith("application/json") else None
        code = error.get("code") if isinstance(error, dict) else error  # a refusal's error is a plain sentence
        check("4. no A2A-Version header counts as 0.3 (-32009)", code == -32009, f"{r.status_code}, {code}")
        if r.status_code == 401:
            sys.exit("\nYour key was refused: the key and the site must belong together (a local key is a 401 on production).")
        if r.status_code == 503:
            sys.exit("\nThe agent is unavailable: set A2A_OPENAI_API_KEY in .env.local and restart `npm run dev`.")

    # From here on one HTTP client carries the key. The SDK adds the A2A-Version header itself.
    async with httpx.AsyncClient(headers={"Authorization": f"Bearer {KEY}"}, timeout=120) as http:
        streaming = ClientFactory(ClientConfig(httpx_client=http)).create(card)
        blocking = ClientFactory(ClientConfig(httpx_client=http, streaming=False)).create(card)

        # 5. The skill `ask`, streamed: each tool step arrives as a status update, then the answer as one artifact.
        print(f"\n5. ask, streamed: {QUESTION}")
        task_id, state, steps, answer = "", None, 0, ""
        try:
            async for event in streaming.send_message(SendMessageRequest(message=new_text_message(QUESTION, role=Role.ROLE_USER))):
                if event.HasField("task"):
                    task_id = event.task.id
                elif event.HasField("status_update"):
                    task_id, state = event.status_update.task_id, event.status_update.status.state
                    if event.status_update.status.HasField("message"):
                        working = state == TaskState.TASK_STATE_WORKING
                        steps += working  # a step label; a message on any other state is the reason it stopped
                        print("   ·" if working else f"   [{state_name(state)}]", get_message_text(event.status_update.status.message))
                elif event.HasField("artifact_update"):
                    # Parts are joined with no separator: the server cuts the text wherever a batch ends.
                    chunk = get_artifact_text(event.artifact_update.artifact, delimiter="")
                    answer += chunk
                    print(chunk, end="", flush=True)
            print()
        except Exception as err:  # noqa: BLE001 - a smoke test reports, it doesn't stop
            print(f"   {type(err).__name__}: {err}")
        check("   the task completed with an answer", state == TaskState.TASK_STATE_COMPLETED and bool(answer.strip()),
              f"{state_name(state) if state is not None else 'no state'}, {len(answer)} characters, {steps} steps")

        # 6. The same task, looked up by its id (kept for ten minutes after it finishes, on this instance).
        if task_id:
            try:
                task = await streaming.get_task(GetTaskRequest(id=task_id))
                stored = "".join(get_artifact_text(a, delimiter="") for a in task.artifacts)
                check("6. GetTask returns it, completed, with the same answer",
                      task.status.state == TaskState.TASK_STATE_COMPLETED and stored == answer,
                      f"{state_name(task.status.state)}, {len(stored)} characters")
            except Exception as err:  # noqa: BLE001
                check("6. GetTask returns it", False, f"{type(err).__name__}: {err}")
        else:
            check("6. GetTask returns it", False, "no task id from step 5")

        # 7. The skill `fit_brief`, not streamed: a job description as a data part, never as plain text
        #    (text goes to `ask`, which is traced; fit_brief never is). The reply is the finished task.
        print("\n7. fit_brief, not streamed, with sample-jd.txt")
        fit = None
        try:
            async for event in blocking.send_message(SendMessageRequest(message=new_data_message({"jobDescription": JOB_DESCRIPTION}, role=Role.ROLE_USER))):
                if event.HasField("task"):
                    fit = event.task
        except Exception as err:  # noqa: BLE001
            print(f"   {type(err).__name__}: {err}")
        brief = None
        if fit:
            for artifact in fit.artifacts:
                if artifact.artifact_id == "fit_brief":
                    brief = get_data_parts(artifact.parts)[0]
        if brief:
            print(f"   {brief['roleTitle']} at {brief['company']}: {brief['verdict']}")
            for r in brief["requirements"]:
                print(f"   {r['fit']:<12} {r['requirement']}  {' '.join(r['links'])}")
        links = [link for r in (brief or {}).get("requirements", []) for link in r["links"]]
        check("   the task completed with a verdict and requirements",
              bool(fit) and fit.status.state == TaskState.TASK_STATE_COMPLETED and bool(brief and brief.get("verdict") and brief.get("requirements")),
              f"{state_name(fit.status.state) if fit else 'no task'}, {len((brief or {}).get('requirements', []))} requirements")
        check("   it links to pages of the site, as full https URLs",
              bool(links) and all(link.startswith("https://") for link in links), f"{len(links)} links")

        # 8. The fit task, looked up: the job description must not have been kept.
        if fit:
            try:
                kept = await streaming.get_task(GetTaskRequest(id=fit.id, history_length=10))
                check("8. GetTask on the fit task has no message history (the job description isn't kept)",
                      len(kept.history) == 0, f"{len(kept.history)} messages")
            except Exception as err:  # noqa: BLE001
                check("8. GetTask on the fit task", False, f"{type(err).__name__}: {err}")
        else:
            check("8. GetTask on the fit task", False, "no task from step 7")

    print(f"\n{'All checks passed.' if not failures else f'{failures} check(s) failed.'}")
    print('In the dev server\'s terminal: {"event":"a2a_auth_refused"} for 2 and 3, and two a2a_call lines.')
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    asyncio.run(main())
