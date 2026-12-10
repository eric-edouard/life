/// The accessibility identifiers the end-to-end tests find elements by (`LifeE2E`, which compiles this file too).
/// Screens use these constants and never write an identifier of their own; a screen that is redrawn keeps them.
/// Elements with a fixed label and no id of their own (the field "Ask Life or hold to talk", its "Send", the "Pendant"
/// button, "Pair Life") are found by that label.
enum AID {
    // The pairing turn (`PairingCard`)
    static let pairConfirm = "pair.confirm"
    static let pairDone = "pair.done"
    static let pairRetry = "pair.retry"
    static let pairCancel = "pair.cancel"

    // The Messaging tab (`MessagingTab`): its tab bar item, its chat list, each chat's row and a chat's page
    static let lifeTab = "life.tab"
    static let messagingTab = "messaging.tab"
    static let messagingList = "messaging.list"
    static let chatRow = "messaging.chat"
    static let chatPage = "messaging.chatPage"
    static let chatComposer = "messaging.chatComposer"
    /// Messaging's search answers, and each of them.
    static let chatSearch = "messaging.search"
    static let chatHit = "messaging.search.hit"

    // Settings (`SettingsScreen`): a section's row on the root, a setting's row, a Mac step's button, a paired app's
    // Revoke, the Instructions page's History and Add
    static func settingsSection(_ id: String) -> String { "settings.section.\(id)" }
    static func settingsRow(_ key: String) -> String { "settings.row.\(key)" }
    static func macStep(_ id: String) -> String { "settings.macStep.\(id)" }
    static func pairedAppRevoke(_ client: String) -> String { "settings.pairedApp.revoke.\(client)" }
    static let instructionsHistory = "settings.instructions.history"
    static let instructionsAdd = "settings.instructions.add"

    // The notices at the top of the thread (`Notices`)
    static let noticeOutOfReach = "notice.outOfReach"
    static let noticeBack = "notice.back"

    // One ask of the thread (`ItemRow`), by its ref; the row's value says whether it is settled or waits to go
    static func askRow(_ ref: String) -> String { "ask.row.\(ref)" }
    static func askAnswer(_ ref: String, _ option: String) -> String { "ask.answer.\(ref).\(option)" }
    static func askFailure(_ ref: String) -> String { "ask.failure.\(ref)" }
    static func askUndo(_ ref: String) -> String { "ask.undo.\(ref)" }
    static func askHandEdit(_ ref: String) -> String { "ask.handEdit.\(ref)" }
    static func askChange(_ ref: String) -> String { "ask.change.\(ref)" }
    static func matterHold(_ id: String) -> String { "matter.hold.\(id)" }
    // The folded voices row and its card (`VoicesRow`)
    static let voicesRow = "voices.row"
    static let peopleRow = "people.row"
    static func voicesAnswer(_ id: String) -> String { "voices.answer.\(id)" }
    static let voicesAnother = "voices.another"
    static let voicesUndo = "voices.undo"
    static func personPick(_ ref: String) -> String { "person.pick.\(ref)" }
    static func askRate(_ ref: String, _ mark: String) -> String { "ask.rate.\(ref).\(mark)" }

    // The onboarding's pills and buttons (`OnboardingView`), by their word
    static func onboarding(_ answer: String) -> String { "onboarding-\(answer)" }
}
