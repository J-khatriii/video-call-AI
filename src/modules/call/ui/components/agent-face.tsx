"use client";

import { forwardRef, useEffect, useRef, useState } from "react";
import {
    DefaultVideoPlaceholder,
    StreamVideoParticipant,
    VideoPlaceholderProps,
    useCallStateHooks,
} from "@stream-io/video-react-sdk";

// Agents are given a generated "bottts" avatar when a meeting is created
export const isAgent = (participant: StreamVideoParticipant) =>
    !participant.isLocalParticipant && /bottts/i.test(participant.image ?? "");

// How loud a participant is right now, from 0 to 1, reported on every frame
const useVoiceLevel = (stream: MediaStream | undefined, onLevel: (level: number) => void) => {
    useEffect(() => {
        if (!stream || stream.getAudioTracks().length === 0) return;

        const context = new AudioContext();
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        context.createMediaStreamSource(stream).connect(analyser);
        context.resume().catch(() => {});

        const samples = new Uint8Array(analyser.fftSize);
        let frame = 0;
        const tick = () => {
            analyser.getByteTimeDomainData(samples);
            const power = samples.reduce((sum, value) => sum + (value - 128) ** 2, 0) / samples.length;
            onLevel(Math.min(1, Math.sqrt(power) / 30));
            frame = requestAnimationFrame(tick);
        };
        tick();

        return () => {
            cancelAnimationFrame(frame);
            context.close();
        };
    }, [stream, onLevel]);
};

const Face = ({ participant }: { participant: StreamVideoParticipant }) => {
    const { useLocalParticipant } = useCallStateHooks();
    const me = useLocalParticipant();
    const mouth = useRef<SVGRectElement>(null);
    const ring = useRef<HTMLDivElement>(null);
    const [speaking, setSpeaking] = useState(false);
    const lastSound = useRef(0);

    // Updates the drawing directly, so React doesn't re-render on every frame
    const [onLevel] = useState(() => (level: number) => {
        const height = 6 + level * 26;
        mouth.current?.setAttribute("height", String(height));
        mouth.current?.setAttribute("y", String(82 - height / 2));
        if (ring.current) ring.current.style.transform = `scale(${1 + level * 0.25})`;

        const now = performance.now();
        if (level > 0.05) lastSound.current = now;
        setSpeaking(now - lastSound.current < 600);
    });

    useVoiceLevel(participant.audioStream, onLevel);

    const state = speaking ? "Speaking" : me?.isSpeaking ? "Listening" : "Ready";

    return (
        <div className="flex flex-col items-center gap-3">
            <style>{`
                @keyframes agent-blink { 0%, 94%, 100% { transform: scaleY(1); } 97% { transform: scaleY(0.1); } }
                @keyframes agent-float { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-6px); } }
            `}</style>
            <div className="relative" style={{ animation: "agent-float 4s ease-in-out infinite" }}>
                <div
                    ref={ring}
                    className={`absolute inset-0 rounded-full blur-xl transition-colors ${speaking ? "bg-emerald-400/60" : me?.isSpeaking ? "bg-sky-400/40" : "bg-emerald-400/15"}`}
                />
                <svg viewBox="0 0 120 120" className="relative" style={{ width: "clamp(3.5rem, 45cqmin, 11rem)", height: "clamp(3.5rem, 45cqmin, 11rem)" }} role="img" aria-label={`${participant.name}: ${state}`}>
                    <circle cx="60" cy="60" r="56" className="fill-sidebar stroke-emerald-400" strokeWidth="3" />
                    {[40, 80].map((x) => (
                        <ellipse
                            key={x}
                            cx={x}
                            cy="48"
                            rx="8"
                            ry="10"
                            className="fill-emerald-300"
                            style={{ transformOrigin: `${x}px 48px`, animation: "agent-blink 5s infinite" }}
                        />
                    ))}
                    <rect ref={mouth} x="40" y="79" width="40" height="6" rx="6" className="fill-emerald-300" />
                </svg>
            </div>
            <span className="rounded-full bg-black/50 px-3 py-1 text-xs text-white [@container(max-height:11rem)]:hidden">{state}</span>
        </div>
    );
};

// Shown in place of video: an animated face for the agent, the usual avatar for people
export const AgentPlaceholder = forwardRef<HTMLDivElement, VideoPlaceholderProps>(function AgentPlaceholder(props, ref) {
    if (!isAgent(props.participant)) return <DefaultVideoPlaceholder {...props} ref={ref} />;

    return (
        <div ref={ref} style={props.style} className="str-video__video-placeholder">
            <Face participant={props.participant} />
        </div>
    );
});