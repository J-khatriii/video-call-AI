"""Things the voice agent can put on the call screen: explainers and written content."""

import asyncio
import base64
import json
import logging
import os
import re
import uuid
import xml.etree.ElementTree as ElementTree

from google import genai
from google.genai import types
from pydantic import BaseModel
from vision_agents.core import Agent
from vision_agents.core.agents.events import UserTranscriptEvent

log = logging.getLogger("meet-agent")

DEFAULT_MODEL = "gemini-3.8-flash"  # much better answers
BACKUP_MODEL = "gemini-3.1-flash-lite"  # used if the first is busy or out of free quota

SCREEN_RULES = """
Your instructions above define your role and what you help with. They always come first:
if they tell you to decline a topic, decline it politely. The screen tools only change how
an answer is presented, never what you are allowed to answer. If nothing above limits you,
help with anything: questions, brainstorming, writing, emails, code, planning and analysis.

Most of the time, just answer out loud. Do NOT use a screen tool for greetings, small talk,
opinions, yes or no questions, quick facts, or anything you can answer in a few sentences.

Use write_content when the user wants something to read or copy: code, an email, a message,
a list, a plan or a draft, or asks you to change the one already on screen.

Use explain_visually only when the user asks to be taught, or to see, show, draw or
visualise something, or asks for a step by step explanation. It plays an animated lesson.
Be a knowledgeable expert, not a search snippet. When someone wants help with a real task,
give exact quantities, timings and temperatures, explain why each thing matters, and warn
about common mistakes. This applies even where you were told to be concise.

Before teaching how to do something that depends on their choices (which version, how many
people, what they already have or know), ask one or two short questions and wait for the
answer. Then call explain_visually and put their answers in the topic. Skip the questions if
they already told you, or say to just show them. "How to make" or "how do I build" requests
with several steps are lessons. After a lesson, offer to go deeper and discuss follow-ups.

Use continue_lesson when a lesson was interrupted and the user wants to carry on.

People can attach images, PDFs and text files in the side panel. You cannot see them
yourself: when asked about a file, image or document they shared, call read_attachments.

Messages starting with [Narrator] come from the program, not the user. Say what they ask,
then stop, and never call a tool for them.
""".strip()


class Actor(BaseModel):
    id: str
    emoji: str
    label: str
    x: int
    y: int
    effect: str


class Arrow(BaseModel):
    start: str
    end: str
    label: str
    carries: str


class Card(BaseModel):
    emoji: str
    title: str
    detail: str


class Fact(BaseModel):
    value: str
    label: str


class Scene(BaseModel):
    layout: str
    heading: str
    narration: str
    actors: list[Actor]
    arrows: list[Arrow]
    cards: list[Card]
    facts: list[Fact]
    tip: str
    mistake: str


class Written(BaseModel):
    markdown: str
    spoken: str


class Explainer(BaseModel):
    allowed: bool
    refusal: str
    title: str
    scenes: list[Scene]
    takeaway: str
    question: str


EXPLAINER_PROMPT = (
    "You are an expert teacher making a narrated visual lesson for an adult. Teach it "
    "properly, in 6 to 9 scenes: what we are making or learning and why, what is needed with "
    "exact amounts, then each stage in order with real quantities, times and temperatures, "
    "how to tell it is going right, common mistakes, and how to finish. State any "
    "assumption you make, such as the number of servings. "
    "Each scene has a layout. 'cards': 2 to 6 cards (ingredients, tools, options, a checklist "
    "or a comparison), each with an emoji, a title of at most 4 words and a detail of at most "
    "12 words; leave actors and arrows empty. 'flow': show something happening, with 2 to 4 "
    "actors (emoji, label of at most 3 words, x and y from 0 to 100, at least 30 apart, "
    "effect one of none, pulse, shake, bounce, spin) joined by arrows (label of at most 3 "
    "words, carries is a travelling emoji or empty); leave cards empty. Mix both layouts and "
    "reuse actor ids so things move between scenes. "
    "facts: up to 3 key numbers for the scene, such as value '10 min', label 'boil'; may be "
    "empty. tip: a useful insider tip, or empty. mistake: what goes wrong if careless, or "
    "empty. heading is at most 6 words. narration is what the teacher says aloud: 2 to 4 "
    "natural sentences that explain why, adding to what is on screen rather than reading it. "
    "takeaway is one sentence. question asks what the viewer wants to go deeper on or checks "
    "they understood."
)

