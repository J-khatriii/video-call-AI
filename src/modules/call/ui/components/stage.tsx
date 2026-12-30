"use client";

import {
    ParticipantView,
    ParticipantsAudio,
    StreamVideoParticipant,
    hasScreenShare,
    useCallStateHooks,
} from "@stream-io/video-react-sdk";

import { AgentPlaceholder } from "./agent-face";
import { LessonPlayer, useLesson } from "./lesson-player";

// Makes a video tile fill whatever space the layout gives it
const TILE = "min-h-0 min-w-0 overflow-hidden rounded-lg bg-[#101213] [&>div]:!h-full [&>div]:!w-full [&>div]:!max-w-none [&>div]:!aspect-auto";

const Tile = ({ participant }: { participant: StreamVideoParticipant }) => (
    <div className={TILE} style={{ containerType: "size" }}>
        <ParticipantView participant={participant} VideoPlaceholder={AgentPlaceholder} />
    </div>
);

// The main area of the call: people side by side, or a lesson with them beside it
export const Stage = () => {
    const { useParticipants, useRemoteParticipants } = useCallStateHooks();
    const participants = useParticipants();
    const remote = useRemoteParticipants();
    const { lesson, close } = useLesson();

    const presenter = participants.find(hasScreenShare);
    // The agent comes first
    const people = [...participants].sort((a, b) => Number(a.isLocalParticipant) - Number(b.isLocalParticipant));

    return (
        <>
            <ParticipantsAudio participants={remote} />

            {lesson || presenter ? (
                <div className="flex h-full min-h-0 flex-col gap-2 lg:flex-row">
                    <div className="min-h-0 min-w-0 flex-1">
                        {lesson ? (
                            <LessonPlayer lesson={lesson} onClose={close} />
                        ) : (
                            <div className={`h-full ${TILE}`}>
                                <ParticipantView participant={presenter!} trackType="screenShareTrack" />
                            </div>
                        )}
                    </div>
                    <div className="grid h-32 shrink-0 auto-cols-fr grid-flow-col gap-2 lg:h-auto lg:w-52 lg:grid-flow-row lg:auto-rows-fr">
                        {people.map((participant) => (
                            <Tile key={participant.sessionId} participant={participant} />
                        ))}
                    </div>
                </div>
            ) : (
                <div className={`grid h-full min-h-0 auto-rows-fr gap-2 ${people.length > 1 ? "md:grid-cols-2" : ""}`}>
                    {people.map((participant) => (
                        <Tile key={participant.sessionId} participant={participant} />
                    ))}
                </div>
            )}
        </>
    );
};