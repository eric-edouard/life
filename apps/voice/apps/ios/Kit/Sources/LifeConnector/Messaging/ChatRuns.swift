import Foundation

/// What grouping a chat's messages needs of each one: who wrote it, when, and in which zone (`zoneAt`; nil when the
/// item has none, so its day is the phone's).
public protocol RunItem {
    var senderRef: String { get }
    var isOwner: Bool { get }
    var at: Date { get }
    var timeZone: String? { get }
}

/// A chat's messages grouped as bubbles show them: runs of one sender, a group sender's name over a run's first bubble,
/// a day break where the day changes. One pure function for a draft card's chat strip and a chat page.
public enum ChatRuns {
    /// Where one message sits among its neighbours.
    public struct Place: Sendable, Equatable {
        /// The day it opens, only when it is not the day of the message before.
        public let newDay: Date?
        public let opensRun: Bool
        /// The last of its run: the bubble with the tail.
        public let closesRun: Bool
        /// Over a run's first bubble in a chat that shows names: which sender colour its name takes (its sender's order
        /// among the others who wrote); nil for his own and for every bubble that shows no name.
        public let senderTone: Int?
    }

    /// Each item's place, in order. `gap`: the quiet after which one sender's next message opens a new run (nil: never);
    /// `showsNames`: a group's. Two adjacent items' days are each compared in its own zone, else the calendar's.
    public static func of<Item: RunItem>(_ items: [Item], gap: TimeInterval?, showsNames: Bool, calendar: Calendar)
        -> [Place]
    {
        var others: [String] = []
        for item in items where !item.isOwner && !others.contains(item.senderRef) { others.append(item.senderRef) }
        let opens = items.indices.map { i -> (newDay: Date?, opensRun: Bool) in
            let item = items[i]
            guard i > 0 else { return (nil, true) }
            let before = items[i - 1]
            let newDay =
                calendar.dayOf(before.at, zone: before.timeZone) != calendar.dayOf(item.at, zone: item.timeZone)
                ? calendar.atZone(item.timeZone).startOfDay(for: item.at) : nil
            let isQuiet = gap.map { item.at.timeIntervalSince(before.at) > $0 } ?? false
            return (newDay, before.senderRef != item.senderRef || newDay != nil || isQuiet)
        }
        return items.indices.map { i in
            let item = items[i]
            return Place(
                newDay: opens[i].newDay, opensRun: opens[i].opensRun,
                closesRun: i == items.count - 1 || opens[i + 1].opensRun,
                senderTone: showsNames && !item.isOwner && opens[i].opensRun
                    ? others.firstIndex(of: item.senderRef) : nil)
        }
    }
}
