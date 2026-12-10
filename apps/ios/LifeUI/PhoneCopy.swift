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
