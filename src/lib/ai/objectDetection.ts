// ========================================
// ProctorAI — External Device & Object Detection
// Uses MediaPipe ObjectDetector (EfficientDet-Lite2) client-side
// ========================================

import { FilesetResolver, ObjectDetector } from "@mediapipe/tasks-vision";
import { eventBus, EVENTS } from "./eventBus";

export interface DetectedObject {
    label: string;
    score: number;
    box: {
        x: number;
        y: number;
        width: number;
        height: number;
    };
}

const PROHIBITED_CATEGORIES = ["cell phone", "laptop", "tv", "book", "remote"];
const MIN_CONFIDENCE = 0.5;
const REQUIRED_CONSECUTIVE_HITS = 2;
const VIOLATION_COOLDOWN_MS = 8000;

const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm";
const MODEL_URL =
    "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float32/1/efficientdet_lite2.tflite";

let detector: ObjectDetector | null = null;
let loadPromise: Promise<boolean> | null = null;
let consecutiveHits = 0;
let lastViolationAt = 0;
let lastFrameTimestamp = 0;
let latestDetections: DetectedObject[] = [];

export async function loadObjectDetector(): Promise<boolean> {
    if (detector) return true;
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
        try {
            const vision = await FilesetResolver.forVisionTasks(WASM_URL);
            try {
                detector = await ObjectDetector.createFromOptions(vision, {
                    baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
                    runningMode: "VIDEO",
                    scoreThreshold: MIN_CONFIDENCE,
                    maxResults: 5,
                    categoryAllowlist: PROHIBITED_CATEGORIES,
                });
            } catch {
                // Fallback to CPU delegate if WebGL delegate fails
                detector = await ObjectDetector.createFromOptions(vision, {
                    baseOptions: { modelAssetPath: MODEL_URL, delegate: "CPU" },
                    runningMode: "VIDEO",
                    scoreThreshold: MIN_CONFIDENCE,
                    maxResults: 5,
                    categoryAllowlist: PROHIBITED_CATEGORIES,
                });
            }
            console.log("✅ MediaPipe object detector loaded");
            return true;
        } catch (error) {
            console.warn("⚠️ Object detector failed to load - continuing without object detection:", error);
            detector = null;
            return false;
        } finally {
            loadPromise = null;
        }
    })();

    return loadPromise;
}

export function isObjectDetectorLoaded(): boolean {
    return detector !== null;
}

export function detectExternalDevices(video: HTMLVideoElement): DetectedObject[] {
    if (!detector || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
        return latestDetections;
    }

    try {
        // MediaPipe requires strictly increasing timestamps in VIDEO mode
        const nowPerf = Math.floor(performance.now());
        const timestampMs = nowPerf > lastFrameTimestamp ? nowPerf : lastFrameTimestamp + 1;
        lastFrameTimestamp = timestampMs;

        const result = detector.detectForVideo(video, timestampMs);
        const objects: DetectedObject[] = result.detections
            .map((det) => {
                const topCategory = det.categories[0];
                const box = det.boundingBox;
                return {
                    label: topCategory?.categoryName ?? "unknown",
                    score: topCategory?.score ?? 0,
                    box: {
                        x: box?.originX ?? 0,
                        y: box?.originY ?? 0,
                        width: box?.width ?? 0,
                        height: box?.height ?? 0,
                    },
                };
            })
            .filter((obj) => PROHIBITED_CATEGORIES.includes(obj.label) && obj.score >= MIN_CONFIDENCE);

        latestDetections = objects;

        if (objects.length === 0) {
            consecutiveHits = 0;
            return objects;
        }

        consecutiveHits++;
        const now = Date.now();
        if (consecutiveHits >= REQUIRED_CONSECUTIVE_HITS && now - lastViolationAt > VIOLATION_COOLDOWN_MS) {
            lastViolationAt = now;
            consecutiveHits = 0;

            const top = objects.reduce((best, curr) => (curr.score > best.score ? curr : best), objects[0]);
            const severity = top.label === "cell phone" ? "critical" : "high";

            eventBus.emit(EVENTS.VIOLATION_DETECTED, {
                type: "external_device",
                severity,
                channels: ["face"],
                scores: { object: top.score },
                timestamp: now,
                duration: 0,
                description: `External device detected in frame: ${top.label} (${Math.round(top.score * 100)}% confidence).`,
            });
        }

        return objects;
    } catch (error) {
        console.error("[ObjectDetection] Error:", error);
        return latestDetections;
    }
}

export function getLatestObjectDetections(): DetectedObject[] {
    return latestDetections;
}

export function stopObjectDetector(): void {
    if (detector) {
        try {
            detector.close();
        } catch {
            // ignore close errors
        }
        detector = null;
    }
    consecutiveHits = 0;
    lastViolationAt = 0;
    lastFrameTimestamp = 0;
    latestDetections = [];
}

