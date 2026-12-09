// Shared with the design library (system/ui-copy.js). Only static words and their named slots belong here.
public enum UICopy {
    public static let deleteForBoth = "Delete for both"
    public static let deleted = "Deleted for both of you"
    public static let keep = "Keep it"
    public static let later = "Later"
    public static let skip = "Skip"
    public static func openChat(_ app: String) -> String { "Open in \(app)" }
    public static let queued = "Goes when you’re back"
    public static let settled = "Settled"
    public static let underWay = "Under way"
    public static let say = "Say it"
    public static let show = "Show it"
    public static let thinking = "Thinking…"
    // Where his ask stands before anything thinks (`StepsLine`).
    public static let sending = "Sending…"
    public static let received = "Life has it"
    public static let queuedAsk = "Waiting for your last ask"
    public static let handed = "Waiting for T3 to pick it up"
    public static let pickTime = "Pick a time…"
    public static let total = "Total"
    public static let undoing = "Undoing…"
}
