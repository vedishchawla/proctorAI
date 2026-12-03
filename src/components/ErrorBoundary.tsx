"use client";

import React from "react";

interface ErrorBoundaryState {
    hasError: boolean;
    message: string;
}

export class ErrorBoundary extends React.Component<
    { children: React.ReactNode },
    ErrorBoundaryState
> {
    constructor(props: { children: React.ReactNode }) {
        super(props);
        this.state = { hasError: false, message: "" };
    }

    static getDerivedStateFromError(error: Error): ErrorBoundaryState {
        return {
            hasError: true,
            message: error?.message || "An unexpected client error occurred.",
        };
    }

    componentDidCatch(error: Error, info: React.ErrorInfo): void {
        console.error("[ProctorAI ErrorBoundary]", error, info.componentStack);
    }

    render() {
        if (this.state.hasError) {
            return (
                <div className="min-h-screen bg-surface-0 flex items-center justify-center p-6">
                    <div className="glass-card max-w-md w-full p-6 text-center space-y-4 border border-[#ff3366]/20">
                        <p className="font-mono text-xs uppercase tracking-wider text-[#ff3366]">
                            Runtime Recovery
                        </p>
                        <h2 className="text-lg font-display font-bold text-white">
                            Something went wrong
                        </h2>
                        <p className="text-xs font-mono text-gray-400 break-words">
                            {this.state.message}
                        </p>
                        <button
                            onClick={() => {
                                this.setState({ hasError: false, message: "" });
                                window.location.reload();
                            }}
                            className="px-5 py-2.5 rounded-lg text-xs font-mono font-bold text-black bg-hacker-green hover:shadow-glow-green transition-all"
                        >
                            Reload Application
                        </button>
                    </div>
                </div>
            );
        }

        return this.props.children;
    }
}
