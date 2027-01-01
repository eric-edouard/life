import Foundation
import LifeWire

/// One step of the phone's setup, voice training, pairing, sync, or UI failure/retry for Life's developer
/// (`POST /reporting/phone`), sent only under Share feature usage or Share error reports (Life refuses any other field
/// or value): fixed names and enums, numeric versions, and whole seconds or attempt counts. Never a name, device ID, or text.
public struct PhoneReport: Codable, Equatable, Sendable {
    /// Only the paired host sees this instant. Preserve it across the asynchronous handoff.
    public struct Submission: Codable, Equatable, Sendable {
        public let at: Int64
        public private(set) var report: PhoneReport

        /// As Life 1.10 and older read it.
        var withoutAppleError: Self {
            var copy = self
            copy.report.appleError = nil
            return copy
        }

        public init(_ report: PhoneReport, now: Date = .now) {
            // Seconds rounded for display may undercount by half a second.
            let elapsed = report.seconds.map { Double($0) + 1 } ?? 0
            let start = min(report.began ?? now, now.addingTimeInterval(-elapsed))
            at = Int64(start.timeIntervalSince1970 * 1000)
            var payload = report
            payload.began = nil
            self.report = payload
        }
    }

    fileprivate var began: Date?

    private func since(_ started: Date) -> Self {
        var copy = self
        copy.began = started
        return copy
    }

    public let event: String
    public var seconds: Int?
    public var step: String?
    public var kind: String?
    public var state: String?
    public var reason: String?
    public var firmware: String?
    public var from: String?
    public var to: String?
    public var phoneBuild: String?
    public var words: String?
    public var audioClock: String?
    public var platform: String?
    public var surface: String?
    public var action: String?
    public var attempt: Int?
    public var prevSurface: String?
    public var startKind: String?
    public var durationBucket: String?
    public var dwellBucket: String?
    public var bucketMs: String?
    public var outcome: String?
    public var permission: String?
    public var worker: String?
    public var attemptBucket: String?
    public var phone: String?
    public var computer: String?
    public var languages: String?
    public var missing: String?
    /// Why Apple's speech failed: an error's family and number.
    public var appleError: String?

    /// Tracks in-memory usage telemetry (sessions, screen dwell, network transitions, permission changes).
    /// Zero PII: only closed enum categories, coarse buckets, and normalized build strings.
    @preconcurrency @MainActor
    public final class UsageTracker {
        public private(set) static var shared = UsageTracker()
        public static func reset() { shared = UsageTracker() }
        private let build: String?
        private var sessionStartedAt: Date?
        private var sessionStartKind = "cold"
        private var hasHadSession = false
        private var currentSurface: String?
        private var currentSurfaceAt: Date?
        private var prevSurface: String?
        private var networkState: String?
        private var networkStateAt: Date?
        private var permissionStates: [String: String] = [:]

        public init(build: String? = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String) {
            self.build = PhoneReport.normalizedBuild(build)
        }

        public func beginSession(startKind: String? = nil, now: Date = .now) {
            guard sessionStartedAt == nil else { return }
            sessionStartedAt = now
            sessionStartKind = startKind ?? (hasHadSession ? "warm" : "cold")
            hasHadSession = true
        }

        public func endSession(now: Date = .now) -> PhoneReport? {
            guard let started = sessionStartedAt else { return nil }
            sessionStartedAt = nil
            return PhoneReport.appSession(
                startKind: sessionStartKind,
                durationBucket: TelemetryBuckets.durationBucket(seconds: now.timeIntervalSince(started)),
                build: build
            ).since(started)
        }

        public func enterSurface(_ surface: String, now: Date = .now) -> PhoneReport? {
            guard currentSurface != surface else { return nil }
            let report: PhoneReport? =
                if let prior = currentSurface, let enteredAt = currentSurfaceAt {
                    PhoneReport.screenDwell(
                        surface: prior,
                        prevSurface: prevSurface,
                        dwellBucket: TelemetryBuckets.durationBucket(seconds: now.timeIntervalSince(enteredAt)),
                        build: build
                    ).since(enteredAt)
                } else {
                    nil
                }
            if let prior = currentSurface { prevSurface = prior }
            currentSurface = surface
            currentSurfaceAt = now
            return report
        }

