import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import {
    CancelCallButton,
    OwnCapability,
    ReactionsButton,
    RecordCallButton,
    Restricted,
    ScreenShareButton,
    ToggleAudioPublishingButton,
    ToggleVideoPublishingButton,
} from "@stream-io/video-react-sdk";

import { AiPanel } from "./ai-panel";
import { CaptionsButton, Captions } from "./live-captions";
import { Stage } from "./stage";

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
                <h4 className="text-base">{meetingName}</h4>
            </div>
            <div className="relative flex flex-1 min-h-0 gap-4 py-2">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <div className="min-h-0 flex-1">
                        <Stage />
                    </div>
                    <Captions visible={captions} />
                </div>
                <AiPanel />
            </div>
            <div className="bg-[#101213] rounded-full px-4">
                {/* Stream's own buttons, without the "you are muted" pop-up that CallControls adds */}
                <div className="str-video__call-controls">
                    <Restricted requiredGrants={[OwnCapability.SEND_AUDIO]}>
                        <ToggleAudioPublishingButton />
                    </Restricted>
                    <Restricted requiredGrants={[OwnCapability.SEND_VIDEO]}>
                        <ToggleVideoPublishingButton />
                    </Restricted>
                    <Restricted requiredGrants={[OwnCapability.CREATE_REACTION]}>
                        <ReactionsButton />
                    </Restricted>
                    <Restricted requiredGrants={[OwnCapability.SCREENSHARE]}>
                        <ScreenShareButton />
                    </Restricted>
                    <Restricted requiredGrants={[OwnCapability.START_RECORD_CALL, OwnCapability.STOP_RECORD_CALL]}>
                        <RecordCallButton />
                    </Restricted>
                    <CaptionsButton visible={captions} onToggle={() => setCaptions((value) => !value)} />
                    <CancelCallButton onLeave={onLeave} />
                </div>
            </div>
        </div>
    );
}