"""Small service that puts a Gemini voice agent into a Stream call.

Run:  uv run uvicorn agent:app --port 8000
Needs in .env (same folder): STREAM_API_KEY, STREAM_API_SECRET, GOOGLE_API_KEY
"""
import asyncio
import logging
import os
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from vision_agents.core import Agent, User
from vision_agents.plugins import gemini, getstream

load_dotenv(Path(__file__).with_name(".env"))
logging.basicConfig(level=logging.INFO)
log = logging.getLogger("meet-agent")

app = FastAPI()
active: dict[str, asyncio.Task] = {}  # one agent per call


class JoinRequest(BaseModel):
    call_id: str
    agent_id: str
    agent_name: str
    instructions: str
    call_type: str = "default"


async def run_agent(
    req: JoinRequest,
    joined: asyncio.Event,
    startup_error: list[str],
) -> None:
    try:
        agent = Agent(
            edge=getstream.Edge(),
            # Same id as in your database, so transcripts map to this agent
            agent_user=User(id=req.agent_id, name=req.agent_name),
            instructions=req.instructions,
            llm=gemini.Realtime(),
        )
        call = await agent.create_call(req.call_type, req.call_id)
        async with agent.join(call):
            joined.set()
            await agent.simple_response("Greet the user briefly")
            await agent.finish()
    except Exception as error:
        if not joined.is_set():
            startup_error.append(str(error))
            joined.set()
        log.exception("Agent failed for call %s", req.call_id)
    finally:
        active.pop(req.call_id, None)


@app.post("/join")
async def join(req: JoinRequest):
    missing_settings = [
        name
        for name in ("STREAM_API_KEY", "STREAM_API_SECRET", "GOOGLE_API_KEY")
        if not os.getenv(name)
    ]
    if missing_settings:
        raise HTTPException(
            status_code=503,
            detail=f"Missing agent service settings: {', '.join(missing_settings)}",
        )

    task = active.get(req.call_id)
    if task is not None and not task.done():
        return {"ok": True, "status": "already_joining"}

    joined = asyncio.Event()
    startup_error: list[str] = []
    task = asyncio.create_task(run_agent(req, joined, startup_error))
    active[req.call_id] = task

    try:
        await asyncio.wait_for(joined.wait(), timeout=30)
    except asyncio.TimeoutError:
        task.cancel()
        raise HTTPException(status_code=504, detail="Agent join timed out")

    if startup_error:
        raise HTTPException(status_code=502, detail="Agent failed to join the call")

    return {"ok": True}
