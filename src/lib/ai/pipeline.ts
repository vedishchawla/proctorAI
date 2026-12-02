// ========================================
// ProctorAI — Pipeline Orchestrator
// Coordinates all 5 channels through the Kafka-style Runtime Pipeline
// ========================================

import type { CalibrationData, SignalSnapshot, SignalChannelName, SignalReading } from "@/types";
import { loadFaceModels, detectFace } from "./faceDetection";
import {
    loadObjectDetector,
    detectExternalDevices,
    getLatestObjectDetections,
    stopObjectDetector,
} from "./objectDetection";
import { estimateGaze } from "./gazeEstimation";
import { estimateHeadPose } from "./headPoseEstimation";
import { initAudioAnalysis, analyzeAudio, stopAudioAnalysis } from "./audioAnalysis";
import {
    initInteractionMonitor,
    pollInteraction,
    setInteractionViolationDetection,
    stopInteractionMonitor,
} from "./interactionMonitor";
import { fuseSignals, resetFusion } from "./signalFusion";
import { runCalibration } from "./calibration";
import { eventBus, EVENTS } from "./eventBus";
import { runtimePipeline, TOPICS } from "./runtimePipeline";

const ANALYSIS_INTERVAL = 500; // 2 fps — balance between accuracy and performance
const METRICS_INTERVAL = 5000; // emit pipeline metrics every 5s

export interface PipelineConfig {
    videoElement: HTMLVideoElement;
    mediaStream: MediaStream;
    onSnapshot?: (snapshot: SignalSnapshot) => void;
    onViolation?: (violation: unknown) => void;
    onTrustUpdate?: (data: { trustScore: number }) => void;
    onCalibrationProgress?: (data: { progress: number }) => void;
    onPipelineMetrics?: (metrics: unknown) => void;
}

let analysisInterval: ReturnType<typeof setInterval> | null = null;
let metricsInterval: ReturnType<typeof setInterval> | null = null;
let calibrationData: CalibrationData | null = null;
let isRunning = false;
let analysisTick = 0;
let unsubscribeFusion: (() => void) | null = null;

export async function initPipeline(config: PipelineConfig): Promise<boolean> {
    let componentsReady = 0;

    try {
        // 1. Load face-api.js models (most likely to fail on some devices)
        eventBus.emit(EVENTS.PIPELINE_START, { phase: "models" });
        await loadFaceModels();
        componentsReady++;
    } catch (error) {
        console.warn("⚠️ Face models failed to load - continuing without video AI:", error);
    }

    try {
        // 2. Init audio analysis
        const audioReady = initAudioAnalysis(config.mediaStream);
        if (audioReady) {
            componentsReady++;
        } else {
            console.warn("⚠️ Audio analysis unavailable - continuing without it");
        }
    } catch (error) {
        console.warn("⚠️ Audio analysis threw an error:", error);
    }

    try {
        // 3. Init interaction monitor
        initInteractionMonitor();
        componentsReady++;
    } catch (error) {
        console.warn("⚠️ Interaction monitor failed to init:", error);
    }

    try {
        // 4. Load MediaPipe external device / object detector
        await loadObjectDetector();
    } catch (error) {
        console.warn("⚠️ Object detector failed to load:", error);
    }

    // 4. Register fusion engine as a consumer on the runtime pipeline
    unsubscribeFusion = runtimePipeline.subscribe({
        groupId: "fusion-engine",
        topics: [
            TOPICS.SIGNAL_FACE,
            TOPICS.SIGNAL_GAZE,
            TOPICS.SIGNAL_HEAD_POSE,
            TOPICS.SIGNAL_AUDIO,
            TOPICS.SIGNAL_INTERACTION,
        ],
        onMessage: (record) => {
            // Signal records are consumed by fuseSignals in the analysis loop
            // This consumer is for pipeline tracking/metrics purposes
            void record;
        },
    });

    // 5. Set up event listeners
    if (config.onSnapshot) {
        eventBus.on(EVENTS.SIGNAL_SNAPSHOT, config.onSnapshot as (data: unknown) => void);
    }
    if (config.onViolation) {
        eventBus.on(EVENTS.VIOLATION_DETECTED, config.onViolation);
    }
    if (config.onTrustUpdate) {
        eventBus.on(EVENTS.TRUST_UPDATE, config.onTrustUpdate as (data: unknown) => void);
    }
    if (config.onCalibrationProgress) {
        eventBus.on(EVENTS.CALIBRATION_PROGRESS, config.onCalibrationProgress as (data: unknown) => void);
    }

    if (componentsReady > 0) {
        console.log(`✅ Pipeline initialized gracefully (${componentsReady}/3 channels active)`);
        console.log(`📊 Runtime Pipeline: ${Object.keys(TOPICS).length} topics registered`);
        return true;
    } else {
        console.error("❌ All AI pipeline components failed to initialize. Falling back.");
        return false;
    }
}

