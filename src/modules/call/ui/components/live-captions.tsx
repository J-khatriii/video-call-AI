"use client";

import { useState } from "react";
import { useCall, useCallStateHooks } from "@stream-io/video-react-sdk";
import { CaptionsIcon, CaptionsOffIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

// Shows what is being said, using Stream's live transcription
export const LiveCaptions = () => {
    const call = useCall();
    const { useCallClosedCaptions, useIsCallCaptioningInProgress } = useCallStateHooks();
    const captions = useCallClosedCaptions();
    const running = useIsCallCaptioningInProgress();
    const [visible, setVisible] = useState(false);

    const toggle = async () => {
        setVisible(!visible);
        if (visible || running || !call) return;

        try {
            await call.startClosedCaptions();
        } catch (error) {
            console.warn("Could not start captions:", error);
        }
    };

    return (
        <>
            <Button variant="secondary" size="sm" onClick={toggle} className="absolute left-0 top-2 z-10">
                {visible ? <CaptionsOffIcon /> : <CaptionsIcon />}
                {visible ? "Hide captions" : "Captions"}
            </Button>

            {visible && (
                <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-4">
                    <div className="max-w-2xl rounded-lg bg-black/75 px-4 py-2 text-center text-sm text-white">
                        {captions.length === 0 ? (
                            <p className="text-white/60">Listening...</p>
                        ) : (
                            captions.slice(-2).map((caption) => (
                                <p key={`${caption.speaker_id}-${caption.start_time}`}>
                                    <span className="font-semibold text-emerald-300">{caption.user.name}: </span>
                                    {caption.text}
                                </p>
                            ))
                        )}
                    </div>
                </div>
            )}
        </>
    );
};