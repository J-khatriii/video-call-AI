"use client";

import { useEffect, useState } from "react";
import { CompositeButton, useCall, useCallStateHooks } from "@stream-io/video-react-sdk";
import { CaptionsIcon } from "lucide-react";

// Same component as Stream's mic and camera buttons, so the size and style match
export const CaptionsButton = ({ visible, onToggle }: { visible: boolean; onToggle: () => void }) => (
    <CompositeButton active={visible} variant="primary" title={visible ? "Hide captions" : "Show captions"} onClick={onToggle}>
        <CaptionsIcon size={20} />
    </CompositeButton>
);

interface Line {
    who: string;
    text: string;
    at: number;
}

// Subtitles under the video, built from the words the voice model hears and says
export const Captions = ({ visible }: { visible: boolean }) => {
    const call = useCall();
    const { useParticipants } = useCallStateHooks();
    const participants = useParticipants();
    const [line, setLine] = useState<Line | null>(null);

    useEffect(() => {
        if (!call) return;

        return call.on("custom", (event) => {
            const data = event.custom;
            if (data?.type !== "screen" || data.action !== "caption") return;

            const who = data.who === "agent" ? (event.user?.name ?? "Assistant") : data.who;
            const now = Date.now();
            setLine((current) => {
                const previous = current && current.who === who && now - current.at < 2500 ? current.text : "";
                return { who, text: previous + data.text, at: now };
            });
        });
    }, [call]);

    // Clear after a few seconds of silence
    useEffect(() => {
        if (!line) return;
        const timer = setTimeout(() => setLine(null), 4000);
        return () => clearTimeout(timer);
    }, [line]);

    if (!visible) return null;

    const speaker = participants.find((participant) => participant.userId === line?.who);
    const name = speaker?.isLocalParticipant ? "You" : (speaker?.name ?? line?.who);
    // Keep the newest words, starting at a whole word
    const text = line && line.text.length > 130 ? line.text.slice(-130).replace(/^\S*\s/, "") : line?.text;

    return (
        <div className="flex h-12 shrink-0 items-center justify-center px-4" aria-live="polite">
            {line && (
                <p className="line-clamp-2 max-w-3xl text-center text-base leading-snug text-white">
                    <span className="mr-2 text-sm font-semibold text-emerald-300">{name}</span>
                    {text}
                </p>
            )}
        </div>
    );
};