export async function startCalibration(videoElement: HTMLVideoElement): Promise<CalibrationData | null> {
    setInteractionViolationDetection(true);
    eventBus.emit(EVENTS.CALIBRATION_START, {});
    calibrationData = await runCalibration(videoElement);
    return calibrationData;
}

export function startAnalysis(videoElement: HTMLVideoElement): void {
    if (isRunning) return;
    isRunning = true;
    setInteractionViolationDetection(true);

    analysisInterval = setInterval(async () => {
        if (!isRunning) return;

        try {
            // Run all channels in parallel
            const [faceReading] = await Promise.all([
                detectFace(videoElement),
            ]);

            // Run external device object detection every 3rd tick (~1.5s)
            analysisTick++;
            if (analysisTick % 3 === 0) {
                detectExternalDevices(videoElement);
            }
            const detectedObjects = getLatestObjectDetections();
            if (faceReading.rawData && detectedObjects.length > 0) {
                faceReading.rawData.detectedObjects = detectedObjects;
            }

            // Gaze and head pose depend on face landmarks
            const landmarks = faceReading.rawData?.landmarks as Array<{ x: number; y: number }> | undefined;
            const gazeReading = estimateGaze(landmarks, calibrationData || undefined);
            const headReading = estimateHeadPose(landmarks, calibrationData || undefined);
            const audioReading = analyzeAudio(calibrationData || undefined);
            const interactionReading = pollInteraction();

            // ── Produce each reading to its topic on the runtime pipeline ──
            runtimePipeline.produce(TOPICS.SIGNAL_FACE, "face", faceReading, { channel: "face" });
            runtimePipeline.produce(TOPICS.SIGNAL_GAZE, "gaze", gazeReading, { channel: "gaze" });
            runtimePipeline.produce(TOPICS.SIGNAL_HEAD_POSE, "headPose", headReading, { channel: "headPose" });
            runtimePipeline.produce(TOPICS.SIGNAL_AUDIO, "audio", audioReading, { channel: "audio" });
            runtimePipeline.produce(TOPICS.SIGNAL_INTERACTION, "interaction", interactionReading, { channel: "interaction" });

            // ── Fuse all signals ──
            const signals: Partial<Record<SignalChannelName, SignalReading>> = {
                face: faceReading,
                gaze: gazeReading,
                headPose: headReading,
                audio: audioReading,
                interaction: interactionReading,
            };

            const snapshot = fuseSignals(signals);

            // ── Produce fused output and trust score to pipeline ──
            runtimePipeline.produce(TOPICS.SIGNAL_FUSED, "fused", snapshot, { type: "snapshot" });
            runtimePipeline.produce(TOPICS.TRUST_SCORES, "trust", {
                trustScore: snapshot.trustScore,
                fusedScore: snapshot.fusedScore,
                timestamp: snapshot.timestamp,
                channels: {
                    face: faceReading.score,
                    gaze: gazeReading.score,
                    headPose: headReading.score,
                    audio: audioReading.score,
                    interaction: interactionReading.score,
                },
            });

        } catch (error) {
            console.error("[Pipeline] Analysis error:", error);
        }
    }, ANALYSIS_INTERVAL);

    // ── Periodic pipeline metrics emission ──
    metricsInterval = setInterval(() => {
        const metrics = runtimePipeline.getMetrics();
        runtimePipeline.produce(TOPICS.PIPELINE_METRICS, "metrics", metrics);
        eventBus.emit("pipeline:metrics", metrics);
    }, METRICS_INTERVAL);

    console.log("🔴 Analysis loop started (2 fps) — streaming through Runtime Pipeline");
}

export function stopPipeline(): void {
    isRunning = false;

    if (analysisInterval) {
        clearInterval(analysisInterval);
        analysisInterval = null;
    }

    if (metricsInterval) {
        clearInterval(metricsInterval);
        metricsInterval = null;
    }

    if (unsubscribeFusion) {
        unsubscribeFusion();
        unsubscribeFusion = null;
    }

    stopAudioAnalysis();
    stopInteractionMonitor();
    stopObjectDetector();
    analysisTick = 0;
    resetFusion();
    runtimePipeline.reset();
    eventBus.clear();
    calibrationData = null;

    console.log("⏹ Pipeline stopped");
}

export function getCalibrationData(): CalibrationData | null {
    return calibrationData;
}

export function isPipelineRunning(): boolean {
    return isRunning;
}

export function getPipelineMetrics() {
    return runtimePipeline.getMetrics();
}

export function getTrustScoreHistory(count: number = 120) {
    return runtimePipeline.getHistory(TOPICS.TRUST_SCORES, count);
}
