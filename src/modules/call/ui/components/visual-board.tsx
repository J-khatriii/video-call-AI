"use client";

import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import { useCall } from "@stream-io/video-react-sdk";

interface Step {
    icon: string;
    heading: string;
    points: string[];
}

type Screen =
    | { kind: "explainer"; id: string; title: string; total: number; steps: Step[]; takeaway: string }
    | { kind: "document"; id: string; title: string; parts: string[]; total: number };

// Shows what the voice agent sends to the call: narrated explainers and written content
export const VisualBoard = () => {
    const call = useCall();
    const [screen, setScreen] = useState<Screen | null>(null);
    const [closedId, setClosedId] = useState("");
    const [copied, setCopied] = useState(false);
    const latest = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!call) return;

        return call.on("custom", (event) => {
            const data = event.custom;
            if (data?.type !== "screen") return;

            if (data.action === "explainer") {
                setScreen({ kind: "explainer", id: data.id, title: data.title, total: data.total, steps: [], takeaway: "" });
                return;
            }

            if (data.action === "document") {
                setCopied(false);
                setScreen((current) => {
                    const same = current?.kind === "document" && current.id === data.id;
                    const parts = same ? [...current.parts] : [];
                    parts[data.part] = data.text;
                    return { kind: "document", id: data.id, title: data.title, parts, total: data.parts };
                });
                return;
            }

            setScreen((current) => {
                if (current?.kind !== "explainer" || current.id !== data.id) return current;
                if (data.action === "done") return { ...current, takeaway: data.takeaway };

                const steps = [...current.steps];
                steps[data.index] = { icon: data.icon, heading: data.heading, points: data.points };
                return { ...current, steps };
            });
        });
    }, [call]);

    useEffect(() => {
        if (screen?.kind === "explainer") {
            latest.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
    }, [screen]);

    if (!screen || closedId === screen.id) return null;

    const content = screen.kind === "document" ? screen.parts.join("") : "";

    return (
        <div
            key={screen.id}
            className="absolute inset-y-0 right-0 z-10 flex w-full max-w-xl flex-col rounded-2xl border border-white/10 bg-[#101213]/95"
        >
            <style>{`
                @keyframes screen-in { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
                @keyframes screen-pop { 0% { transform: scale(0); } 70% { transform: scale(1.25); } 100% { transform: scale(1); } }
            `}</style>

            <div className="flex items-center justify-between gap-3 border-b border-white/10 p-4">
                <h3 className="truncate text-lg font-semibold">{screen.title}</h3>
                <div className="flex gap-2">
                    {screen.kind === "document" && (
                        <button
                            type="button"
                            onClick={() => navigator.clipboard.writeText(content).then(() => setCopied(true))}
                            className="rounded-full bg-emerald-500 px-3 py-1 text-sm font-medium text-black"
                        >
                            {copied ? "Copied" : "Copy"}
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => setClosedId(screen.id)}
                        className="rounded-full bg-white/10 px-3 py-1 text-sm hover:bg-white/20"
                    >
                        Close
                    </button>
                </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-4">
                {screen.kind === "document" ? (
                    <div className="space-y-3 text-sm leading-relaxed [&_a]:underline [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_p]:whitespace-pre-line [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5 [&_code]:font-mono [&_code]:text-emerald-300 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:bg-black [&_pre]:p-3">
                        <Markdown>{content}</Markdown>
                        {screen.parts.filter(Boolean).length < screen.total && <p className="text-white/50">Loading...</p>}
                    </div>
                ) : (
                    <>
                        <div className="mb-4 flex gap-1.5">
                            {Array.from({ length: screen.total }, (_, index) => (
                                <div
                                    key={index}
                                    className={`h-1.5 flex-1 rounded-full transition-colors duration-500 ${index < screen.steps.length ? "bg-emerald-400" : "bg-white/15"}`}
                                />
                            ))}
                        </div>

                        {screen.steps.length === 0 && <p className="text-sm text-white/50">Preparing...</p>}

                        {screen.steps.map((step, index) => {
                            const active = !screen.takeaway && index === screen.steps.length - 1;

                            return (
                                <div
                                    key={index}
                                    ref={index === screen.steps.length - 1 ? latest : null}
                                    className={`mb-3 flex gap-3 rounded-xl border p-4 transition-all duration-500 ${active ? "border-emerald-400 bg-emerald-400/10" : "border-white/10 bg-white/5"}`}
                                    style={{ animation: "screen-in 0.5s ease-out both" }}
                                >
                                    <span className="text-3xl" style={{ animation: "screen-pop 0.6s ease-out both" }}>
                                        {step.icon}
                                    </span>
                                    <div>
                                        <p className="font-semibold">{step.heading}</p>
                                        <ul className="mt-2 list-disc space-y-1 pl-4 text-sm text-white/80">
                                            {step.points.map((point, number) => (
                                                <li key={number} style={{ animation: `screen-in 0.5s ease-out ${0.4 + number * 0.8}s both` }}>
                                                    {point}
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                </div>
                            );
                        })}

                        {screen.takeaway && (
                            <div
                                className="rounded-xl bg-emerald-500 p-4 text-sm font-medium text-black"
                                style={{ animation: "screen-in 0.6s ease-out both" }}
                            >
                                {screen.takeaway}
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};