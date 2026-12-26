import Foundation
import LifeAppWire

/// Tracks macOS usage telemetry (`app_session`, `screen_dwell`, `read_latency`, `network_state_changed`,
/// `permission_state`) in memory and forwards closed-enum JSON best-effort through the helper
/// (`life settings report-usage <json>`, gated by `reporting.analytics`). Zero PII.
@preconcurrency @MainActor
public final class UsageReporter {
    public static let shared = UsageReporter()

    private struct Payload: Encodable, Sendable {
        let event: String
        var startKind: String?
        var durationBucket: String?
        var surface: String?
        var prevSurface: String?
        var dwellBucket: String?
        var bucketMs: String?
        var outcome: String?
        var state: String?
        var permission: String?
    }

    private static let okReadMinInterval: TimeInterval = 60

    private var run: (@Sendable ([String]) async -> Void)?
    private var sessionStartedAt: Date?
    private var sessionStartKind = "cold"
    private var hasHadSession = false
    private var currentSurface: String?
    private var currentSurfaceAt: Date?
    private var prevSurface: String?
    private var lastOkReadAt: [String: Date] = [:]
    private var networkState: String?
    private var networkStateAt: Date?
    private var permissionStates: [String: String] = [:]

    @preconcurrency public init(run: (@Sendable ([String]) async -> Void)? = nil) {
        self.run = run
    }

    @preconcurrency public func configure(run: @escaping @Sendable ([String]) async -> Void) {
        self.run = run
    }

    public func beginSession(startKind: String? = nil, now: Date = .now) {
        guard sessionStartedAt == nil else { return }
        sessionStartedAt = now
        sessionStartKind = startKind ?? (hasHadSession ? "warm" : "cold")
        hasHadSession = true
    }

    public func endSession(now: Date = .now) {
        guard let started = sessionStartedAt else { return }
        sessionStartedAt = nil
        emit(
            Payload(
                event: "app_session",
                startKind: sessionStartKind,
                durationBucket: Self.durationBucket(seconds: now.timeIntervalSince(started))))
    }

    public func enterSurface(_ surface: String, now: Date = .now) {
        guard currentSurface != surface else { return }
        if let prior = currentSurface, let enteredAt = currentSurfaceAt {
            emit(
                Payload(
                    event: "screen_dwell",
                    surface: prior,
                    prevSurface: prevSurface,
                    dwellBucket: Self.durationBucket(seconds: now.timeIntervalSince(enteredAt))))
            prevSurface = prior
        }
        currentSurface = surface
        currentSurfaceAt = now
    }

    public func leaveCurrentSurface(now: Date = .now) {
        guard let surface = currentSurface, let enteredAt = currentSurfaceAt else { return }
        let prior = prevSurface
        prevSurface = surface
        currentSurface = nil
        currentSurfaceAt = nil
        emit(
            Payload(
                event: "screen_dwell",
                surface: surface,
                prevSurface: prior,
                dwellBucket: Self.durationBucket(seconds: now.timeIntervalSince(enteredAt))))
    }

    public func recordReadLatency(
        surface: String, durationSeconds: TimeInterval, outcome: String, now: Date = .now
    ) {
        if outcome == "ok" {
            if let last = lastOkReadAt[surface], now.timeIntervalSince(last) < Self.okReadMinInterval {
                return
            }
            lastOkReadAt[surface] = now
        }
        emit(
            Payload(
                event: "read_latency",
                surface: surface,
                bucketMs: Self.latencyBucket(ms: durationSeconds * 1000),
                outcome: outcome))
    }

    public func recordNetworkState(_ state: String, now: Date = .now) {
        guard networkState != state else { return }
        guard networkState != nil, let since = networkStateAt else {
            networkState = state
            networkStateAt = now
            return
        }
        let bucket = Self.durationBucket(seconds: now.timeIntervalSince(since))
        networkState = state
        networkStateAt = now
        emit(Payload(event: "network_state_changed", durationBucket: bucket, state: state))
    }

    public func recordPermission(_ permission: String, state: String) {
        let previous = permissionStates[permission]
        let effective: String
        if (previous == "granted" || previous == "revoked") && state == "denied" {
            effective = "revoked"
        } else {
            effective = state
        }
        guard previous != effective else { return }
        permissionStates[permission] = effective
        emit(Payload(event: "permission_state", state: effective, permission: permission))
    }

    /// Coarse duration bucket matching the server `DurationBucket` schema.
    public static func durationBucket(seconds: TimeInterval) -> String {
        guard seconds.isFinite, seconds >= 2 else { return "<2s" }
        if seconds < 10 { return "2-10s" }
        if seconds < 60 { return "10-60s" }
        if seconds < 300 { return "60-300s" }
        return "300s+"
    }

    /// Coarse latency bucket matching the server `LatencyBucket` schema.
    public static func latencyBucket(ms: Double) -> String {
        guard ms.isFinite, ms >= 100 else { return "<100ms" }
        if ms < 500 { return "100-500ms" }
        if ms < 2_000 { return "0.5-2s" }
        if ms < 10_000 { return "2-10s" }
        return "10s+"
    }

    private func emit(_ payload: Payload) {
        guard let run else { return }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data: Data
        do {
            data = try encoder.encode(payload)
        } catch {
            HelperRead.log(error)
            return
        }
        guard let json = String(data: data, encoding: .utf8) else { return }
        let args = ["settings", "report-usage", json]
        Task(priority: .utility) {
            await run(args)
        }
    }
}