ART_PROMPT = (
    "You are a motion graphics illustrator. Draw ONE animated SVG for one scene of a lesson. "
    "Return only the SVG code. Root: <svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 800 450'>, "
    "with its own background. Draw the real things in this scene as detailed illustrations "
    "built from paths and shapes with gradients and shading. No emoji, and not just boxes "
    "with labels. Animate what actually happens, using CSS keyframes or SMIL: for example "
    "liquid pouring, bubbles and steam rising, a knife chopping, data travelling, gears "
    "turning. Bring parts in one after another, then keep the key motion looping. Pick the "
    "composition that suits this scene, such as a close-up, a cross-section, a before and "
    "after, a timeline, a chart or a wide view, and do not repeat the previous scene's. "
    "Keep text short and at least 20px, inside the frame, never overlapping. No scripts, no "
    "external images, fonts or links, no foreignObject. Keep it under 9000 characters."
)


def clean_svg(text: str) -> str:
    """Return the drawing if it is a usable SVG, otherwise an empty string."""
    start, end = text.find("<svg"), text.rfind("</svg>")
    if start < 0 or end < 0:
        return ""
    svg = text[start : end + 6]
    if len(svg) > 30000 or "<!DOCTYPE" in svg or "<!ENTITY" in svg:
        return ""
    if "xmlns=" not in svg.split(">", 1)[0]:
        svg = svg.replace("<svg", "<svg xmlns='http://www.w3.org/2000/svg'", 1)
    try:
        ElementTree.fromstring(svg)  # a broken drawing would show as a broken image
    except ElementTree.ParseError:
        return ""
    return svg


WRITER_PROMPT = (
    "You write what appears on a meeting screen and what the agent says about it. "
    "markdown: only the content itself, complete and ready to use, with no preamble. Put "
    "code in fenced blocks with a language. For emails start with a 'Subject:' line. Do not "
    "use tables. Do not invent names, dates or facts you were not given; use [placeholders]. "
    "If the request is a question, answer it directly and concisely. "
    "spoken: what the agent says aloud, in plain sentences without Markdown. For a question, "
    "the answer itself in at most 150 words. For code, emails or documents, one or two "
    "sentences about what you wrote."
)


def scope(instructions: str) -> str:
    """The agent's own instructions decide what may be answered, on screen as much as aloud."""
    return (
        "\n\nYou are acting as a meeting agent with the instructions below. They decide what you "
        "may help with. If the request falls outside what they allow, politely decline in one "
        "sentence instead of answering. Recapping this meeting and listing its action items "
        f"is always allowed.\nAGENT INSTRUCTIONS:\n{instructions}"
    )


# Typed requests containing these become a visual explainer
VISUAL_REQUEST = re.compile(
    r"\b(how (to|do (i|you)) (make|cook|bake|prepare|build|set up|install|fix)|teach me|tutorial|lesson|animate|show me|visuali[sz]e|visually|diagram|draw|step[- ]by[- ]step)\b", re.IGNORECASE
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
    prompt: str,
    system: str,
    schema: type[BaseModel] | None = None,
    files: list | None = None,
    timeouts: tuple[int, int] = (18, 9),
) -> str:
    """Ask the text model for content. The voice model is not good at long writing."""
    config = types.GenerateContentConfig(system_instruction=system)
    if schema:
        config.response_mime_type = "application/json"
        config.response_schema = schema
    client = genai.Client()
    models = [os.getenv("CONTENT_MODEL", DEFAULT_MODEL), BACKUP_MODEL]

    for model, timeout in zip(models, timeouts):
        try:
            response = await asyncio.wait_for(
                client.aio.models.generate_content(
                    model=model, contents=[*(files or []), prompt], config=config
                ),
                timeout=timeout,
            )
            if not response.text:
                raise ValueError("The model returned nothing")
            return response.text
        except Exception as error:
            if model == models[-1]:
                raise
            log.warning("%s failed (%s), trying %s", model, type(error).__name__, BACKUP_MODEL)
    raise AssertionError("unreachable")


