import Foundation

/// One step of the phone's onboarding or pendant pairing for Life's developer (`POST /reporting/phone`), sent only
/// under Share feature usage (Life refuses any other field or value): fixed names and enums, and whole seconds spent in
/// the step before (a step event) or since pairing began (a pendant event). Never a name, a device's ID or any text.
public struct PhoneReport: Codable, Equatable, Sendable {
    public let event: String
    public let seconds: Int
    public var step: String?
    public var kind: String?
    public var state: String?
    public var reason: String?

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

    private static func whole(_ seconds: TimeInterval) -> Int {
        seconds.isFinite ? Int(max(0, min(seconds, 2_592_000)).rounded()) : 0
    }
}
