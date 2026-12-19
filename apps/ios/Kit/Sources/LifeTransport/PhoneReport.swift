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
    public var firmware: String?
    public var from: String?
    public var to: String?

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
