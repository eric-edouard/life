import LifeWire
import LifeNavigation

/// Yesterday's real notifications as another interruption level would have treated them, by Life's own answer for each.
public struct YesterdayAtLevel: Sendable, Equatable {
    public struct Card: Sendable, Equatable {
        public let notification: YesterdayNotifications.Notification
        public let isPushed: Bool
    }

    /// Only those Life can answer for, oldest first.
    public let cards: [Card]

    public var pushed: Int { cards.count { $0.isPushed } }

    /// The level treats every one as it really went.
    public var isAsItWas: Bool { cards.allSatisfy { $0.isPushed == ($0.notification.result == .pushed) } }

    /// "About 3 notifications": what yesterday would have been, never a count of what was.
    public var words: String { pushed == 0 ? Self.words(0) : "About \(Self.words(pushed))" }

    public static func words(_ pushed: Int) -> String {
        pushed == 0 ? "No notifications" : pushed == 1 ? "1 notification" : "\(pushed) notifications"
    }

    /// Nil when Life can answer for none.
    public init?(_ yesterday: YesterdayNotifications, at level: InterruptionLevel) {
        cards = yesterday.notifications.sorted { $0.at < $1.at }.compactMap { notification in
            guard let levels = notification.atLevels else { return nil }
            let there: YesterdayNotifications.Notification.AtLevel
            switch level.value {
            case "asked": there = levels.asked
            case "high": there = levels.high
            case "medium": there = levels.medium
            default: return nil
            }
            // `earlier` counts among yesterday's cards, but its push would have come before that day.
            guard there.result != .unknown else { return nil }
            return Card(notification: notification, isPushed: there.result == .pushed)
        }
        if cards.isEmpty { return nil }
    }
}
