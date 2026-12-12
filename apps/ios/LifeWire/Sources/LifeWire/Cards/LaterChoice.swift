import Foundation

/// A Later menu item, identified by its label. No date means waiting for a change.
public struct LaterChoice: Equatable, Sendable {
    public let label: String
    public let until: Date?

    public static func choices(now: Date, calendar: Calendar, canWaitForChange: Bool) -> [Self] {
        let at = { (day: Date, hour: Int) in
            calendar.date(bySettingHour: hour, minute: 0, second: 0, of: day) ?? day
        }
        let evening = at(now, 18)
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: now) ?? now
        let monday = calendar.nextDate(
            after: now, matching: DateComponents(hour: 9, minute: 0, weekday: 2), matchingPolicy: .nextTime)
        return [
            Self(label: "In an hour", until: now.addingTimeInterval(3600)),
            now.addingTimeInterval(3600) < evening ? Self(label: "This evening", until: evening) : nil,
            Self(label: "Tomorrow morning", until: at(tomorrow, 9)),
            monday.map { Self(label: "Next week", until: $0) },
            canWaitForChange ? Self(label: "When something changes", until: nil) : nil,
        ].compactMap(\.self)
    }
    /// Rebuild at tap time. If the item is no longer offered, let him pick a time.
    public func atTap(now: Date, calendar: Calendar) -> Self? {
        Self.choices(now: now, calendar: calendar, canWaitForChange: until == nil).first { $0.label == label }
    }
}
