import { headers } from "next/headers";
import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";

import { db } from "@/db";
import { meetings } from "@/db/schema";
import { auth } from "@/lib/auth";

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
        // about 4 MB of file once base64 encoded
        (kind === "attach" && !(typeof file?.data === "string" && file.data.length <= 5_600_000))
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
        const res = await fetch("http://127.0.0.1:8000/ask", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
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