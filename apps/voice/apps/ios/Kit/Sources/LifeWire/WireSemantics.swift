import Foundation

/// A streamed action's canonical `step` value, including a new server step this client only displays.
public struct ActionStepKind: RawRepresentable, Sendable, Hashable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let plan = Self(rawValue: "plan")
    public static let recorded = Self(rawValue: "recorded")
    public static let queued = Self(rawValue: "queued")
    public static let waiting = Self(rawValue: "waiting")
    public static let asked = Self(rawValue: "asked")
    public static let looking = Self(rawValue: "looking")
    public static let doneSeen = Self(rawValue: "done_seen")
    public static let chatChecked = Self(rawValue: "chat_checked")
    public static let handed = Self(rawValue: "handed")
    public static let confirmed = Self(rawValue: "confirmed")
    public static let todoItemsTicked = Self(rawValue: "todo_items_ticked")
    public static let todoItemsRemoved = Self(rawValue: "todo_items_removed")
    public static let todoItemsReopened = Self(rawValue: "todo_items_reopened")
    public static let appointments = Self(rawValue: "appointments")
    public static let watch = Self(rawValue: "watch")
}