        public func leaveCurrentSurface(now: Date = .now) -> PhoneReport? {
            guard let surface = currentSurface, let enteredAt = currentSurfaceAt else { return nil }
            let prior = prevSurface
            prevSurface = surface
            currentSurface = nil
            currentSurfaceAt = nil
            return PhoneReport.screenDwell(
                surface: surface,
                prevSurface: prior,
                dwellBucket: TelemetryBuckets.durationBucket(seconds: now.timeIntervalSince(enteredAt)),
                build: build
            ).since(enteredAt)
        }

        public func readLatency(surface: String, durationSeconds: TimeInterval, outcome: String) -> PhoneReport {
            PhoneReport.readLatency(
                surface: surface,
                bucketMs: TelemetryBuckets.latencyBucket(ms: durationSeconds * 1000),
                outcome: outcome,
                build: build
            ).since(Date.now.addingTimeInterval(-durationSeconds))
        }

        public func recordNetworkState(_ state: String, now: Date = .now) -> PhoneReport? {
            guard networkState != state else { return nil }
            guard networkState != nil, let since = networkStateAt else {
                networkState = state
                networkStateAt = now
                return nil
            }
            let bucket = TelemetryBuckets.durationBucket(seconds: now.timeIntervalSince(since))
            networkState = state
            networkStateAt = now
            return PhoneReport.networkStateChanged(state: state, durationBucket: bucket, build: build).since(since)
        }

        public func recordPermission(_ permission: String, state: String) -> PhoneReport? {
            let previous = permissionStates[permission]
            let effective =
                if (previous == "granted" || previous == "revoked"), state == "denied" {
                    "revoked"
                } else {
                    state
                }
            guard previous != effective else { return nil }
            permissionStates[permission] = effective
            return PhoneReport.permissionState(permission: permission, state: effective, build: build)
        }

        public func workerRun(
            worker: String,
            outcome: String,
            attemptBucket: String? = nil,
            durationSeconds: TimeInterval? = nil
        ) -> PhoneReport {
            PhoneReport.workerRun(
                worker: worker,
                outcome: outcome,
                attemptBucket: attemptBucket,
                durationBucket: durationSeconds.map { TelemetryBuckets.latencyBucket(ms: $0 * 1000) },
                build: build
            ).since(Date.now.addingTimeInterval(-(durationSeconds ?? 0)))
        }

        public func pushEvent(kind: String, outcome: String) -> PhoneReport {
            PhoneReport.pushEvent(kind: kind, outcome: outcome, build: build)
        }
    }

    /// Tracks post-setup UI failure states and repeated "Try again" taps in memory (capped at 20 per surface).
    @preconcurrency @MainActor
    public final class FailureTracker {
        public private(set) static var shared = FailureTracker()
        public static func reset() { shared = FailureTracker() }
        private let build: String?
        private var attempts: [String: Int] = [:]
        private var lastSurface: String?

        public init(build: String? = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String) {
            self.build = build?.wholeMatch(of: /[0-9]{8}\.[0-9]{4}/).map { String($0.output) }
        }

        public func record(_ surface: String, action: String) -> PhoneReport {
            let prev = lastSurface != surface ? lastSurface : nil
            lastSurface = surface
            let current = attempts[surface] ?? 0
            let next = action == "retry" ? min(20, current + 1) : max(1, current)
            if action == "retry" { attempts[surface] = next }
            return PhoneReport.uiFailure(
                surface: surface, action: action, attempt: next, prevSurface: prev, build: build)
        }

        public func clear(_ surface: String) {
            attempts.removeValue(forKey: surface)
        }
    }

    /// One visit. Retain only categories already observed, never a sample, transcript or error message.
    public struct Screen {
        private let opened: Date
        private let build: String?
        private var seen: Set<String> = []

        public init(
            now: Date = .now, build: String? = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        ) {
            opened = now
            self.build = build?.wholeMatch(of: /[0-9]{8}\.[0-9]{4}/).map { String($0.output) }
        }

