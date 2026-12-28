import CaptureTypes
import Foundation

/// How much to trust a device fact by its age. "Unknown" and "last known" (stale) are legitimate states.
public enum EvidenceFreshness: Sendable, Equatable {
    case fresh
    /// Last known: true when observed, maybe not now.
    case stale
    /// Never observed.
    case unknown

    /// Phones send changes immediately and otherwise report at this interval.
    public static let heartbeatPeriod: TimeInterval = 6 * 3600

    /// A connected Pendant speaks every couple of minutes; a connection silent longer has stalled
    /// (`CaptureConfiguration.stallTimeout`), so anything younger is current.
    /// ponytail: one threshold for every fact; split per fact when live audio indicators need tighter ones.
    public static let freshFor = CaptureConfiguration.stallTimeout
    /// While the Pendant screen is shown it asks for a status every `DrainCoordinator.liveRefresh` (5 s), but replies
    /// can queue behind a long download, so a report is "now" there for a reply timeout past two 30 s asks.
    /// ponytail: kept from the old 30 s cadence; tighten once replies during downloads are timed on hardware.
    private static let onScreenStalenessSeconds: Int64 = 75
    public static let onScreenFor: Duration = .seconds(onScreenStalenessSeconds)

    /// The one rule for a fact the Pendant reports: current only from a connected Pendant within `freshFor`.
    public static func isCurrent(_ observedAt: Date, connected: Bool, now: Date) -> Bool {
        connected && Self(observedAt: observedAt, now: now) == .fresh
    }

    /// The first moment evidence observed at `observedAt` is no longer fresh.
    public static func currentUntil(_ observedAt: Date) -> Date {
        observedAt.addingTimeInterval(Double(freshFor.components.seconds) + 1)
    }

    public init(observedAt: Date?, now: Date, freshFor: Duration = Self.freshFor) {
        guard let observedAt else {
            self = .unknown
            return
        }
        let age = now.timeIntervalSince(observedAt)
        self = age <= Double(freshFor.components.seconds) ? .fresh : .stale
    }
}

/// The charger state for a live battery reading: actively charging, reported not charging, or unknown.
public enum ChargeReading: Sendable, Equatable {
    case charging
    case notCharging
    case unknown

    /// The low-battery tint on the pendant page, independent of the notification threshold.
    public func isLow(percent: Int?, isCurrent: Bool) -> Bool {
        guard isCurrent, self != .charging, let percent else { return false }
        return percent <= 20
    }

    /// Suffix for a live battery reading: `", charging"`, an optional time-left estimate when confirmed not charging,
    /// or empty when charging state is unknown. Never shows a drain estimate while charging or unknown.
    public func liveSuffix(timeLeft: String? = nil) -> String {
        switch self {
        case .charging: ", charging"
        case .notCharging: timeLeft.map { ", about \($0) left" } ?? ""
        case .unknown: ""
        }
    }
}

extension CaptureStatus {
    /// Current charge state on a live `.ready` connection, `.unknown` when disconnected, unread, unverified or stale.
    public func liveChargeReading(now: Date) -> ChargeReading {
        guard case .ready = connection, let charging,
            EvidenceFreshness.isCurrent(charging.at, connected: true, now: now)
        else { return .unknown }
        switch charging.value {
        case .charging: return .charging
        case .notCharging: return .notCharging
        case .unverified: return .unknown
        }
    }

    /// True only while connected and confirmed charging within `EvidenceFreshness.freshFor`.
    public func isChargingCurrent(now: Date) -> Bool {
        liveChargeReading(now: now) == .charging
    }
}
