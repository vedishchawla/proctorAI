// ========================================
// ProctorAI — Interaction Monitor Channel
// Tracks browser-level behaviors: tab switches, clipboard, idle, etc.
// ========================================

import type { SignalReading, ViolationType } from "@/types";
import { eventBus, EVENTS } from "./eventBus";

interface InteractionState {
    tabSwitchCount: number;
    lastActiveTime: number;
    clipboardUseCount: number;
    rightClickCount: number;
    windowResizeCount: number;
    isDocumentHidden: boolean;
    idleThresholdMs: number;
}

let state: InteractionState = {
    tabSwitchCount: 0,
    lastActiveTime: Date.now(),
    clipboardUseCount: 0,
    rightClickCount: 0,
    windowResizeCount: 0,
    isDocumentHidden: false,
    idleThresholdMs: 30000, // 30s idle = suspicious
};

let listeners: Array<() => void> = [];
let violationsEnabled = false;
let lastSwitchTime = 0;
let lastScreenAlertTime = 0;
let blurTimeout: ReturnType<typeof setTimeout> | null = null;
const SWITCH_DEBOUNCE_MS = 800;
const SCREEN_ALERT_COOLDOWN_MS = 15000;

function checkExtendedScreen(): void {
    if (!violationsEnabled || typeof window === "undefined") return;
    const ext = (window.screen as Screen & { isExtended?: boolean }).isExtended;
    const now = Date.now();
    if (ext && now - lastScreenAlertTime > SCREEN_ALERT_COOLDOWN_MS) {
        lastScreenAlertTime = now;
        eventBus.emit(EVENTS.VIOLATION_DETECTED, {
            type: "second_screen",
            severity: "high",
            channels: ["interaction"],
            scores: { interaction: 0.9 },
            timestamp: now,
            duration: 0,
            description: "External monitor or extended display detected.",
        });
    }
}

export function setInteractionViolationDetection(enabled: boolean): void {
    violationsEnabled = enabled;
    if (enabled) {
        checkExtendedScreen();
    }
}