        public mutating func voice(_ state: String, practice: Bool, now: Date = .now) -> PhoneReport? {
            let step = practice ? "hey_life" : "voice"
            guard seen.insert(step + state).inserted else { return nil }
            return PhoneReport(
                event: "voice_setup_state", seconds: whole(now.timeIntervalSince(opened)),
                step: step, state: state, phoneBuild: build, platform: "ios")
        }

        /// A passage start can be old even with no queue. A failed read cannot establish freshness.
        public mutating func sync(_ state: String, newest: Date?, storedThrough: Date? = nil, now: Date = .now)
            -> PhoneReport?
        {
            let words: String
            if state == "read_failed" {
                words = "unavailable"
            } else if let newest {
                let age = now.timeIntervalSince(newest)
                words = age < -60 ? "ahead" : age > 300 ? "old" : "recent"
            } else {
                words = "none"
            }
            // The server omits future turns. Check the phone timeline independently of the visible words.
            let clock = storedThrough.map { $0.timeIntervalSince(now) > 60 ? "ahead" : "not_ahead" } ?? "unknown"
            guard seen.insert(state + words + clock).inserted else { return nil }
            return PhoneReport(
                event: "pendant_sync_state", seconds: whole(now.timeIntervalSince(opened)),
                state: state, phoneBuild: build, words: words, audioClock: clock, platform: "ios")
        }
    }

    /// `ui_failure`: a post-setup failure state shown or retried via "Try again" (`reporting.diagnostics`).
    public static func uiFailure(
        surface: String, action: String, attempt: Int, prevSurface: String? = nil, build: String? = nil
    ) -> PhoneReport {
        PhoneReport(
            event: "ui_failure",
            phoneBuild: build?.wholeMatch(of: /[0-9]{8}\.[0-9]{4}/).map { String($0.output) },
            platform: "ios",
            surface: surface,
            action: action,
            attempt: max(1, min(20, attempt)),
            prevSurface: prevSurface)
    }

    /// `dictation_failure`: why the phone and his computer wrote nothing, and whether a later try did
    /// (`reporting.diagnostics`). Languages by code alone, never a word or audio.
    public static func dictationFailure(
        phone: String, computer: String, languages: [String], missing: [String], appleError: String? = nil,
        outcome: String,
        build: String? = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
    ) -> PhoneReport {
        func codes(_ languages: [String]) -> String? {
            let known = languages.filter { $0.wholeMatch(of: /[a-z]{2,3}/) != nil }.prefix(4)
            return known.isEmpty ? nil : known.joined(separator: ",")
        }
        return PhoneReport(
            event: "dictation_failure", phoneBuild: normalizedBuild(build), platform: "ios", outcome: outcome,
            phone: phone, computer: computer, languages: codes(languages), missing: codes(missing),
            appleError: appleError?.wholeMatch(of: /(?:speech|url|cocoa|posix|other|life):-?[0-9]{1,6}/).map {
                String($0.output)
            })
    }

    /// `onboarding_step_shown`, `_done` or `_skipped`; `step` is a `PhoneAccess`'s raw value, `pair` or `all_set`.
    public static func step(_ outcome: String, _ step: String, seconds: TimeInterval) -> PhoneReport {
        PhoneReport(event: "onboarding_step_\(outcome)", seconds: whole(seconds), step: step, platform: "ios")
    }

    /// `pendant_pairing_state` (with `state`), `pendant_pairing_failed` and `pendant_chosen` (with `reason`),
    /// `pendant_paired` or `pendant_first_sync_done`; `kind` is `omi` or `limitless`.
    public static func pendant(
        _ event: String, kind: String, seconds: TimeInterval, state: String? = nil, reason: String? = nil
    ) -> PhoneReport {
        PhoneReport(
            event: event, seconds: whole(seconds), kind: kind, state: state, reason: reason, platform: "ios")
    }

    /// `pendant_firmware_read`: the pendant's firmware version as numbers alone ("1.1.20"), `nil` when `revision`
    /// holds none; seconds since pairing began.
    public static func pendantFirmware(kind: String, revision: String, seconds: TimeInterval) -> PhoneReport? {
        guard let match = revision.firstMatch(of: /\d{1,3}(?:\.\d{1,5}){1,3}/) else { return nil }
        return PhoneReport(
            event: "pendant_firmware_read", seconds: whole(seconds), kind: kind, firmware: String(match.output),
            platform: "ios")
    }

