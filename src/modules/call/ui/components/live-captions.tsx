"use client";

import { useCall, useCallStateHooks } from "@stream-io/video-react-sdk";
import { CaptionsIcon, CaptionsOffIcon } from "lucide-react";

interface ButtonProps {
    visible: boolean;
    onToggle: () => void;
}

export const CaptionsButton = ({ visible, onToggle }: ButtonProps) => {
    const call = useCall();
    const { useIsCallCaptioningInProgress } = useCallStateHooks();
    const running = useIsCallCaptioningInProgress();

    const toggle = async () => {
        onToggle();
        if (visible || running || !call) return;

        try {
            await call.startClosedCaptions();
        } catch (error) {
            console.warn("Could not start captions:", error);
        }
    };

    return (
        <button
            type="button"
            onClick={toggle}
            aria-label={visible ? "Hide captions" : "Show captions"}
            title={visible ? "Hide captions" : "Show captions"}
            className={`flex size-9 items-center justify-center rounded-full ${visible ? "bg-primary text-primary-foreground" : "bg-white/10 text-white hover:bg-white/20"}`}
        >
            {visible ? <CaptionsOffIcon className="size-4" /> : <CaptionsIcon className="size-4" />}
        </button>
    );
};

// A strip of its own under the video, so it never covers anyone
export const CaptionsBar = () => {
    const { useCallClosedCaptions } = useCallStateHooks();
    const captions = useCallClosedCaptions();

    return (
        <div className="flex h-16 shrink-0 flex-col items-center justify-end overflow-hidden rounded-lg bg-[#101213] px-4 py-2 text-center text-sm text-white">
            {captions.length === 0 ? (
                <p className="text-white/60">Listening...</p>
            ) : (
                captions.slice(-2).map((caption) => (
                    <p key={`${caption.speaker_id}-${caption.start_time}`} className="max-w-full shrink-0 truncate">
                        <span className="font-semibold text-emerald-300">{caption.user.name}: </span>
                        {caption.text}
                    </p>
                ))
            )}
        </div>
    );
};