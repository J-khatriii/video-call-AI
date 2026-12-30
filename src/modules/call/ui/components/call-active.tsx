import { useState } from "react";
import Link from "next/link";
import Image from "next/image";

import { CallControls, SpeakerLayout } from "@stream-io/video-react-sdk";

import { AiPanel } from "./ai-panel";
import { AgentPlaceholder } from "./agent-face";
import { CaptionsBar, CaptionsButton } from "./live-captions";

interface Props {
    onLeave: () => void;
    meetingName: string;
}

export const CallActive = ({ onLeave, meetingName } : Props) => {
    const [captions, setCaptions] = useState(false);

    return (
        <div className="flex flex-col justify-between p-4 h-full text-white">
            <div className="bg-[#101213] rounded-full p-4 flex items-center gap-4">
                <Link href="/" className="flex items-center justify-center p-1 bg-white/10 rounded-full w-fit">
                    <Image src="/logo.svg" width={22} height={22} alt="Logo" />
                </Link>
                
                <h4 className="text-base">
                    {meetingName}
                </h4>
            </div>

            <div className="relative flex flex-1 min-h-0 gap-4 py-2">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
                    <div className="flex min-h-0 flex-1 flex-col justify-center overflow-hidden [&_.str-video\_\_participant-view]:max-h-[calc(100vh-280px)]">
                        <SpeakerLayout VideoPlaceholder={AgentPlaceholder} />
                    </div>
                    {captions && <CaptionsBar />}
                </div>
                <AiPanel />
            </div>
            <div className="bg-[#101213] rounded-full px-4 flex items-center justify-center gap-2">
                <CallControls onLeave={onLeave}/>
                <CaptionsButton visible={captions} onToggle={() => setCaptions((value) => !value)} />
            </div>
        </div>
    );
}