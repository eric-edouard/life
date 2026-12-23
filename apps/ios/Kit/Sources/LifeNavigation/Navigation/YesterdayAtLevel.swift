import LifeWire

/// Yesterday's real notifications as another interruption level would have treated them, by Life's own answer for each.
public struct YesterdayAtLevel: Sendable, Equatable {
    public struct Card: Sendable, Equatable {
        public let notification: YesterdayNotifications.Notification
        public let isPushed: Bool
    }

    /// Only those Life can answer for, oldest first.
    public let cards: [Card]
    /// Something stored couldn't settle one of them.
    public let isAbout: Bool

    public var pushed: Int { cards.count { $0.isPushed } }

    /// "3 of yesterday’s 5", never "you would have had 3".
    public var words: String { "\(isAbout ? "About " : "")\(pushed) of yesterday’s \(cards.count)" }

    /// Nil when Life can answer for none.
    public init?(_ yesterday: YesterdayNotifications, at level: InterruptionLevel) {
        var isAbout = false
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
            if there.isAbout == true { isAbout = true }
            return Card(notification: notification, isPushed: there.result == .pushed)
        }
        self.isAbout = isAbout
        if cards.isEmpty { return nil }
    }
}
