// Shared with the design library (system/ui-copy.js). Only static words and their named slots belong here.
enum UICopy {
    static let deleteForBoth = "Delete for both"
    static let deleted = "Deleted for both of you"
    static let keep = "Keep it"
    static let later = "Later"
    static let done = "Done"
    static let skip = "Skip"
    static func openChat(_ app: String) -> String { "Open in \(app)" }
    static let queued = "Goes when you’re back"
    static let say = "Say it"
    static let show = "Show it"
    static let thinking = "Thinking…"
    // Where his ask stands before anything thinks (`StepsLine`).
    static let sending = "Sending…"
    static let received = "Life has it"
    static let queuedAsk = "Waiting for your last ask"
    static let handed = "Waiting for T3 to pick it up"
    static let pickTime = "Pick a time…"
    static let total = "Total"
    static let undoing = "Undoing…"
}
