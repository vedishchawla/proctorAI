import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/mongodb";
import Exam from "@/models/Exam";

export const dynamic = "force-dynamic";

const CreateExamSchema = z.object({
    title: z.string().min(1, "title is required").max(200),
    description: z.string().max(1000).optional(),
    questions: z.array(z.unknown()).optional(),
    duration: z.coerce.number().min(1).max(480),
    settings: z.record(z.string(), z.unknown()).optional(),
    createdBy: z.string().min(1, "createdBy is required"),
});

// GET /api/exams — List all exams
export async function GET() {
    try {
        await connectDB();
        const exams = await Exam.find({ isActive: true })
            .sort({ createdAt: -1 })
            .lean();
        return NextResponse.json({ exams }, { status: 200 });
    } catch (error) {
        console.error("Get exams error:", error);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}

// POST /api/exams — Create new exam
export async function POST(request: Request) {
    try {
        await connectDB();
        const rawBody = await request.json().catch(() => null);
        const parsed = CreateExamSchema.safeParse(rawBody);

        if (!parsed.success) {
            return NextResponse.json(
                { error: "Invalid exam payload", details: parsed.error.flatten().fieldErrors },
                { status: 400 }
            );
        }

        const { title, description, questions, duration, settings, createdBy } = parsed.data;

        const exam = await Exam.create({
            title,
            description: description || "",
            questions: questions || [],
            duration,
            settings: settings || {},
            createdBy,
        });

        return NextResponse.json({ exam }, { status: 201 });
    } catch (error) {
        console.error("Create exam error:", error);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}
