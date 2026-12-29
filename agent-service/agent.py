"""Small service that puts a Gemini voice agent into a Stream call.

Run (from this folder):  conda activate meetagent
                         uvicorn agent:app --port 8000
"""
import asyncio
import logging

from dotenv import load_dotenv
from fastapi import FastAPI
from pydantic import BaseModel
from vision_agents.core import Agent, User
from vision_agents.plugins import gemini, getstream

load_dotenv()
# Temporary: save detailed Stream logs with timestamps to agent-debug.log
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    handlers=[logging.FileHandler("agent-debug.log", encoding="utf-8"), logging.StreamHandler()],
    force=True,
)
logging.getLogger("getstream").setLevel(logging.DEBUG)
log = logging.getLogger("meet-agent")

app = FastAPI()
active: dict[str, asyncio.Task] = {}  # one agent per call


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
            instructions=req.instructions,
            llm=gemini.Realtime(),
        )
        call = await agent.create_call(req.call_type, req.call_id)
        async with agent.join(call, participant_wait_timeout=0):
            async for _ in agent.llm.simple_response("Greet the user briefly"):
                pass
            await agent.finish()
    except Exception:
        log.exception("Agent failed for call %s", req.call_id)
    finally:
        active.pop(req.call_id, None)


@app.post("/join")
async def join(req: JoinRequest):
    if req.call_id not in active:
        active[req.call_id] = asyncio.create_task(run_agent(req))
    return {"ok": True}