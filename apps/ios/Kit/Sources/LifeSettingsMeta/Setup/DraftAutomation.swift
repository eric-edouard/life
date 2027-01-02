import LifeNavigation
import LifeWire

extension ComputerStepStage {
    /// The computer's step that opens macOS's Automation settings. No setup read lists it, so nothing here ever says done.
    public static let automation = "permission:automation"

    /// From a draft macOS refused to send through `target` (pure). Only his next Send can tell whether Life may use it.
    /// - Parameter hasOpened: this page opened the settings there.
    public static func allowing(
        _ target: AnswerResult.AutomationTarget, view: SettingsView?, hasOpened: Bool, isOutOfReach: Bool
    ) -> Self {
        let isLocked = view?.hostUnlock.map { $0.isLocked != false } == true
        let state: FinishStage.State = isOutOfReach ? .noAnswer : !hasOpened ? .ask : isLocked ? .locked : .open
        let title =
            switch state {
            case .noAnswer: "No answer"
            case .locked: "Unlock your computer there"
            case .open: "Finish at your computer"
            case .ask, .done, .unknown, .leftOff: "Allow Life to use \(target.appName)"
            }
        let lead =
            switch state {
            case .noAnswer: "Your computer may be asleep or offline. Wake it there, then try again."
            case .locked: "It is waiting behind the lock."
            case .open: "Automation is open there. Another window may cover it."
            case .ask, .done, .unknown, .leftOff: "Your computer didn’t let Life send through \(target.appName)."
            }
        let note: String? =
            switch state {
            case .locked: "After you unlock it"
            case .open: "Life can’t tell from here when it’s done"
            case .ask, .noAnswer, .done, .unknown, .leftOff: nil
            }
        return ComputerStepStage(
            state: state, title: title, lead: lead,
            lines: [
                FinishLine(
                    hasOpened ? "This iPhone asked your computer" : "This iPhone asks your computer",
                    hasOpened ? .done : state == .ask ? .now : .next),
                FinishLine(
                    "In Automation, turn on \(target.appName) under Life", state == .open ? .now : .next, note: note),
                FinishLine("Tap Try again on your message", .next),
            ],
            back: "Back to your message")
    }
}
