import Foundation

/// A chat mark tap (glossary): what he taps on a chat row (§10.2). Marks are Life-only; Read uses its receipt act
/// where allowed, which also records the read in Life, else the same mark writer.
public enum ChatMarkTap: Sendable, Hashable {
    case pin, unpin
    case mute(Mute), unmute
    case archive, unarchive
    /// "Mark unread": `markedUnread` only.
    case unread
    /// The Read swipe and "Mark read": not a mark. Each chat's read in Life through advances to its own newest, and the
    /// `markedUnread` mark clears in the same call.
    case read
    /// "Notifications for this chat" (its info sheet): a level, or nil back to the default.
    case notify(ChatNotify?)

    /// Mute's choices: 1 h, 8 h and a week on from now in his zone, or until he unmutes.
    public enum Mute: Sendable, Hashable, CaseIterable {
        case hour, eightHours, week, always

        /// The `mutedUntil` it writes, tapped at `now`.
        public func until(from now: Date, calendar: Calendar) -> ChatMute {
            switch self {
            case .hour: .until(now.addingTimeInterval(3600))
            case .eightHours: .until(now.addingTimeInterval(8 * 3600))
            case .week: .until(calendar.date(byAdding: .day, value: 7, to: now) ?? now.addingTimeInterval(7 * 86400))
            case .always: .always
            }
        }
    }
}
