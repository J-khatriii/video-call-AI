"""Things the voice agent can put on the call screen: explainers and written content."""

import asyncio
import base64
import logging
import os
import re
import uuid

from google import genai
from google.genai import types
from pydantic import BaseModel
from vision_agents.core import Agent
from vision_agents.core.agents.events import UserTranscriptEvent

log = logging.getLogger("meet-agent")

DEFAULT_MODEL = "gemini-3.1-flash-lite"

SCREEN_RULES = """
You are a general assistant, like a capable colleague in the meeting. You can help with
anything: questions, brainstorming, writing, emails, code, planning and analysis.

Most of the time, just answer out loud. Do NOT use a screen tool for greetings, small talk,
opinions, yes or no questions, quick facts, or anything you can answer in a few sentences.

Use write_content when the user wants something to read or copy: code, an email, a message,
a list, a plan or a draft, or asks you to change the one already on screen.

Use explain_visually only when the user asks to see, show, draw or visualise something, or
asks for a detailed or step by step explanation of a process.

People can attach images, PDFs and text files in the side panel. You cannot see them
yourself: when asked about a file, image or document they shared, call read_attachments.

Messages starting with [Narrator] come from the program, not the user. Say what they ask,
then stop, and never call a tool for them.
""".strip()


class Step(BaseModel):
    icon: str
    heading: str
    points: list[str]
    narration: str


class Explainer(BaseModel):
    title: str
    steps: list[Step]
    takeaway: str


EXPLAINER_PROMPT = (
    "Create a visual explainer of 3 to 5 steps. Be specific: name the real parts, say what "
    "actually happens and why, and use one concrete running example across the steps. "
    "For each step: icon is one emoji; heading is at most 6 words; points are 2 or 3 facts "
    "of at most 16 words each; narration is what a presenter says aloud for this step, "
    "in at most 2 short sentences. takeaway is one sentence."
)

WRITER_PROMPT = (
    "You write the content shown on a meeting screen. Return only the content itself in "
    "Markdown, complete and ready to use, with no preamble. Put code in fenced blocks with "
    "a language. For emails start with a 'Subject:' line. Do not use tables. Do not invent "
    "names, dates or facts you were not given; use [placeholders]. If the request is a "
    "question, answer it directly and concisely."
)

# Typed requests containing these become a visual explainer
VISUAL_REQUEST = re.compile(
    r"\b(show me|visuali[sz]e|visually|diagram|draw|step[- ]by[- ]step)\b", re.IGNORECASE
)
MAX_FILES = 3
MAX_FILE_BYTES = 4 * 1024 * 1024
TEXT_FILES = (".txt", ".md", ".csv", ".json", ".log", ".py", ".js", ".ts", ".tsx", ".html", ".css", ".sql")


def file_part(name: str, mime: str, data: str) -> types.Part:
    """Turn an uploaded file (base64) into something the text model can read."""
    raw = base64.b64decode(data, validate=True)
    if len(raw) > MAX_FILE_BYTES:
        raise ValueError("Files must be 4 MB or smaller")
    if mime in ("image/png", "image/jpeg", "image/webp", "application/pdf"):
        return types.Part.from_bytes(data=raw, mime_type=mime)
    if mime.startswith("text/") or name.lower().endswith(TEXT_FILES):
        text = raw.decode("utf-8", errors="replace")[:60000]
        return types.Part.from_text(text=f"Attached file {name}:\n{text}")
    raise ValueError("Only images, PDFs and text files are supported")


async def generate(
    prompt: str, system: str, schema: type[BaseModel] | None = None, files: list | None = None
) -> str:
    """Ask the text model for content. The voice model is not good at long writing."""
    config = types.GenerateContentConfig(system_instruction=system)
    if schema:
        config.response_mime_type = "application/json"
        config.response_schema = schema
    client = genai.Client()
    response = await asyncio.wait_for(
        client.aio.models.generate_content(
            model=os.getenv("CONTENT_MODEL", DEFAULT_MODEL),
            contents=[*(files or []), prompt],
            config=config,
        ),
        timeout=25,
    )
    if not response.text:
        raise ValueError("The model returned nothing")
    return response.text


def queued_seconds(agent: Agent) -> float:
    """How much generated speech is still waiting to be played."""
    track = agent.audio_track
    if track is None:
        return 0.0
    # The library has no public way to ask this
    return track._buffered_samples / track.sample_rate


