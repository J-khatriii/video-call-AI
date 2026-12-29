"use client";

import { useEffect, useState } from "react";
import { useCall } from "@stream-io/video-react-sdk";

interface Visual {
    id: number;
    title: string;
    steps: string[];
}

// Draws the animated explainer that the voice agent sends to the call
export const VisualBoard = () => {
    const call = useCall();
    const [visual, setVisual] = useState<Visual | null>(null);

    useEffect(() => {
        if (!call) return;

        return call.on("custom", (event) => {
            const data = event.custom;

            if (data?.type !== "visual" || !Array.isArray(data.steps)) return;

            setVisual({
                id: Date.now(),
                title: String(data.title ?? ""),
                steps: data.steps.map(String),
            });
        });
    }, [call]);

    if (!visual) return null;

    return (
        // The key restarts the animation for every new visual
        <div
            key={visual.id}
            className="absolute inset-y-0 right-0 z-10 w-full max-w-md overflow-y-auto rounded-2xl border border-white/10 bg-[#101213]/95 p-5"
        >
            <style>{`
                @keyframes visual-in { from { opacity: 0; transform: translateY(16px) scale(0.96); } to { opacity: 1; transform: none; } }
                @keyframes visual-line { from { height: 0; } to { height: 20px; } }
            `}</style>

            <div className="flex items-start justify-between gap-4 mb-4">
                <h3 className="text-lg font-semibold">{visual.title}</h3>
                <button
                    type="button"
                    onClick={() => setVisual(null)}
                    aria-label="Close visual"
                    className="rounded-full bg-white/10 px-3 py-1 text-sm hover:bg-white/20"
                >
                    Close
                </button>
            </div>

            {visual.steps.map((step, index) => (
                <div key={index}>
                    {index > 0 && (
                        <div
                            className="ml-7 w-0.5 bg-emerald-400"
                            style={{ animation: `visual-line 0.4s ease-out ${index * 1.2 - 0.4}s both` }}
                        />
                    )}
                    <div
                        className="flex items-center gap-3 rounded-xl bg-white/10 p-3"
                        style={{ animation: `visual-in 0.6s ease-out ${index * 1.2}s both` }}
                    >
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-sm font-bold text-black">
                            {index + 1}
                        </span>
                        <p className="text-sm">{step}</p>
                    </div>
                </div>
            ))}
        </div>
    );
};