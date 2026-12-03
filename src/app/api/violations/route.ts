import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { z } from "zod";
import connectDB from "@/lib/mongodb";
import Violation from "@/models/Violation";
import Session from "@/models/Session";

const CreateViolationSchema = z.object({
    sessionId: z.string().min(1, "sessionId is required"),
    type: z.enum([
        "no_face",
        "multiple_faces",
        "gaze_away",
        "head_turned",
        "audio_speech",
        "audio_noise",
        "tab_switch",
        "clipboard_use",
        "idle_timeout",
        "right_click",
        "window_resize",
        "external_device",
        "second_screen",
    ]),
    severity: z.enum(["info", "low", "medium", "high", "critical"]).optional(),
    channels: z.array(z.enum(["face", "gaze", "headPose", "audio", "interaction"])).optional(),
    scores: z.record(z.string(), z.number()).optional(),
    description: z.string().min(1).max(500),
    duration: z.number().nonnegative().optional(),
});

// GET /api/violations — List violations (by sessionId)
export async function GET(request: Request) {
    try {
        await connectDB();
        const { searchParams } = new URL(request.url);
        const sessionId = searchParams.get("sessionId");
        const severity = searchParams.get("severity");

        const filter: Record<string, unknown> = {};
        if (sessionId) filter.sessionId = sessionId;
        if (severity) filter.severity = severity;

        const violations = await Violation.find(filter)
            .sort({ timestamp: -1 })
            .lean();

        return NextResponse.json({ violations }, { status: 200 });
    } catch (error) {
        console.error("Get violations error:", error);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}

// POST /api/violations — Record new violation
export async function POST(request: Request) {
    try {
        await connectDB();
        const rawBody = await request.json().catch(() => null);
        const parsed = CreateViolationSchema.safeParse(rawBody);

        if (!parsed.success) {
            return NextResponse.json(
                { error: "Invalid violation payload", details: parsed.error.flatten().fieldErrors },
                { status: 400 }
            );
        }

        const { sessionId, type, severity, channels, scores, description, duration } = parsed.data;

        const violation = await Violation.create({
            sessionId,
            type,
            severity: severity || "low",
            channels: channels || [],
            scores: scores || {},
            description,
            duration,
            adminAction: "pending",
        });

        // Increment violation count on session if valid ObjectId
        if (mongoose.Types.ObjectId.isValid(sessionId)) {
            await Session.findByIdAndUpdate(sessionId, {
                $inc: { totalViolations: 1 },
            });
        }

        return NextResponse.json({ violation }, { status: 201 });
    } catch (error) {
        console.error("Create violation error:", error);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}
