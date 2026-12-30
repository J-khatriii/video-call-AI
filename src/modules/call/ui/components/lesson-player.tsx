"use client";

import { useEffect, useState } from "react";
import { useCall } from "@stream-io/video-react-sdk";
import { ChevronLeftIcon, ChevronRightIcon, PlayIcon, RotateCcwIcon, XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

interface Actor { id: string; emoji: string; label: string; x: number; y: number; effect: string }
interface Arrow { start: string; end: string; label: string; carries: string }
interface Card { emoji: string; title: string; detail: string }
interface Fact { value: string; label: string }
interface Scene {
    layout: "cards" | "flow";
    heading: string;
    caption: string;
    actors: Actor[];
    arrows: Arrow[];
    cards: Card[];
    facts: Fact[];
    tip: string;
    mistake: string;
}

export interface Lesson {
    id: string;
    title: string;
    total: number;
    scenes: Scene[];
    status: "playing" | "paused" | "done";
    takeaway: string;
    closed: boolean;
    // Animated drawings by scene number, received in pieces
    art?: Record<number, { parts: string[]; total: number }>;
}

// Listens for the lesson the voice agent is teaching
export const useLesson = () => {
    const call = useCall();
    const [lesson, setLesson] = useState<Lesson | null>(null);

    useEffect(() => {
        if (!call) return;

        return call.on("custom", (event) => {
            const data = event.custom;
            if (data?.type !== "screen") return;

            if (data.action === "explainer") {
                setLesson({ id: data.id, title: data.title, total: data.total, scenes: [], status: "playing", takeaway: "", closed: false });
                return;
            }

            setLesson((current) => {
                if (!current || current.id !== data.id) return current;
                if (data.action === "cancel") return null;
                if (data.action === "paused") return { ...current, status: "paused" };
                if (data.action === "done") return { ...current, status: "done", takeaway: data.takeaway };
                if (data.action === "art") {
                    const parts = [...(current.art?.[data.index]?.parts ?? [])];
                    parts[data.part] = data.text;
                    return { ...current, art: { ...current.art, [data.index]: { parts, total: data.parts } } };
                }
                if (data.action !== "step" || !data.scene) return current;

                const scenes = [...current.scenes];
                scenes[data.index] = { heading: data.heading, caption: data.points[0] ?? "", ...data.scene };
                return { ...current, scenes, status: "playing", closed: false };
            });
        });
    }, [call]);

    const close = () => setLesson((current) => current && { ...current, closed: true });

    return { lesson: lesson?.closed ? null : lesson, close };
};

const WIDTH = 160;
const HEIGHT = 90;

// Places the actors on the stage and pushes apart any that would overlap
const layout = (actors: Actor[]) => {
    const placed = actors.map((actor) => ({
        ...actor,
        px: 18 + (Math.min(100, Math.max(0, actor.x)) / 100) * (WIDTH - 36),
        py: 18 + (Math.min(100, Math.max(0, actor.y)) / 100) * (HEIGHT - 36),
    }));

    for (let round = 0; round < 20; round++) {
        placed.forEach((a, i) =>
            placed.slice(i + 1).forEach((b) => {
                const dx = b.px - a.px || 0.1;
                const dy = b.py - a.py;
                const distance = Math.hypot(dx, dy);
                if (distance >= 34) return;

                const push = (34 - distance) / 2;
                const clampX = (value: number) => Math.min(WIDTH - 18, Math.max(18, value));
                const clampY = (value: number) => Math.min(HEIGHT - 18, Math.max(18, value));
                a.px = clampX(a.px - (dx / distance) * push);
                a.py = clampY(a.py - (dy / distance) * push);
                b.px = clampX(b.px + (dx / distance) * push);
                b.py = clampY(b.py + (dy / distance) * push);
            }),
        );
    }

    return placed;
};

const SceneView = ({ scene, number }: { scene: Scene; number: number }) => {
    const actors = layout(scene.actors);
    const find = (id: string) => actors.find((actor) => actor.id === id);

    return (
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="h-full w-full" role="img" aria-label={scene.heading}>
            <defs>
                <marker id="arrowhead" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto">
                    <path d="M0 0L10 5L0 10z" className="fill-emerald-400" />
                </marker>
            </defs>

            {scene.arrows.map((arrow, index) => {
                const from = find(arrow.start);
                const to = find(arrow.end);
                if (!from || !to) return null;

                // Stop short of the actors so the line doesn't run through them
                const length = Math.hypot(to.px - from.px, to.py - from.py) || 1;
                const ux = (to.px - from.px) / length;
                const uy = (to.py - from.py) / length;
                const path = `M${from.px + ux * 11} ${from.py + uy * 11}L${to.px - ux * 12} ${to.py - uy * 12}`;

                return (
                    <g key={`${number}-${index}`} style={{ animation: `lesson-in 0.5s ease-out ${0.4 + index * 0.3}s both` }}>
                        <path d={path} className="stroke-emerald-400" strokeWidth="0.8" strokeDasharray="3 2" fill="none" markerEnd="url(#arrowhead)" style={{ animation: "lesson-dash 1s linear infinite" }} />
                        <text x={(from.px + to.px) / 2} y={(from.py + to.py) / 2 - 3} textAnchor="middle" fontSize="4" className="fill-emerald-200">
                            {arrow.label}
                        </text>
                        {arrow.carries && (
                            <text fontSize="8" textAnchor="middle" dominantBaseline="central">
                                {arrow.carries}
                                <animateMotion dur="1.8s" begin={`${index * 0.4}s`} repeatCount="indefinite" path={path} />
                            </text>
                        )}
                    </g>
                );
            })}

            {/* Same key across scenes, so an actor glides to its new place */}
            {actors.map((actor) => (
                <g key={actor.id} style={{ transform: `translate(${actor.px}px, ${actor.py}px)`, transition: "transform 1s ease-in-out" }}>
                    <g style={{ animation: "lesson-pop 0.6s ease-out both" }}>
                        <rect x="-10" y="-10" width="20" height="20" rx="4" strokeWidth="0.5" className={actor.effect === "none" ? "fill-white/5 stroke-white/20" : "fill-emerald-400/15 stroke-emerald-400"} />
                        <g style={{ animation: actor.effect !== "none" ? `lesson-${actor.effect} 1.4s ease-in-out infinite` : undefined }}>
                            <text fontSize="9" textAnchor="middle" dominantBaseline="central">{actor.emoji}</text>
                        </g>
                        <text y="16" textAnchor="middle" fontSize="4.2" className="fill-white">{actor.label}</text>
                    </g>
                </g>
            ))}
        </svg>
    );
};

const CardsView = ({ cards }: { cards: Card[] }) => (
    <div className="m-auto grid w-full max-w-3xl grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((card, index) => (
            <div
                key={`${card.title}-${index}`}
                className="flex items-start gap-3 rounded-lg border border-white/10 bg-white/5 p-3"
                style={{ animation: `lesson-rise 0.5s ease-out ${index * 0.35}s both` }}
            >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-emerald-400/15 text-xl">{card.emoji}</span>
                <div className="min-w-0">
                    <p className="text-sm font-semibold">{card.title}</p>
                    <p className="text-sm text-white/70">{card.detail}</p>
                </div>
            </div>
        ))}
    </div>
);

