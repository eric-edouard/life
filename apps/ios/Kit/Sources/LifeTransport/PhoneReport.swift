import Foundation

/// One step of the phone's setup, voice training, pairing, sync, or UI failure/retry for Life's developer
/// (`POST /reporting/phone`), sent only under Share feature usage or Share error reports (Life refuses any other field
/// or value): fixed names and enums, numeric versions, and whole seconds or attempt counts. Never a name, device ID, or text.
public struct PhoneReport: Codable, Equatable, Sendable {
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

    /// Tracks post-setup UI failure states and repeated "Try again" taps in memory (capped at 20 per surface).
    @preconcurrency @MainActor
    public final class FailureTracker {
        public static let shared = FailureTracker()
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

    private static func whole(_ seconds: TimeInterval) -> Int {
        seconds.isFinite ? Int(max(0, min(seconds, 2_592_000)).rounded()) : 0
    }
}
