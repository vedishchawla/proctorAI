// ========================================
// ProctorAI — Socket.IO Real-Time Server
// Handles student→admin streaming: trust scores, violations, admin actions
// ========================================

const http = require("http");
const { Server } = require("socket.io");

const nextPort = 3000;
const socketPort = Number(process.env.PORT) || 3002;
const extraOrigins = (process.env.CORS_ORIGIN || "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean);
const allowedOrigins = [
    `http://localhost:${nextPort}`,
    "http://localhost:3001",
    "http://localhost:3002",
    "https://proctor-ai-iexx.vercel.app",
    ...extraOrigins,
];

function isOriginAllowed(origin) {
    if (!origin) return true;
    if (extraOrigins.includes("*")) return true;
    if (allowedOrigins.includes(origin)) return true;
    if (/^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin)) return true;
    return false;
}

// ── Active sessions in memory ────────────────────────
const liveStudents = new Map();

// ── Socket.IO Server ─────────────────────────────────
const httpServer = http.createServer((req, res) => {
    if (req.url === "/" || req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
            JSON.stringify({
                status: "ok",
                service: "proctorai-socket",
                liveStudents: liveStudents.size,
                uptimeSeconds: Math.floor(process.uptime()),
            })
        );
        return;
    }
});
const io = new Server(httpServer, {
    cors: {
        origin: (origin, callback) => {
            if (isOriginAllowed(origin)) {
                callback(null, true);
            } else {
                callback(new Error(`Origin not allowed by CORS: ${origin}`));
            }
        },
        methods: ["GET", "POST"],
    },
    transports: ["websocket", "polling"],
});

io.on("connection", (socket) => {
    console.log(`🔌 Client connected: ${socket.id}`);

    // ── Student joins exam ──
    socket.on("student:join", (data) => {
        if (!data || !data.sessionId) return;
        console.log(`📥 Student joined: ${data.userName} (session: ${data.sessionId})`);

        liveStudents.set(data.sessionId, {
            ...data,
            socketId: socket.id,
            trustScore: 100,
            lastUpdate: Date.now(),
        });

        socket.join(`exam:${data.examId}`);
        socket.join(`session:${data.sessionId}`);

        io.to("admin").emit("student:join", {
            ...data,
            trustScore: 100,
            timestamp: Date.now(),
        });

        io.to("admin").emit("live:count", { count: liveStudents.size });
    });

    // ── Student sends signal update ──
    socket.on("signal:update", (data) => {
        if (!data || !data.sessionId) return;
        const student = liveStudents.get(data.sessionId);
        if (student) {
            const snap = data.snapshot || {};
            student.trustScore = snap.trustScore ?? student.trustScore;
            student.lastUpdate = Date.now();
        }

        io.to("admin").emit("signal:update", {
            sessionId: data.sessionId,
            snapshot: data.snapshot,
            timestamp: Date.now(),
        });
    });

    // ── Student reports violation ──
    socket.on("violation:create", (data) => {
        if (!data || !data.sessionId) return;
        console.log(`⚠️  Violation: ${data.type} (${data.severity}) — session: ${data.sessionId}`);

        io.to("admin").emit("violation:create", {
            ...data,
            timestamp: Date.now(),
        });
    });

    // ── Student leaves ──
    socket.on("student:leave", (data) => {
        if (!data || !data.sessionId) return;
        const student = liveStudents.get(data.sessionId);
        if (student) {
            console.log(`📤 Student left: ${student.userName}`);
            liveStudents.delete(data.sessionId);

            io.to("admin").emit("student:leave", {
                sessionId: data.sessionId,
                userName: student.userName,
                timestamp: Date.now(),
            });
            io.to("admin").emit("live:count", { count: liveStudents.size });
        }
    });

    // ── Admin joins admin room ──
    socket.on("admin:join", () => {
        console.log(`👑 Admin connected: ${socket.id}`);
        socket.join("admin");

        const students = Array.from(liveStudents.values()).map((s) => ({
            sessionId: s.sessionId,
            examId: s.examId,
            userId: s.userId,
            userName: s.userName,
            trustScore: s.trustScore,
            lastUpdate: s.lastUpdate,
        }));
        socket.emit("live:students", { students, count: students.length });
    });

    // ── Admin sends action to student ──
    socket.on("admin:action", (data) => {
        console.log(`👑 Admin action: ${data.action} → session: ${data.sessionId}`);

        io.to(`session:${data.sessionId}`).emit("admin:action", {
            violationId: data.violationId,
            action: data.action,
            note: data.note,
        });
    });

    // ── Disconnect cleanup ──
    socket.on("disconnect", () => {
        console.log(`🔌 Client disconnected: ${socket.id}`);

        for (const [sessionId, student] of liveStudents.entries()) {
            if (student.socketId === socket.id) {
                liveStudents.delete(sessionId);
                io.to("admin").emit("student:leave", {
                    sessionId,
                    userName: student.userName,
                    timestamp: Date.now(),
                });
                io.to("admin").emit("live:count", { count: liveStudents.size });
                break;
            }
        }
    });
});

// ── Periodic heartbeat + stale session sweep (every 5s) ─
const STALE_SESSION_MS = 180_000;
setInterval(() => {
    const now = Date.now();
    for (const [sessionId, student] of liveStudents.entries()) {
        if (now - student.lastUpdate > STALE_SESSION_MS) {
            liveStudents.delete(sessionId);
            io.to("admin").emit("student:leave", {
                sessionId,
                userName: student.userName,
                timestamp: now,
            });
        }
    }

    const students = Array.from(liveStudents.values()).map((s) => ({
        sessionId: s.sessionId,
        examId: s.examId,
        userId: s.userId,
        userName: s.userName,
        trustScore: s.trustScore,
        lastUpdate: s.lastUpdate,
    }));
    io.to("admin").emit("live:heartbeat", {
        students,
        count: students.length,
        timestamp: now,
    });
}, 5000);

// ── Start ────────────────────────────────────────────
httpServer.listen(socketPort, "0.0.0.0", () => {
    console.log(`\n🚀 Socket.IO server running on port ${socketPort}`);
    console.log(`   Allowed origins: ${extraOrigins.includes("*") ? "*" : allowedOrigins.join(", ")}\n`);
});
