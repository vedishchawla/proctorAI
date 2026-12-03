import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/mongodb";
import User from "@/models/User";

const AuthSetupSchema = z.object({
    firebaseUID: z.string().min(1, "firebaseUID is required"),
    email: z.string().email("Valid email is required"),
    name: z.string().max(120).optional(),
    avatar: z.string().max(500).optional(),
    role: z.enum(["admin", "student"]).optional(),
});

export async function POST(request: Request) {
    try {
        await connectDB();

        const rawBody = await request.json().catch(() => null);
        const parsed = AuthSetupSchema.safeParse(rawBody);
        if (!parsed.success) {
            return NextResponse.json(
                { error: "Invalid request payload", details: parsed.error.flatten().fieldErrors },
                { status: 400 }
            );
        }

        const { firebaseUID, name, email, avatar, role } = parsed.data;

        // Find existing user by firebaseUID or email (prevents E11000 duplicate email crash)
        let user = await User.findOne({ $or: [{ firebaseUID }, { email }] });

        if (user) {
            user.firebaseUID = firebaseUID;
            if (role) user.role = role;
            if (name) user.name = name;
            if (avatar) user.avatar = avatar;
            await user.save();
        } else {
            // Create new user
            user = await User.create({
                firebaseUID,
                name: name || "User",
                email,
                avatar: avatar || "",
                role: role || "student",
            });
        }

        return NextResponse.json({ user }, { status: 200 });
    } catch (error) {
        console.error("Auth setup error:", error);
        return NextResponse.json(
            { error: "Internal server error" },
            { status: 500 }
        );
    }
}
