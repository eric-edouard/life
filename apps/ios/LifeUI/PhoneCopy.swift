import LifeWire

/// The phone's own words that more than one screen says, each owned once here (`scripts/ui-copy.test.ts`). Words the
/// design library shares are `UICopy`'s.
nonisolated public enum PhoneCopy {
    /// Offline guidance for chat changes.
    public static let connectToChangeChats: String = "Connect to change chats"
    public static let scanAgain = "Scan again"
    public static let cancel = "Cancel"
    public static let tryAgain = "Try again"
    public static let backToChat = "Back to chat"
    // Pairing this phone with Life, as each pairing screen says it.
    public static let pairThisPhone = "Pair this phone"
    public static let pairing = "Pairing…"
    public static let paired = "Paired"
    public static let notPaired = "Not paired"
    public static let pairAgainToSend = "Pair again to send from Messaging"
    /// Sheet title for alternate pairing paths.
    public static let pairOtherWaysTitle: String = "Other ways to pair"
    /// Camera pairing option title.
    public static let pairCameraScanTitle: String = "Scan with iPhone Camera"
    /// Camera pairing option explanation.
    public static let pairCameraScanMessage: String =
        "Point your iPhone Camera at the QR code on your computer and tap the yellow banner. No camera access needed here."
    /// Paste-link pairing option title.
    public static let pairPasteLinkTitle: String = "Paste pairing link"
    /// Paste-link pairing option explanation.
    public static let pairPasteLinkMessage: String =
        "Copied the pairing link on your computer? Universal Clipboard shares it to this iPhone."
    // A chat's marks, in the chat list and the chat's info.
    public static let pin = "Pin"
    public static let mute = "Mute"
    public static let unmute = "Unmute"
    public static let archive = "Archive"
    public static let onlyInLife = "Only in Life"
    // A settled ask and its draft card.
    /// A settled ask banner title.
    public static let alreadyHandled: String = "Already handled"
    /// A settled ask banner detail.
    public static let askNoLongerWaiting: String = "This ask is no longer waiting on you."
    /// Opens the full chat from a draft card.
    public static let seeFullChat: String = "See full chat"
    /// A draft that replaced an older one.
    public static let replacesOlderDraft: String = "Replaces an older draft"
    /// His words in a sent draft.
    public static let yourOwnWords: String = "Your own words"
    /// Translation attribution on a message.
    public static let translation: String = "Translation"
    /// A message hidden only in Life.
    public static let hiddenInLife: String = "Hidden in Life"
    /// Delivery state on a draft card.
    public static let delivered: String = "Delivered"
    /// Confirm-people sheet title for a picked count.
    public static func confirmPeople(_ count: Int) -> String {
        count == 1 ? "Confirm one person" : "Confirm \(count) people"
    }
    /// Forward sheet title naming the destination chat.
    public static func forwardTo(_ chatName: String) -> String { "Forward to \(chatName)" }
    /// While a chat's newest messages load.
    public static func readingNewest(_ chatName: String) -> String { "Reading \(chatName)'s newest…" }
    /// Expands matter proof on a card.
    public static let matterProofShow: String = "What proved it"
    /// Collapses matter proof on a card.
    public static let matterProofHide: String = "Hide what proved it"
    /// Copies a place answer address.
    public static let copyAddress: String = "Copy address"
    /// Attachment too large for Life.
    public static let fileTooLarge: String = "Too large: Life takes files up to 25 MB."
    /// Message action: copy.
    public static let copyTheMessage: String = "Copy the message"
    /// Message action: copy one or more images.
    public static func copyImages(_ count: Int) -> String { count > 1 ? "Copy images" : "Copy image" }
    /// Message action: reply.
    public static let reply: String = "Reply"
    /// Message action: forward.
    public static let forward: String = "Forward…"
    /// Unsend confirmation title.
    public static let unsendForEveryone: String = "Unsend for everyone?"
    /// Message action: unhide.
    public static let showInLifeAgain: String = "Show in Life again"
    /// Message action: hide in Life.
    public static let hideInLife: String = "Hide in Life"
    /// Chat info: show hidden messages.
    public static let showHiddenMessages: String = "Show hidden messages"
    /// Chat info: hidden messages explanation.
    public static let showHiddenDetail: String = "Messages you hid in Life appear dimmed"
    /// Chat info: bridging still works.
    public static let everythingBelowWorks: String = "You can still change local chat settings"
    /// A chat file the Mac never received.
    public static let notOnYourComputer: String = "Not on your computer"
    /// Replace the paired pendant.
    public static let replace: String = "Replace"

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