export function initInteractionMonitor(): void {
    if (listeners.length > 0) {
        listeners.forEach((remove) => remove());
        listeners = [];
    }

    const recordTabSwitch = (source: "visibility" | "blur") => {
        const now = Date.now();
        if (now - lastSwitchTime < SWITCH_DEBOUNCE_MS) return;
        lastSwitchTime = now;

        state.tabSwitchCount++;
        state.isDocumentHidden = true;

        const reading = getInteractionReading("tab_switch");
        eventBus.emit(EVENTS.INTERACTION_SIGNAL, reading);

        if (violationsEnabled) {
            eventBus.emit(EVENTS.VIOLATION_DETECTED, {
                type: "tab_switch",
                severity: state.tabSwitchCount >= 3 ? "critical" : "high",
                channels: ["interaction"],
                scores: { interaction: reading.score },
                timestamp: now,
                duration: 0,
                description: `Student switched away from the exam tab/window (switch #${state.tabSwitchCount}, via ${source}).`,
            });
        }
    };

    // Tab visibility
    const onVisibility = () => {
        if (document.hidden) {
            if (blurTimeout) {
                clearTimeout(blurTimeout);
                blurTimeout = null;
            }
            recordTabSwitch("visibility");
        } else {
            state.isDocumentHidden = false;
        }
    };

    // Window blur / focus (catches Alt+Tab, other apps, dual monitors)
    const onBlur = () => {
        if (blurTimeout) clearTimeout(blurTimeout);
        blurTimeout = setTimeout(() => {
            blurTimeout = null;
            if (!document.hasFocus()) {
                recordTabSwitch("blur");
            }
        }, 50);
    };

    const onFocus = () => {
        if (blurTimeout) {
            clearTimeout(blurTimeout);
            blurTimeout = null;
        }
        if (!document.hidden) {
            state.isDocumentHidden = false;
        }
    };

    // Clipboard (copy/paste)
    const onCopy = () => {
        state.clipboardUseCount++;
        state.lastActiveTime = Date.now();
        eventBus.emit(EVENTS.INTERACTION_SIGNAL, getInteractionReading("clipboard_use"));
    };

    const onPaste = () => {
        state.clipboardUseCount++;
        state.lastActiveTime = Date.now();
        eventBus.emit(EVENTS.INTERACTION_SIGNAL, getInteractionReading("clipboard_use"));
    };

    // Right click
    const onContextMenu = (e: MouseEvent) => {
        e.preventDefault();
        state.rightClickCount++;
        state.lastActiveTime = Date.now();
        eventBus.emit(EVENTS.INTERACTION_SIGNAL, getInteractionReading("right_click"));
    };

    // Window resize (potential screen sharing manipulation)
    const onResize = () => {
        state.windowResizeCount++;
        state.lastActiveTime = Date.now();
    };

    // Mouse/keyboard activity — reset idle timer
    const onActivity = () => {
        state.lastActiveTime = Date.now();
    };

    // External hardware change (USB camera/mic/capture card plugged or removed)
    const onDeviceChange = async () => {
        if (!violationsEnabled || !navigator.mediaDevices?.enumerateDevices) return;
        try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            eventBus.emit(EVENTS.VIOLATION_DETECTED, {
                type: "external_device",
                severity: "high",
                channels: ["interaction"],
                scores: { interaction: 0.8 },
                timestamp: Date.now(),
                duration: 0,
                description: `External media device change detected (${devices.length} connected devices).`,
            });
        } catch {
            // ignore enumerateDevices errors
        }
    };

    const screenTarget = window.screen as Screen & EventTarget;

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("copy", onCopy);
    document.addEventListener("paste", onPaste);
    document.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("resize", onResize);
    document.addEventListener("mousemove", onActivity);
    document.addEventListener("keydown", onActivity);
    screenTarget.addEventListener?.("change", checkExtendedScreen);
    navigator.mediaDevices?.addEventListener?.("devicechange", onDeviceChange);

    listeners = [
        () => document.removeEventListener("visibilitychange", onVisibility),
        () => window.removeEventListener("blur", onBlur),
        () => window.removeEventListener("focus", onFocus),
        () => document.removeEventListener("copy", onCopy),
        () => document.removeEventListener("paste", onPaste),
        () => document.removeEventListener("contextmenu", onContextMenu),
        () => window.removeEventListener("resize", onResize),
        () => document.removeEventListener("mousemove", onActivity),
        () => document.removeEventListener("keydown", onActivity),
        () => screenTarget.removeEventListener?.("change", checkExtendedScreen),
        () => navigator.mediaDevices?.removeEventListener?.("devicechange", onDeviceChange),
    ];

    console.log("✅ Interaction monitor initialized");
}

function getInteractionReading(triggerType?: ViolationType): SignalReading {
    const now = Date.now();
    const idleTime = now - state.lastActiveTime;
    const isIdle = idleTime > state.idleThresholdMs;

    // Score calculation
    let score = 0;

    // Tab switches are the strongest signal
    if (state.isDocumentHidden) {
        score = Math.min(1, 0.5 + state.tabSwitchCount * 0.1);
    }

    // Clipboard use
    if (state.clipboardUseCount > 0) {
        score = Math.max(score, Math.min(0.7, state.clipboardUseCount * 0.2));
    }

    // Idle timeout
    if (isIdle) {
        score = Math.max(score, Math.min(0.6, idleTime / 60000));
    }

    // Right click (minor)
    if (state.rightClickCount > 2) {
        score = Math.max(score, 0.3);
    }

    return {
        channel: "interaction",
        score,
        confidence: 0.95, // Browser events are deterministic
        timestamp: now,
        rawData: {
            tabSwitchCount: state.tabSwitchCount,
            clipboardUseCount: state.clipboardUseCount,
            rightClickCount: state.rightClickCount,
            windowResizeCount: state.windowResizeCount,
            idleTime,
            isHidden: state.isDocumentHidden,
            triggerType,
        },
    };
}

export function pollInteraction(): SignalReading {
    const reading = getInteractionReading();
    return reading;
}

export function getInteractionState(): InteractionState {
    return { ...state };
}

export function stopInteractionMonitor(): void {
    listeners.forEach((remove) => remove());
    listeners = [];
    if (blurTimeout) {
        clearTimeout(blurTimeout);
        blurTimeout = null;
    }
    violationsEnabled = false;
    lastSwitchTime = 0;
    lastScreenAlertTime = 0;
    state = {
        tabSwitchCount: 0,
        lastActiveTime: Date.now(),
        clipboardUseCount: 0,
        rightClickCount: 0,
        windowResizeCount: 0,
        isDocumentHidden: false,
        idleThresholdMs: 30000,
    };
}
