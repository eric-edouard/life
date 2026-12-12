import LifeWire

/// The phone's own words that more than one screen says, each owned once here (`scripts/ui-copy.test.ts`). Words the
/// design library shares are `UICopy`'s.
nonisolated public enum PhoneCopy {
    public static let scanAgain = "Scan again"
    public static let cancel = "Cancel"
    public static let done = "Done"
    public static let tryAgain = "Try again"
    public static let backToChat = "Back to chat"
    // Pairing this phone with Life, as each pairing screen says it.
    public static let pairThisPhone = "Pair this phone"
    public static let pairing = "Pairing…"
    public static let paired = "Paired"
    public static let notPaired = "Not paired"
    public static let pairAgainToSend = "Pair again to send from Messaging"
    // A chat's marks, in the chat list and the chat's info.
    public static let pin = "Pin"
    public static let mute = "Mute"
    public static let unmute = "Unmute"
    public static let archive = "Archive"
    public static let onlyInLife = "Only in Life"
    // A settled ask and its draft card.
    public static let alreadyHandled = "Already handled"
    public static let askNoLongerWaiting = "This ask is no longer waiting on you."
    public static let seeFullChat = "See full chat"
    public static let replacesOlderDraft = "Replaces an older draft"
    public static let yourOwnWords = "Your own words"
    public static let translation = "Translation"
    public static let hiddenInLife = "Hidden in Life"
    public static let delivered = "Delivered"
    public static func confirmPeople(_ count: Int) -> String {
        count == 1 ? "Confirm one person" : "Confirm \(count) people"
    }
    public static func forwardTo(_ chatName: String) -> String { "Forward to \(chatName)" }
    public static func readingNewest(_ chatName: String) -> String { "Reading \(chatName)'s newest…" }
    public static let matterProofShow = "What proved it"
    public static let matterProofHide = "Hide what proved it"
    public static let copyAddress = "Copy address"
    public static let fileTooLarge = "Too large: Life takes files up to 25 MB."
    public static let copyTheMessage = "Copy the message"
    public static func copyImages(_ count: Int) -> String { count > 1 ? "Copy images" : "Copy image" }
    public static let reply = "Reply"
    public static let forward = "Forward…"
    public static let unsend = "Unsend"
    public static let unsendForEveryone = "Unsend for everyone?"
    public static let unhide = "Unhide"
    public static let deleteForMe = "Delete for me"
    public static let showHiddenMessages = "Show hidden messages"
    public static let showHiddenDetail = "What you deleted for yourself, dimmed in place"
    public static let everythingBelowWorks = "Everything below still works here"

    /// How long a mute lasts, as its choice says it.
    public static func mute(_ mute: ChatMarkTap.Mute) -> String {
        switch mute {
        case .hour: "For 1 hour"
        case .eightHours: "For 8 hours"
        case .week: "For 1 week"
        case .always: "Always"
        }
    }
}
