import Foundation

/// One step of the phone's setup, voice training, pairing or sync for Life's developer (`POST /reporting/phone`), sent only
/// under Share feature usage (Life refuses any other field or value): fixed names and enums, and whole seconds spent in
/// the previous step or since pairing or this visit began. Only numeric versions. Never a name, a device's ID or any text.
public struct PhoneReport: Codable, Equatable, Sendable {
    public let event: String
    public let seconds: Int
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
                step: step, state: state, phoneBuild: build)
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
                state: state, phoneBuild: build, words: words, audioClock: clock)
        }
    }

    /// `onboarding_step_shown`, `_done` or `_skipped`; `step` is a `PhoneAccess`'s raw value, `pair` or `all_set`.
    public static func step(_ outcome: String, _ step: String, seconds: TimeInterval) -> PhoneReport {
        PhoneReport(event: "onboarding_step_\(outcome)", seconds: whole(seconds), step: step)
    }

    /// `pendant_pairing_state` (with `state`), `pendant_pairing_failed` and `pendant_chosen` (with `reason`),
    /// `pendant_paired` or `pendant_first_sync_done`; `kind` is `omi` or `limitless`.
    public static func pendant(
        _ event: String, kind: String, seconds: TimeInterval, state: String? = nil, reason: String? = nil
    ) -> PhoneReport {
        PhoneReport(event: event, seconds: whole(seconds), kind: kind, state: state, reason: reason)
    }

    /// `pendant_firmware_read`: the pendant's firmware version as numbers alone ("1.1.20"), `nil` when `revision`
    /// holds none; seconds since pairing began.
    public static func pendantFirmware(kind: String, revision: String, seconds: TimeInterval) -> PhoneReport? {
        guard let match = revision.firstMatch(of: /\d{1,3}(?:\.\d{1,5}){1,3}/) else { return nil }
        return PhoneReport(
            event: "pendant_firmware_read", seconds: whole(seconds), kind: kind, firmware: String(match.output))
    }

    /// `pendant_firmware_update`: an Omi update's `state` (`started`, `succeeded`, `failed` with `reason`), the versions
    /// before and after as numbers alone, and seconds since it started.
    public static func firmwareUpdate(
        _ state: String, from: String, to: String, seconds: TimeInterval, reason: String? = nil
    ) -> PhoneReport {
        PhoneReport(
            event: "pendant_firmware_update", seconds: whole(seconds), kind: "omi", state: state, reason: reason,
            from: from, to: to)
    }

    private static func whole(_ seconds: TimeInterval) -> Int {
        seconds.isFinite ? Int(max(0, min(seconds, 2_592_000)).rounded()) : 0
    }
}