interface Props {
    lesson: Lesson;
    onClose: () => void;
}

export const LessonPlayer = ({ lesson, onClose }: Props) => {
    const call = useCall();
    // null follows the live lesson; a number means the viewer picked a scene
    const [picked, setPicked] = useState<number | null>(null);

    useEffect(() => setPicked(null), [lesson.id, lesson.scenes.length]);

    const index = Math.min(picked ?? lesson.scenes.length - 1, lesson.scenes.length - 1);
    const scene = lesson.scenes[index];
    const art = lesson.art?.[index];
    const drawing = art && art.parts.filter(Boolean).length === art.total ? art.parts.join("") : "";

    const control = (kind: "continue" | "replay") => {
        setPicked(null);
        fetch("/api/agent", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ meetingId: call?.id, kind }),
        }).catch((error) => console.warn("Lesson control failed:", error));
    };

    return (
        <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg bg-sidebar text-white">
            <style>{`
                @keyframes lesson-in { from { opacity: 0; } to { opacity: 1; } }
                @keyframes lesson-rise { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }
                @keyframes lesson-pop { 0% { opacity: 0; transform: scale(0); } 70% { transform: scale(1.15); } 100% { opacity: 1; transform: scale(1); } }
                @keyframes lesson-dash { to { stroke-dashoffset: -5; } }
                @keyframes lesson-pulse { 50% { transform: scale(1.3); } }
                @keyframes lesson-bounce { 50% { transform: translateY(-3px); } }
                @keyframes lesson-shake { 25% { transform: translateX(-2px); } 75% { transform: translateX(2px); } }
                @keyframes lesson-spin { to { transform: rotate(360deg); } }
            `}</style>

            <div className="flex items-center justify-between gap-2 px-4 pt-3">
                <div className="min-w-0">
                    <p className="truncate text-xs text-emerald-300">{lesson.title}</p>
                    <h3 className="truncate text-lg font-semibold">{scene?.heading ?? "Preparing your lesson..."}</h3>
                </div>
                <Button variant="ghost" size="icon" aria-label="Close lesson" title="Close lesson" onClick={onClose}>
                    <XIcon />
                </Button>
            </div>

            {!drawing && scene && scene.facts.length > 0 && (
                <div key={`facts-${index}`} className="flex flex-wrap justify-center gap-3 px-4 pt-2">
                    {scene.facts.map((fact, number) => (
                        <div key={number} className="rounded-lg border border-emerald-400/40 px-4 py-1 text-center" style={{ animation: `lesson-rise 0.5s ease-out ${number * 0.2}s both` }}>
                            <p className="text-xl font-bold text-emerald-300">{fact.value}</p>
                            <p className="text-xs text-white/60">{fact.label}</p>
                        </div>
                    ))}
                </div>
            )}

            {drawing ? (
                <div className="min-h-0 flex-1 px-4 py-2">
                    {/* Shown as an image, so nothing inside the drawing can run */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                        key={index}
                        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawing)}`}
                        alt={scene?.heading ?? ""}
                        className="h-full w-full object-contain"
                        style={{ animation: "lesson-in 0.6s ease-out both" }}
                    />
                </div>
            ) : (
                <div key={scene?.layout === "cards" ? `cards-${index}` : "flow"} className="flex min-h-0 flex-1 overflow-y-auto px-4 py-2">
                    {!scene && <p className="m-auto animate-pulse text-sm text-white/60">This takes a few seconds...</p>}
                    {scene?.layout === "cards" && <CardsView cards={scene.cards} />}
                    {scene?.layout === "flow" && <SceneView scene={scene} number={index} />}
                </div>
            )}

            {scene && (scene.tip || scene.mistake) && (
                <div className="mx-4 mb-2 flex flex-col gap-2 md:flex-row">
                    {scene.tip && <p className="flex-1 rounded-md border-l-4 border-emerald-400 bg-white/5 px-3 py-1.5 text-xs"><b className="text-emerald-300">Tip </b>{scene.tip}</p>}
                    {scene.mistake && <p className="flex-1 rounded-md border-l-4 border-amber-400 bg-white/5 px-3 py-1.5 text-xs"><b className="text-amber-300">Avoid </b>{scene.mistake}</p>}
                </div>
            )}

            {scene && (
                <p className="mx-4 max-h-20 shrink-0 overflow-y-auto rounded-md bg-black/30 px-3 py-2 text-center text-sm">
                    {lesson.status === "done" && picked === null ? lesson.takeaway : scene.caption}
                </p>
            )}

            <div className="flex items-center gap-2 px-4 py-2">
                <Button variant="ghost" size="icon" aria-label="Previous scene" disabled={index <= 0} onClick={() => setPicked(index - 1)}>
                    <ChevronLeftIcon />
                </Button>
                <div className="flex flex-1 gap-1.5">
                    {Array.from({ length: lesson.total }, (_, number) => (
                        <button
                            key={number}
                            type="button"
                            aria-label={`Scene ${number + 1}`}
                            disabled={number >= lesson.scenes.length}
                            onClick={() => setPicked(number)}
                            className={`h-1.5 flex-1 rounded-full ${number === index ? "bg-emerald-300" : number < lesson.scenes.length ? "bg-emerald-700" : "bg-white/15"}`}
                        />
                    ))}
                </div>
                <Button variant="ghost" size="icon" aria-label="Next scene" disabled={index >= lesson.scenes.length - 1} onClick={() => setPicked(index + 1)}>
                    <ChevronRightIcon />
                </Button>
                {lesson.status === "paused" && (
                    <Button size="sm" onClick={() => control("continue")}>
                        <PlayIcon /> Continue
                    </Button>
                )}
                {lesson.status === "done" && (
                    <Button size="sm" onClick={() => control("replay")}>
                        <RotateCcwIcon /> Replay
                    </Button>
                )}
            </div>
        </div>
    );
};