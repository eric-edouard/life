import LifeWire

/// The phone's own words that more than one screen says, each owned once here (`scripts/ui-copy.test.ts`). Words the
/// design library shares are `UICopy`'s.
nonisolated public enum PhoneCopy {
    /// Connection status in the thread and on a running ask.
    public static let offline: String = "You’re offline"
    /// Offline guidance for chat changes.
    public static let connectToChangeChats: String = "Connect to change chats"
    public static let scanAgain = "Scan again"
    public static let cancel = "Cancel"
    /// A file could not be copied: no room on the phone's disk.
    public static let phoneIsFull: String = "This iPhone is full."
    /// A voice clip's or a recording's Play while its audio loads, and after it couldn't.
    public static let loadingTheRecording = "Loading the recording"
    public static let couldntLoadTheRecording = "Couldn’t load it. Try again"
    /// A cited conversation's player, over its length.
    public static let theRecording = "The recording"
    public static let tryAgain = "Try again"
    public static let olderComputer = "Update Life on your computer to see this here."
    /// The way on when one side is too old (`OutsideThreadDoor.openUpdates`).
    public static let openUpdates = "Open Updates"
    public static let backToChat = "Back to chat"
    // Pairing this phone with Life, as each pairing screen says it.
    public static let pairThisPhone = "Pair this phone"
    public static let pairing = "Pairing…"
    public static let paired = "Paired"
    public static let notPaired = "Not paired"
    public static let pairAgainToSend = "Pair again to send from Messaging"
    /// Where the pairing code is, for who doesn't see it.
    public static let pairWhereTitle: String = "It hides behind the L"
    /// The way to it: the L is Life's own mark in the bar.
    public static let pairWhereMessage: String =
        "Click the L in your computer’s menu bar or taskbar, then Pair an app."
    /// Camera pairing option title.
    public static let pairCameraScanTitle: String = "Scan with iPhone Camera"
    /// Camera pairing option explanation.
    public static let pairCameraScanMessage: String =
        "Point your iPhone Camera at the QR code on your computer and tap the yellow banner. No camera access needed here."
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
    /// Subtle heading over an independent Life arrival in the thread.
    public static let fromLife: String = "From Life"
    /// Quietly hides an independent From Life appearance while leaving the request open.
    public static let hideFromThread: String = "Hide from thread"
    /// Undo toast title after quietly hiding an independent From Life appearance.
    public static let hiddenFromThread: String = "Hidden from thread"
    /// Optional expanded detail on the quiet dismissal Undo toast.
    public static let hiddenFromThreadDetail: String = "Still open if you ask Life or open its link."
    /// Opens the full request page from an inline thread draft.
    public static let viewRequest: String = "View request"
    /// Expands a clipped long draft in place before showing send controls.
    public static let showFullDraft: String = "Show full draft"
    /// Expands a clipped long non-draft request in place before showing action controls.
    public static let showDetails: String = "Show details"
    /// A draft that replaced an older one.
    public static let replacesOlderDraft: String = "Replaces an older draft"
    /// A send its network didn't confirm: inspect only, never a second Send.
    public static func mayHaveGoneLine(_ network: String) -> String {
        "It may have gone. \(network) didn’t confirm it."
    }
    /// ••• under a draft, for VoiceOver.
    public static let moreAnswers: String = "More answers"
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
    /// The row every voice to name folds into.
    public static func nameVoices(_ count: Int) -> String { count == 1 ? "Name one voice" : "Name \(count) voices" }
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
    /// Message action: copy.
    public static let copyTheMessage: String = "Copy the message"
    /// Message action: copy one or more images.
    public static func copyImages(_ count: Int) -> String { count > 1 ? "Copy images" : "Copy image" }
    /// Message action: reply.
    public static let reply: String = "Reply"
    /// Message action: forward.
    public static let forward: String = "Forward"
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
    /// Reconnect a signed-out messaging bridge from this phone.
    public static let reconnect: String = "Reconnect"
    /// Open a sign-in already waiting for confirmation.
    public static let showSignInPIN: String = "Show PIN"
    /// A sign-in fix card's pill: reconnect that network from this phone.
    public static func signInHere(_ device: String) -> String { "Sign in on this \(device)" }
    /// An event card's pill while no calendar is set for it.
    public static let chooseCalendar: String = "Choose calendar"
    public static let runFromPhone = "Run this from Life on your phone."
    public static let unlockFromPhone = "Unlock it from Life on your phone."
    /// Under a card's Unlock on a phone that doesn't keep the computer's password.
    public static let setUpUnlock = "Set up Unlock on this iPhone first. You type your computer’s password once."
    /// Continue a multi-step flow.
    public static let continueAction: String = "Continue"
    /// Attachment source: Photos library.
    public static let photos: String = "Photos"
    /// Dictation status while speech turns into words.
    public static let writing: String = "Transcribing…"
    /// Decrements a stepper or collapses extra options.
    public static let less: String = "Less"
    /// Increments a stepper or reveals extra options.
    public static let more: String = "More"
    /// Attribution label for what the owner said.
    public static let youSaid: String = "You said"
    /// Title of the Voices list page.
    public static let voices: String = "Voices"
    /// Accessibility label while an inline voice clip is loading.
    public static func loadingVoice(_ title: String) -> String { "Loading \(title)" }
    /// Accessibility label when an inline voice clip failed to load.
    public static func couldntLoadVoice(_ title: String) -> String { "Couldn’t load \(title)" }
    /// Compact ask composer placeholder at accessibility Dynamic Type sizes.
    public static let askLifeShort: String = "Ask Life…"
    /// Copy button label for a fix card’s code tile.
    public static func copyCode(_ label: String?) -> String { "Copy \(label ?? "code")" }
    /// Shown-handoff captions keyed by the server’s `desktopSurface`.
    public static let handoffShownMenuBar: String = "Open Life in your computer’s menu bar to finish."
    public static let handoffShownTray: String = "Open Life in your computer’s tray to finish."
    public static let handoffShownComputer: String = "Open Life on your computer to finish."
    /// Pending-handoff captions keyed by the server’s `desktopSurface`.
    public static let handoffPendingMenuBar: String =
        "Life puts this in its menu bar as soon as your computer answers."
    public static let handoffPendingTray: String = "Life puts this in its tray as soon as your computer answers."
    public static let handoffPendingComputer: String = "Life shows this as soon as your computer answers."
    /// VoiceOver labels for the desktop handoff surface preview.
    public static func inMenuBarOnComputer(_ title: String) -> String {
        "In Life’s menu bar on your computer: \(title)"
    }
    public static func inTrayOnComputer(_ title: String) -> String {
        "In Life’s tray on your computer: \(title)"
    }
    /// Row long-press menu action that copies the row’s title.
    public static let copyTitle: String = "Copy title"
    /// Folds a list back to its first rows.
    public static let showLess: String = "Show less"
    /// Remaining row count inside the "Show 10 more" pill.
    public static func moreLeft(_ count: Int) -> String { "\(count) left" }
    /// Expanded offline toast reassurance for queued answers (SHARED-RULES §5).
    public static let offlineChangedNote: String = "If anything changed, Life shows it again before closing it."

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
