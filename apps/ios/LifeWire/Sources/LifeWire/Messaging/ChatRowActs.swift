/// Swipe and menu actions are disabled offline and never queued.
public struct ChatRowActs: Equatable, Sendable {
    /// One entry of a swipe or the menu.
    public enum Act: Hashable, Sendable {
        /// Marks at once.
        case tap(ChatMarkTap)
        /// Mute's choices, a menu of their own.
        case mute
    }

    /// From the trailing edge: Archive nearest the edge (and on full swipe), then Mute and Pin; read as Pin, Mute, Archive.
    /// The other way is the tabs' own swipe, back to Life (the owner, 25 Dec 2026). Empty: the row doesn't swipe.
    public let trailingSwipe: [Act]
    /// The long press: read, pin, mute, archive.
    public let menu: [Act]
    /// Whether the menu's entries act; off out of reach, Mute's menu with them.
    public let isEnabled: Bool

    /// What a row with these `marks` offers; only its menu shows, disabled, while it isn't `isActable`.
    public static func of(marks: ChatMarks, isUnread: Bool, isMuted: Bool, isActable: Bool) -> Self {
        let read: Act = .tap(isUnread ? .read : .unread)
        let archive: Act = .tap(marks.archived ? .unarchive : .archive)
        let mute: Act = isMuted ? .tap(.unmute) : .mute
        let pin: Act = .tap(marks.pinned == nil ? .pin : .unpin)
        return Self(
            trailingSwipe: isActable ? [archive, mute, pin] : [],
            menu: [read, pin, mute, archive], isEnabled: isActable)
    }
}