    /// `pendant_firmware_update`: an Omi update's `state` (`started`, `succeeded`, `failed` with `reason`), the versions
    /// before and after as numbers alone, and seconds since it started.
    public static func firmwareUpdate(
        _ state: String, from: String, to: String, seconds: TimeInterval, reason: String? = nil
    ) -> PhoneReport {
        PhoneReport(
            event: "pendant_firmware_update", seconds: whole(seconds), kind: "omi", state: state, reason: reason,
            from: from, to: to, platform: "ios")
    }

    /// `app_session`: foreground session start kind and coarse duration bucket (`reporting.analytics`).
    public static func appSession(
        startKind: String, durationBucket: String, build: String? = nil
    ) -> PhoneReport {
        PhoneReport(
            event: "app_session",
            phoneBuild: normalizedBuild(build),
            platform: "ios",
            startKind: startKind,
            durationBucket: durationBucket)
    }

    /// `screen_dwell`: coarse dwell time emitted when leaving a screen (`reporting.analytics`).
    public static func screenDwell(
        surface: String, prevSurface: String? = nil, dwellBucket: String, build: String? = nil
    ) -> PhoneReport {
        PhoneReport(
            event: "screen_dwell",
            phoneBuild: normalizedBuild(build),
            platform: "ios",
            surface: surface,
            prevSurface: prevSurface,
            dwellBucket: dwellBucket)
    }

    /// `read_latency`: bucketed read latency and outcome without URLs, queries, or error messages (`reporting.analytics`).
    public static func readLatency(
        surface: String, bucketMs: String, outcome: String, build: String? = nil
    ) -> PhoneReport {
        PhoneReport(
            event: "read_latency",
            phoneBuild: normalizedBuild(build),
            platform: "ios",
            surface: surface,
            bucketMs: bucketMs,
            outcome: outcome)
    }

    /// `network_state_changed`: transition between `online`, `offline`, and `host_unreachable` (`reporting.analytics`).
    public static func networkStateChanged(
        state: String, durationBucket: String? = nil, build: String? = nil
    ) -> PhoneReport {
        PhoneReport(
            event: "network_state_changed",
            state: state,
            phoneBuild: normalizedBuild(build),
            platform: "ios",
            durationBucket: durationBucket)
    }

    /// `permission_state`: permission status determined or changed (`reporting.analytics`).
    public static func permissionState(
        permission: String, state: String, build: String? = nil
    ) -> PhoneReport {
        PhoneReport(
            event: "permission_state",
            state: state,
            phoneBuild: normalizedBuild(build),
            platform: "ios",
            permission: permission)
    }

    /// `worker_run`: background worker outcome with coarse attempt and duration buckets (`reporting.analytics`).
    public static func workerRun(
        worker: String,
        outcome: String,
        attemptBucket: String? = nil,
        durationBucket: String? = nil,
        build: String? = nil
    ) -> PhoneReport {
        PhoneReport(
            event: "worker_run",
            phoneBuild: normalizedBuild(build),
            platform: "ios",
            durationBucket: durationBucket,
            outcome: outcome,
            worker: worker,
            attemptBucket: attemptBucket)
    }

    /// `push_event`: remote notification delivery or APNs token registration outcome (`reporting.analytics`).
    public static func pushEvent(
        kind: String,
        outcome: String,
        build: String? = nil
    ) -> PhoneReport {
        PhoneReport(
            event: "push_event",
            kind: kind,
            phoneBuild: normalizedBuild(build),
            platform: "ios",
            outcome: outcome)
    }

    private static func normalizedBuild(_ build: String?) -> String? {
        build?.wholeMatch(of: /[0-9]{8}\.[0-9]{4}/).map { String($0.output) }
    }

    private static func whole(_ seconds: TimeInterval) -> Int {
        seconds.isFinite ? Int(max(0, min(seconds, 2_592_000)).rounded()) : 0
    }
}
