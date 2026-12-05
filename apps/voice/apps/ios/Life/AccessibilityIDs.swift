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

    // The notices at the top of the thread (`Notices`)
    static let noticeOutOfReach = "notice.outOfReach"
    static let noticeBack = "notice.back"

    // One ask of the thread (`ItemRow`), by its ref
    static func askRow(_ ref: String) -> String { "ask.row.\(ref)" }
    static func askAnswer(_ ref: String, _ option: String) -> String { "ask.answer.\(ref).\(option)" }
    static func askQueued(_ ref: String) -> String { "ask.queued.\(ref)" }
    static func askSettled(_ ref: String) -> String { "ask.settled.\(ref)" }
    static func askFailure(_ ref: String) -> String { "ask.failure.\(ref)" }
    static func askUndo(_ ref: String) -> String { "ask.undo.\(ref)" }
    static func askTell(_ ref: String) -> String { "ask.tell.\(ref)" }
    static func askHandEdit(_ ref: String) -> String { "ask.handEdit.\(ref)" }
    static func matterHold(_ id: String) -> String { "matter.hold.\(id)" }
    static let tellBar = "tell.bar"
    static let tellCancel = "tell.cancel"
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