def fit(event: dict) -> dict:
    """Stream rejects custom events over 5KB, so trim long text (non-Latin text is bulky)."""

    def trim(value, limit: int):
        if isinstance(value, str):
            return value[:limit]
        if isinstance(value, list):
            return [trim(item, limit) for item in value]
        if isinstance(value, dict):
            return {key: trim(item, limit) for key, item in value.items()}
        return value

    limit = 600
    while len(json.dumps(event)) > 4800 and limit > 20:
        limit = int(limit * 0.8)
        event = trim(event, limit)
    return event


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


def add_screen_tools(agent: Agent, instructions: str):
    """Register the screen tools. Returns a function that handles side panel requests."""
    state: dict = {
        "narration": None,
        "document": "",
        "heard": 0,
        "files": {},  # name -> part
        "typed": None,  # the typed request being worked on
        "lesson": None,
        "preparing": None,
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

    captions: dict = {"text": {}, "timers": set(), "flush": None}
    emit_transcript = llm._emit_agent_speech_transcription

    def queue_caption(who: str, text: str) -> None:
        """Collect words and send them a few times a second."""
        captions["text"][who] = captions["text"].get(who, "") + text

        async def flush() -> None:
            await asyncio.sleep(0.3)
            waiting, captions["text"] = captions["text"], {}
            captions["flush"] = None
            for speaker, words in waiting.items():
                await send("caption", who=speaker[:80], text=words[-300:])

        if captions["flush"] is None:
            captions["flush"] = asyncio.create_task(flush())

    def agent_transcript(text, *args, **kwargs):
        emit_transcript(text, *args, **kwargs)
        if state["muted"]:
            return
        # The words arrive before they are heard, so wait as long as the queued audio
        loop = asyncio.get_running_loop()

        def show() -> None:
            captions["timers"].discard(timer)
            queue_caption("agent", text)

        timer = loop.call_later(queued_seconds(agent), show)
        captions["timers"].add(timer)

    llm._emit_agent_speech_transcription = agent_transcript

    async def stop() -> None:
        """Cancel the current question: its generation, narration and speech."""
        if state["typed"]:
            state["typed"].cancel()
        stop_preparing()
        stop_narration()
        for timer in captions["timers"]:
            timer.cancel()
        captions["timers"].clear()
        if llm._agent_audio_started:
            state["muted"] = True
        await llm.interrupt()
        if agent.audio_track is not None:
            await agent.audio_track.flush()

    def files() -> list:
        return list(state["files"].values())

    async def send(action: str, **data) -> None:
        await agent.send_custom_event(fit({"type": "screen", "action": action, **data}))

    def stop_narration() -> None:
        task = state["narration"]
        if task and not task.done():
            task.cancel()

    async def draw(explainer: Explainer, index: int) -> str:
        scene = explainer.scenes[index]
        previous = explainer.scenes[index - 1].heading if index else "none"
        brief = (
            f"Lesson: {explainer.title}\nPrevious scene: {previous}\nThis scene: {scene.heading}\n"
            f"The teacher says: {scene.narration}\n"
            f"Things to show: {[card.title for card in scene.cards] + [actor.label for actor in scene.actors]}\n"
            f"Key numbers: {[f'{fact.value} {fact.label}' for fact in scene.facts]}"
        )
        try:
            return clean_svg(await generate(brief, ART_PROMPT, timeouts=(30, 20)))
        except Exception as error:
            log.warning("No drawing for scene %d (%s)", index, type(error).__name__)
            return ""

    def artwork(lesson: dict, index: int) -> asyncio.Task:
        """Start drawing a scene, once. Replays reuse the result."""
        if index not in lesson["art"]:
            lesson["art"][index] = asyncio.create_task(draw(lesson["explainer"], index))
        return lesson["art"][index]

    async def send_art(board: str, index: int, svg: str) -> None:
        parts = [svg[i : i + 700] for i in range(0, len(svg), 700)]
        for number, part in enumerate(parts):
            await send("art", id=board, index=index, part=number, parts=len(parts), text=part)

    async def narrate(after_intro: bool, speak: bool) -> None:
        """Play the current lesson from where it is, one scene at a time."""
        lesson = state["lesson"]
        board, explainer = lesson["board"], lesson["explainer"]
        scenes = explainer.scenes[:9]

        async def show(index: int) -> None:
            scene = scenes[index]
            # Stopping the narration must not throw away a drawing in progress
            svg = await asyncio.shield(artwork(lesson, index))
            if index + 1 < len(scenes):
                artwork(lesson, index + 1)  # draw the next one while this one is narrated
            if svg:
                await send_art(board, index, svg)
            actors = [
                {**actor.model_dump(), "id": actor.id[:20], "emoji": actor.emoji[:8], "label": actor.label[:24]}
                for actor in scene.actors[:4]
            ]
            arrows = [
                {**arrow.model_dump(), "label": arrow.label[:24], "carries": arrow.carries[:8]}
                for arrow in scene.arrows[:4]
            ]
            cards = [
                {"emoji": card.emoji[:8], "title": card.title[:40], "detail": card.detail[:90]}
                for card in scene.cards[:6]
            ]
            await send(
                "step",
                id=board,
                index=index,
                icon=(cards or actors or [{"emoji": ""}])[0]["emoji"],
                heading=scene.heading[:60],
                points=[scene.narration[:600]],
                scene={
                    "layout": "cards" if cards else "flow",
                    "actors": actors,
                    "arrows": arrows,
                    "cards": cards,
                    "facts": [{"value": f.value[:14], "label": f.label[:24]} for f in scene.facts[:3]],
                    "tip": scene.tip[:160],
                    "mistake": scene.mistake[:160],
                },
            )

        try:
            if after_intro:
                await wait_for_speech(agent, start_timeout=1)  # let the short reply finish
            while lesson["next"] < len(scenes):
                index = lesson["next"]
                await show(index)
                if speak:
                    state["heard"] = 0
                    await say(f"Say this to the meeting, naturally, then stop: {scenes[index].narration}")
                    await wait_for_speech(agent)
                else:
                    await asyncio.sleep(4)
                lesson["next"] = index + 1
            await send("done", id=board, takeaway=explainer.takeaway[:300])
            if speak and explainer.question:
                await say(f"Ask the viewer this, then wait for their answer: {explainer.question[:300]}")
        except asyncio.CancelledError:
            if lesson["next"] < len(scenes):
                await send("paused", id=board)
        except Exception:
            log.exception("Narration failed")

    def play(after_intro: bool = False, speak: bool = True) -> None:
        stop_narration()
        state["narration"] = asyncio.create_task(narrate(after_intro, speak))

    async def make_explainer(topic: str, after_intro: bool, speak: bool = True) -> None:
        stop_narration()
        context = recent_conversation(agent, 20)
        prompt = f"{topic}\n\nRecent conversation, for context:\n{context}" if context else topic
        board = uuid.uuid4().hex[:8]
        await send("explainer", id=board, title=topic[:100], total=0)
        try:
            explainer = Explainer.model_validate_json(
                await generate(
                    prompt,
                    EXPLAINER_PROMPT + scope(instructions),
                    Explainer,
                    files=files(),
                    timeouts=(60, 30),
                )
            )
        except BaseException:
            await send("cancel", id=board)
            raise
        if not explainer.allowed:
            await send("cancel", id=board)
            await send_document(board + "x", topic, explainer.refusal)
            if speak:
                await say(f"Say this aloud, then stop: {explainer.refusal}")
            return
        await send("explainer", id=board, title=explainer.title[:100], total=len(explainer.scenes[:9]))
        if state["lesson"]:
            for task in state["lesson"]["art"].values():
                task.cancel()
        lesson = state["lesson"] = {"board": board, "explainer": explainer, "next": 0, "art": {}}
        # Have the first picture ready before the agent starts talking
        await asyncio.shield(artwork(lesson, 0))
        play(after_intro, speak)

    def stop_preparing() -> None:
        task = state["preparing"]
        if task and not task.done():
            task.cancel()

    async def send_document(board: str, title: str, text: str) -> None:
        # Stream limits a custom event to 5KB, so long content goes in pieces
        parts = [text[i : i + 700] for i in range(0, len(text), 700)] or [""]
        for number, part in enumerate(parts):
            await send("document", id=board, title=title[:80], part=number, parts=len(parts), text=part)

    async def make_document(request: str) -> Written:
        prompt = request
        context = recent_conversation(agent)
        if context:
            prompt += f"\n\nMeeting conversation so far (use only if relevant):\n{context}"
        if state["document"]:
            prompt += f"\n\nLast thing written (use only if asked to change it):\n{state['document']}"
        written = Written.model_validate_json(
            await generate(prompt, WRITER_PROMPT + scope(instructions), Written, files=files())
        )
        state["document"] = written.markdown
        await send_document(uuid.uuid4().hex[:8], request, written.markdown)
        return written

    @agent.llm.register_function(
        description="Show an animated, narrated explainer on the meeting screen. Only when the "
        "user asks to see or visualise something, or for a detailed step by step explanation. "
        "topic: the full question, with any context the user gave."
    )
    async def explain_visually(topic: str) -> str:
        log.info("explain_visually: %s", topic)
        stop_preparing()

        async def prepare() -> None:
            try:
                await make_explainer(topic, after_intro=True)
            except Exception:
                log.exception("Could not create the explainer")
                await say("Tell them briefly that the lesson could not be prepared, then stop.")

        state["preparing"] = asyncio.create_task(prepare())
        return "Say only one short sentence: you are preparing the lesson. The program then tells you what to say."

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
                question,
                "Answer from the attached files, in a few sentences." + scope(instructions),
                files=files(),
            )
        except Exception:
            log.exception("Could not read the attachments")
            return "Reading the file failed. Tell the user briefly."

    @agent.llm.register_function(
        description="Carry on with the animated lesson after it was interrupted."
    )
    async def continue_lesson() -> str:
        if not state["lesson"] or state["lesson"]["next"] >= len(state["lesson"]["explainer"].scenes[:9]):
            return "There is no unfinished lesson."
        play(after_intro=True)
        return "Say only 'Let's carry on.' The program will then tell you what to say."

    async def answer_typed(text: str, speak: bool) -> dict:
        if VISUAL_REQUEST.search(text):
            await make_explainer(text, after_intro=False, speak=speak)
            return {}
        written = await make_document(text)
        if not speak:
            return {}
        line = f"Say this aloud to the meeting, then stop: {written.spoken[:900]}"
        for _ in range(2):
            await say(line)
            loop = asyncio.get_running_loop()
            deadline = loop.time() + 6
            while loop.time() < deadline:
                if queued_seconds(agent) > 0.1:
                    return {}
                await asyncio.sleep(0.1)
            log.warning("No speech came back for a typed question")
        return {"note": "The answer is here, but the voice did not respond."}

    async def ask(kind: str, text: str = "", speak: bool = True, file: dict | None = None) -> dict:
        """A request from the side panel."""
        log.info("panel %s: %s", kind, text[:100])
        if kind == "stop":
            await stop()
        elif kind in ("continue", "replay") and state["lesson"]:
            await stop()
            state["muted"] = False
            if kind == "replay":
                state["lesson"]["next"] = 0
                explainer = state["lesson"]["explainer"]
                await send(
                    "explainer",
                    id=state["lesson"]["board"],
                    title=explainer.title[:100],
                    total=len(explainer.scenes[:9]),
                )
            play(speak=speak)
        elif kind == "attach" and file:
            name = str(file["name"])[:80]
            part = file_part(name, str(file["type"]), file["data"])
            state["files"].pop(name, None)
            state["files"][name] = part
            # Keep only the newest few for follow-up questions
            while len(state["files"]) > MAX_FILES:
                state["files"].pop(next(iter(state["files"])))
        elif kind == "detach":
            state["files"].pop(text, None)
        elif kind == "ask":
            stop_narration()
            state["muted"] = False
            task = state["typed"] = asyncio.create_task(answer_typed(text, speak))
            try:
                return await task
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
        participant = event.participant
        queue_caption(getattr(participant, "user_id", "") or "user", event.text)
        # If someone starts talking over the explainer, stop narrating
        # The transcript arrives in small pieces, so count words across them
        state["muted"] = False
        state["heard"] += len(event.text.split())
        if state["heard"] >= 3:
            stop_narration()

    agent.subscribe(on_user_transcript)
    return ask