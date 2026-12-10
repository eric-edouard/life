import Foundation

/// One of his Later's choices on an ask: its words and when the ask comes back (none: when something changes on its
/// matter, Life's own recheck).
public struct LaterChoice: Equatable, Sendable {
    public let label: String
    public let until: Date?

    /// His choices from `now` where he is: in an hour, this evening (while an hour remains before 18:00), tomorrow
    /// morning (9:00), next week (Monday 9:00), and on a matter's ask, when something changes. Pure.
    public static func choices(now: Date, calendar: Calendar, isOnMatter: Bool) -> [LaterChoice] {
        let today = calendar.startOfDay(for: now)
        let at = { (day: Date, hour: Int) in
            calendar.date(bySettingHour: hour, minute: 0, second: 0, of: day) ?? day
        }
        let evening = at(today, 18)
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: today) ?? today
        let monday = calendar.nextDate(
            after: now, matching: DateComponents(hour: 9, minute: 0, weekday: 2), matchingPolicy: .nextTime)
        return [
            LaterChoice(label: "In an hour", until: now.addingTimeInterval(3600)),
            now.addingTimeInterval(3600) < evening ? LaterChoice(label: "This evening", until: evening) : nil,
            LaterChoice(label: "Tomorrow morning", until: at(tomorrow, 9)),
            monday.map { LaterChoice(label: "Next week", until: $0) },
            isOnMatter ? LaterChoice(label: "When something changes", until: nil) : nil,
        ].compactMap { $0 }
    }
}
