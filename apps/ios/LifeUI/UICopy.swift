// Shared with the design library (system/ui-copy.js). Only static words and their named slots belong here.
public enum UICopy {
    /// Network action, distinct from hiding a message locally.
    public static let unsendForEveryone = "Unsend for everyone"
    /// Successful network unsend.
    public static let deleted = "Unsent for everyone"
    /// Accessibility value when details are visible.
    public static let expanded = "Expanded"
    /// Accessibility value when details are hidden.
    public static let collapsed = "Collapsed"
    public static let keep = "Keep it"
    public static let later = "Later"
    public static let skip = "Skip"
    public static func openChat(_ app: String) -> String { "Open in \(app)" }
    public static let queued = "Waiting for your computer…"
    public static let queuedToast = "Answer saved on this phone. Waiting for your computer…"
    public static let offlineNoSend =
        "Life can’t send messages while your computer is offline. You’ll still choose what to send."
    public static let waitingForComputer = "Waiting for your computer…"
    public static let shownOnComputer = "Shown on your computer"
    public static let savingAnswer = "Saving your answer…"
    public static let settled = "Settled"
    public static let underWay = "Under way"
    public static let say = "Say it"
    public static let show = "Show it"
    public static let thinking = "Thinking…"
    // Where his ask stands before anything thinks (`StepsLine`).
    public static let sending = "Sending…"
    public static let received = "Life has it"
    /// His "Hey Life" ask went and he can still add to it without saying it again.
    public static let stillListening = "Still listening"
    public static let queuedAsk = "Waiting for your last ask"
    public static let total = "Total"
    public static let undoing = "Undoing…"
    // A chat's read mark, as the chat list's menu and the chat's info both say it (owner, 10 Dec).
    public static let markAsRead = "Mark as read"
    public static let markAsUnread = "Mark as unread"
}
