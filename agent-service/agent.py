"""Small service that puts a Gemini voice agent into a Stream call.

Run (from this folder):  conda activate meetagent
                         uvicorn agent:app --port 8000
Needs in .env (same folder): STREAM_API_KEY, STREAM_API_SECRET, GOOGLE_API_KEY
"""
import asyncio
import logging

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from vision_agents.core import Agent, User
from vision_agents.plugins import gemini, getstream

from screen_tools import SCREEN_RULES, add_screen_tools

load_dotenv()
# Save logs with timestamps to agent-debug.log
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    handlers=[logging.FileHandler("agent-debug.log", encoding="utf-8"), logging.StreamHandler()],
    force=True,
)
log = logging.getLogger("meet-agent")

app = FastAPI()
active: dict[str, asyncio.Task] = {}  # one agent per call
panels: dict = {}  # call id -> handler for requests typed in the side panel


class JoinRequest(BaseModel):
    call_id: str
    agent_id: str
    agent_name: str
    instructions: str
    call_type: str = "default"


async def run_agent(req: JoinRequest) -> None:
    try:
        agent = Agent(
            edge=getstream.Edge(),
            # Same id as in your database, so transcripts map to this agent
            agent_user=User(id=req.agent_id, name=req.agent_name),
            instructions=f"{req.instructions}\n\n{SCREEN_RULES}",
            llm=gemini.Realtime(),
        )
        ask = add_screen_tools(agent, req.instructions)
        call = await agent.create_call(req.call_type, req.call_id)
        async with agent.join(call, participant_wait_timeout=0):
            panels[req.call_id] = ask
            async for _ in agent.llm.simple_response("Greet the user briefly"):
                pass
            await agent.finish()
    except Exception:
        log.exception("Agent failed for call %s", req.call_id)
    finally:
        active.pop(req.call_id, None)
        panels.pop(req.call_id, None)


@app.post("/join")
async def join(req: JoinRequest):
    if req.call_id not in active:
        active[req.call_id] = asyncio.create_task(run_agent(req))
    return {"ok": True}


class AskRequest(BaseModel):
    call_id: str
    kind: str  # "ask", "stop", "attach", "detach", "continue" or "replay"
    text: str = ""
    speak: bool = True
    file: dict | None = None  # {name, type, data (base64)}


def explain(error: Exception) -> str:
    """Say what actually went wrong with an AI request."""
    code = getattr(error, "code", None)  # set on errors returned by Gemini
    if code == 429:
        return "Gemini's free limit is reached. Wait a minute; if it keeps failing, the daily limit is used up."
    if code in (500, 503):
        return "Gemini is busy right now. Try again in a moment."
    if isinstance(error, TimeoutError):
        return "Gemini took too long to answer. Try again."
    if isinstance(error, (httpx.TransportError, ConnectionError, OSError)):
        return "Could not reach Gemini. Check your internet connection."
    return f"AI request failed: {type(error).__name__}: {str(error)[:200]}"


@app.post("/ask")
async def ask_agent(req: AskRequest):
    ask = panels.get(req.call_id)
    if ask is None:
        raise HTTPException(404, "The agent is not in this meeting")
    try:
        result = await ask(req.kind, req.text, req.speak, req.file)
    except ValueError as error:
        log.warning("Panel request refused: %s", error)
        raise HTTPException(400, str(error))
    except Exception as error:
        log.exception("Panel request failed")
        raise HTTPException(502, explain(error))
    return {"ok": True, **result}