import { headers } from "next/headers";
import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";

import { db } from "@/db";
import { meetings } from "@/db/schema";
import { auth } from "@/lib/auth";

// Lessons can take a while to prepare
export const maxDuration = 120;

// Passes a request typed in the call's side panel on to the agent service
export async function POST(req: NextRequest) {
    const session = await auth.api.getSession({ headers: await headers() });

    if (!session) {
        return NextResponse.json({ error: "Please sign in" }, { status: 401 });
    }

    const { meetingId, kind, text = "", speak = true, file } = await req.json();

    if (
        typeof meetingId !== "string" ||
        typeof text !== "string" ||
        text.length > 2000 ||
        !["ask", "stop", "attach", "detach", "continue", "replay"].includes(kind) ||
        (kind === "ask" && !text.trim()) ||
        // Vercel rejects requests over 4.5 MB, so about 3 MB of file
        (kind === "attach" && !(typeof file?.data === "string" && file.data.length <= 4_200_000))
    ) {
        return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }

    // Only the meeting owner may use this agent
    const [meeting] = await db
        .select()
        .from(meetings)
        .where(and(eq(meetings.id, meetingId), eq(meetings.userId, session.user.id)));

    if (!meeting) {
        return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
    }

    try {
        const res = await fetch(`${process.env.AGENT_URL ?? "http://127.0.0.1:8000"}/ask`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-agent-secret": process.env.AGENT_SECRET ?? "" },
            body: JSON.stringify({ call_id: meetingId, kind, text, speak: Boolean(speak), file }),
        });

        if (!res.ok) {
            const body = await res.json().catch(() => null);
            return NextResponse.json({ error: body?.detail ?? "Agent error" }, { status: res.status });
        }

        return NextResponse.json(await res.json());
    } catch {
        return NextResponse.json({ error: "Could not reach the agent service" }, { status: 502 });
    }
}
