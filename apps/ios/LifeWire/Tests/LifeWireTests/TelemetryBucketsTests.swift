import LifeWire
import Testing

@Test("duration and latency buckets match server schema boundaries")
func telemetryBucketsMatchServerBoundaries() {
    #expect(TelemetryBuckets.durationBucket(seconds: -1) == "<2s")
    #expect(TelemetryBuckets.durationBucket(seconds: .nan) == "<2s")
    #expect(TelemetryBuckets.durationBucket(seconds: 0) == "<2s")
    #expect(TelemetryBuckets.durationBucket(seconds: 1.99) == "<2s")
    #expect(TelemetryBuckets.durationBucket(seconds: 2) == "2-10s")
    #expect(TelemetryBuckets.durationBucket(seconds: 9.99) == "2-10s")
    #expect(TelemetryBuckets.durationBucket(seconds: 10) == "10-60s")
    #expect(TelemetryBuckets.durationBucket(seconds: 59.99) == "10-60s")
    #expect(TelemetryBuckets.durationBucket(seconds: 60) == "60-300s")
    #expect(TelemetryBuckets.durationBucket(seconds: 299.99) == "60-300s")
    #expect(TelemetryBuckets.durationBucket(seconds: 300) == "300s+")
    #expect(TelemetryBuckets.durationBucket(seconds: 9999) == "300s+")

    #expect(TelemetryBuckets.latencyBucket(ms: -5) == "<100ms")
    #expect(TelemetryBuckets.latencyBucket(ms: .infinity) == "<100ms")
    #expect(TelemetryBuckets.latencyBucket(ms: 0) == "<100ms")
    #expect(TelemetryBuckets.latencyBucket(ms: 99.9) == "<100ms")
    #expect(TelemetryBuckets.latencyBucket(ms: 100) == "100-500ms")
    #expect(TelemetryBuckets.latencyBucket(ms: 499.9) == "100-500ms")
    #expect(TelemetryBuckets.latencyBucket(ms: 500) == "0.5-2s")
    #expect(TelemetryBuckets.latencyBucket(ms: 1_999.9) == "0.5-2s")
    #expect(TelemetryBuckets.latencyBucket(ms: 2_000) == "2-10s")
    #expect(TelemetryBuckets.latencyBucket(ms: 9_999.9) == "2-10s")
    #expect(TelemetryBuckets.latencyBucket(ms: 10_000) == "10s+")
}