async def wait_for_speech(agent: Agent, start_timeout: float = 8.0, quiet: float = 1.2) -> None:
    """Wait for the agent to start speaking, then for it to finish."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + start_timeout
    while queued_seconds(agent) < 0.2 and loop.time() < deadline:
        await asyncio.sleep(0.1)

    deadline = loop.time() + 45
    quiet_since = None
    while loop.time() < deadline:
        if queued_seconds(agent) >= 0.1:
            quiet_since = None
        elif quiet_since is None:
            quiet_since = loop.time()
        elif loop.time() - quiet_since >= quiet:
            return
        await asyncio.sleep(0.1)


def recent_conversation(agent: Agent, limit: int = 40) -> str:
    """What has been said in the meeting so far, newest last."""
    conversation = getattr(agent, "conversation", None)
    if conversation is None:
        return ""
    lines = [
        f"{'Assistant' if m.role == 'assistant' else 'Participant'}: {m.content}"
        for m in conversation.messages[-limit:]
        if m.role in ("user", "assistant") and m.content
    ]
    return "\n".join(lines)[-12000:]


def add_screen_tools(agent: Agent):
    """Register the screen tools. Returns a function that handles side panel requests."""
    state: dict = {
        "narration": None,
        "document": "",
        "heard": 0,
        "files": {},  # name -> part
        "typed": None,  # the typed request being worked on
        "muted": False,
    }
    llm = agent.llm
    emit_audio = llm._emit_audio_output_event
    emit_done = llm._emit_audio_output_done_event

    # Stop has to drop the rest of the current reply, and the library has no public switch
    def gated_audio(*args, **kwargs):
        if not state["muted"]:
            emit_audio(*args, **kwargs)

    def gated_done(*args, **kwargs):
        state["muted"] = False
        emit_done(*args, **kwargs)

    llm._emit_audio_output_event = gated_audio
    llm._emit_audio_output_done_event = gated_done

    async def say(instruction: str) -> None:
        state["muted"] = False
        async for _ in llm.simple_response(f"[Narrator] {instruction}"):
            pass

    async def stop() -> None:
        """Cancel the current question: its generation, narration and speech."""
        if state["typed"]:
            state["typed"].cancel()
        stop_narration()
        if llm._agent_audio_started:
            state["muted"] = True
        await llm.interrupt()
        if agent.audio_track is not None:
            await agent.audio_track.flush()

    def files() -> list:
        return list(state["files"].values())

    async def send(action: str, **data) -> None:
        await agent.send_custom_event({"type": "screen", "action": action, **data})

    def stop_narration() -> None:
        task = state["narration"]
        if task and not task.done():
            task.cancel()

    async def narrate(board: str, explainer: Explainer, after_intro: bool, speak: bool) -> None:
        """Show one step, wait until it has been spoken, then show the next."""
        steps = explainer.steps[:5]
        shown = 0

        async def show_next() -> None:
            nonlocal shown
            step = steps[shown]
            await send(
                "step",
                id=board,
                index=shown,
                icon=step.icon[:8],
                heading=step.heading[:80],
                points=[point[:200] for point in step.points[:3]],
            )
            shown += 1

        try:
            if not speak:
                while shown < len(steps):
                    await show_next()
                    await asyncio.sleep(1.5)
                await send("done", id=board, takeaway=explainer.takeaway[:300])
                return
            if after_intro:
                await wait_for_speech(agent)  # the short "let me show you"
            while shown < len(steps):
                narration = steps[shown].narration
                await show_next()
                state["heard"] = 0
                await say(f"Say this to the meeting, naturally, then stop: {narration}")
                await wait_for_speech(agent)
            await send("done", id=board, takeaway=explainer.takeaway[:300])
        except asyncio.CancelledError:
            # Interrupted: show the rest at once so nothing is lost
            while shown < len(steps):
                await show_next()
            await send("done", id=board, takeaway=explainer.takeaway[:300])
        except Exception:
            log.exception("Narration failed")

    async def make_explainer(topic: str, after_intro: bool, speak: bool = True) -> None:
        stop_narration()
        context = recent_conversation(agent, 10)
        prompt = f"{topic}\n\nRecent conversation, for context only:\n{context}" if context else topic
        explainer = Explainer.model_validate_json(
            await generate(prompt, EXPLAINER_PROMPT, Explainer, files=files())
        )
        board = uuid.uuid4().hex[:8]
        await send("explainer", id=board, title=explainer.title[:100], total=len(explainer.steps[:5]))
        state["narration"] = asyncio.create_task(narrate(board, explainer, after_intro, speak))

    async def make_document(request: str) -> str:
        prompt = request
        context = recent_conversation(agent)
        if context:
            prompt += f"\n\nMeeting conversation so far (use only if relevant):\n{context}"
        if state["document"]:
            prompt += f"\n\nLast thing written (use only if asked to change it):\n{state['document']}"
        text = await generate(prompt, WRITER_PROMPT, files=files())
        state["document"] = text
        board = uuid.uuid4().hex[:8]
        # Stream limits a custom event to 5KB, so long content goes in pieces
        parts = [text[i : i + 700] for i in range(0, len(text), 700)]
        for number, part in enumerate(parts):
            await send("document", id=board, title=request[:80], part=number, parts=len(parts), text=part)
        return text

    @agent.llm.register_function(
        description="Show an animated, narrated explainer on the meeting screen. Only when the "
        "user asks to see or visualise something, or for a detailed step by step explanation. "
        "topic: the full question, with any context the user gave."
    )
    async def explain_visually(topic: str) -> str:
        log.info("explain_visually: %s", topic)
        try:
            await make_explainer(topic, after_intro=True)
        except Exception:
            log.exception("Could not create the explainer")
            return "The visual failed. Answer out loud instead, briefly."
        return "Say only 'Let me show you.' The program will then tell you what to say."

    @agent.llm.register_function(
        description="Write something on the meeting screen for the user to read or copy: code, "
        "email, message, document, list or plan. Also use it to change what is on screen. "
        "request: exactly what to write, with every detail the user gave."
    )
    async def write_content(request: str) -> str:
        log.info("write_content: %s", request)
        stop_narration()
        try:
            await make_document(request)
        except Exception:
            log.exception("Could not write the content")
            return "Writing failed. Tell the user briefly and offer to try again."
        return "It is on screen. Say so in one short sentence. Do not read it aloud."

    @agent.llm.register_function(
        description="Read the images, PDFs or files attached in the side panel to answer a "
        "question about them. question: what the user wants to know."
    )
    async def read_attachments(question: str) -> str:
        if not state["files"]:
            return "Nothing is attached. Ask them to attach it with the paperclip in the AI panel."
        try:
            return await generate(
                question, "Answer from the attached files, in a few sentences.", files=files()
            )
        except Exception:
            log.exception("Could not read the attachments")
            return "Reading the file failed. Tell the user briefly."

    async def answer_typed(text: str, speak: bool) -> None:
        if VISUAL_REQUEST.search(text):
            await make_explainer(text, after_intro=False, speak=speak)
            return
        written = await make_document(text)
        if speak:
            await say(
                "In one or two sentences, tell the meeting the gist of what is now on screen. "
                f"They asked: {text[:200]}\nIt says: {written[:1200]}"
            )

    async def ask(kind: str, text: str = "", speak: bool = True, file: dict | None = None) -> dict:
        """A request from the side panel."""
        log.info("panel %s: %s", kind, text[:100])
        if kind == "stop":
            await stop()
        elif kind == "attach" and file:
            name = str(file["name"])[:80]
            if name not in state["files"] and len(state["files"]) >= MAX_FILES:
                raise ValueError("Remove a file first: up to 3 can be attached")
            state["files"][name] = file_part(name, str(file["type"]), file["data"])
        elif kind == "detach":
            state["files"].pop(text, None)
        elif kind == "ask":
            stop_narration()
            state["muted"] = False
            task = state["typed"] = asyncio.create_task(answer_typed(text, speak))
            try:
                await task
            except asyncio.CancelledError:
                if not task.cancelled():
                    raise
                return {"cancelled": True}
            finally:
                state["typed"] = None
        else:
            raise ValueError("Unknown request")
        return {}

    async def on_user_transcript(event: UserTranscriptEvent) -> None:
        # If someone starts talking over the explainer, stop narrating
        # The transcript arrives in small pieces, so count words across them
        state["muted"] = False
        state["heard"] += len(event.text.split())
        if state["heard"] >= 3:
            stop_narration()

    agent.subscribe(on_user_transcript)
    return ask