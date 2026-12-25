import Foundation
import Testing

@testable import LifeAppCore

private actor RecordedUsage {
    var calls: [[String]] = []
    func append(_ args: [String]) { calls.append(args) }
    func snapshot() -> [[String]] { calls }
}

@MainActor
@Suite struct UsageReporterTests {
    private func waitForCalls(_ recorder: RecordedUsage, count: Int) async -> [[String]] {
        for _ in 0..<200 {
            let snap = await recorder.snapshot()
            if snap.count >= count { return snap }
            try? await Task.sleep(for: .milliseconds(5))
        }
        return await recorder.snapshot()
    }

    @Test("duration and latency buckets match server schema boundaries")
    func bucketsMatchServerSchema() {
        #expect(UsageReporter.durationBucket(seconds: -1) == "<2s")
        #expect(UsageReporter.durationBucket(seconds: .nan) == "<2s")
        #expect(UsageReporter.durationBucket(seconds: 0) == "<2s")
        #expect(UsageReporter.durationBucket(seconds: 1.99) == "<2s")
        #expect(UsageReporter.durationBucket(seconds: 2) == "2-10s")
        #expect(UsageReporter.durationBucket(seconds: 9.99) == "2-10s")
        #expect(UsageReporter.durationBucket(seconds: 10) == "10-60s")
        #expect(UsageReporter.durationBucket(seconds: 59.99) == "10-60s")
        #expect(UsageReporter.durationBucket(seconds: 60) == "60-300s")
        #expect(UsageReporter.durationBucket(seconds: 299.99) == "60-300s")
        #expect(UsageReporter.durationBucket(seconds: 300) == "300s+")

        #expect(UsageReporter.latencyBucket(ms: -5) == "<100ms")
        #expect(UsageReporter.latencyBucket(ms: .infinity) == "<100ms")
        #expect(UsageReporter.latencyBucket(ms: 0) == "<100ms")
        #expect(UsageReporter.latencyBucket(ms: 99.9) == "<100ms")
        #expect(UsageReporter.latencyBucket(ms: 100) == "100-500ms")
        #expect(UsageReporter.latencyBucket(ms: 499.9) == "100-500ms")
        #expect(UsageReporter.latencyBucket(ms: 500) == "0.5-2s")
        #expect(UsageReporter.latencyBucket(ms: 1_999.9) == "0.5-2s")
        #expect(UsageReporter.latencyBucket(ms: 2_000) == "2-10s")
        #expect(UsageReporter.latencyBucket(ms: 9_999.9) == "2-10s")
        #expect(UsageReporter.latencyBucket(ms: 10_000) == "10s+")
    }

    @Test("emits closed-enum payloads with deduplication, revocation and read throttling")
    func emitsExpectedEvents() async {
        let recorder = RecordedUsage()
        let reporter = UsageReporter { args in
            await recorder.append(args)
        }
        let t0 = Date(timeIntervalSince1970: 1_000)

        reporter.beginSession(now: t0)
        reporter.endSession(now: t0.addingTimeInterval(15))
        reporter.beginSession(now: t0.addingTimeInterval(20))
        reporter.endSession(now: t0.addingTimeInterval(25))

        reporter.enterSurface("other", now: t0)
        reporter.enterSurface("settings", now: t0.addingTimeInterval(12))
        reporter.leaveCurrentSurface(now: t0.addingTimeInterval(80))

        reporter.recordReadLatency(surface: "settings", durationSeconds: 0.25, outcome: "ok", now: t0)
        reporter.recordReadLatency(
            surface: "settings", durationSeconds: 0.25, outcome: "ok", now: t0.addingTimeInterval(5))
        reporter.recordReadLatency(
            surface: "settings", durationSeconds: 3.0, outcome: "timeout", now: t0.addingTimeInterval(6))

        reporter.recordNetworkState("online", now: t0)
        reporter.recordNetworkState("online", now: t0.addingTimeInterval(5))
        reporter.recordNetworkState("host_unreachable", now: t0.addingTimeInterval(70))

        reporter.recordPermission("fda", state: "granted")
        reporter.recordPermission("fda", state: "granted")
        reporter.recordPermission("fda", state: "denied")
        reporter.recordPermission("fda", state: "denied")

        let calls = await waitForCalls(recorder, count: 9)
        let payloads = Set(
            calls.compactMap { $0.count == 3 && $0[0] == "settings" && $0[1] == "report-usage" ? $0[2] : nil })
        #expect(calls.count == 9)
        #expect(payloads.contains(#"{"durationBucket":"10-60s","event":"app_session","startKind":"cold"}"#))
        #expect(payloads.contains(#"{"durationBucket":"2-10s","event":"app_session","startKind":"warm"}"#))
        #expect(payloads.contains(#"{"dwellBucket":"10-60s","event":"screen_dwell","surface":"other"}"#))
        #expect(
            payloads.contains(
                #"{"dwellBucket":"60-300s","event":"screen_dwell","prevSurface":"other","surface":"settings"}"#))
        #expect(
            payloads.contains(#"{"bucketMs":"100-500ms","event":"read_latency","outcome":"ok","surface":"settings"}"#))
        #expect(
            payloads.contains(#"{"bucketMs":"2-10s","event":"read_latency","outcome":"timeout","surface":"settings"}"#))
        #expect(
            payloads.contains(
                #"{"durationBucket":"60-300s","event":"network_state_changed","state":"host_unreachable"}"#))
        #expect(payloads.contains(#"{"event":"permission_state","permission":"fda","state":"granted"}"#))
        #expect(payloads.contains(#"{"event":"permission_state","permission":"fda","state":"revoked"}"#))
    }
}
