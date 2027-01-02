import Foundation

/// Coarse telemetry buckets shared across Apple clients, matching the server `DurationBucket` and `LatencyBucket` schemas.
public enum TelemetryBuckets {
    public static func durationBucket(seconds: TimeInterval) -> String {
        guard seconds.isFinite, seconds >= 2 else { return "<2s" }
        if seconds < 10 { return "2-10s" }
        if seconds < 60 { return "10-60s" }
        if seconds < 300 { return "60-300s" }
        return "300s+"
    }

    public static func latencyBucket(ms: Double) -> String {
        guard ms.isFinite, ms >= 100 else { return "<100ms" }
        if ms < 500 { return "100-500ms" }
        if ms < 2_000 { return "0.5-2s" }
        if ms < 10_000 { return "2-10s" }
        return "10s+"
    }
}
