/// The Life window that opens at the computer, in the computer's own words: what he looks for there. The only words on
/// the phone that may name the Mac, since they are the Mac app's, word for word (`scripts/gates/finish-window.test.ts`).
public struct FinishWindow: Hashable, Sendable {
    public let title: String
    public let button: String

    static func of(_ step: FinishStep, isRepair: Bool) -> FinishWindow {
        switch step {
        case .unlock:
            FinishWindow(title: "Let your iPhone unlock this Mac?", button: "Let my iPhone unlock this Mac")
        case .neverSleep: FinishWindow(title: "Keep your Mac always on?", button: "Keep it always on")
        case .backup where isRepair: FinishWindow(title: "Life already keeps a copy", button: "Continue")
        case .backup: FinishWindow(title: "Where should Life keep a copy?", button: "Back up here")
        case .screen: FinishWindow(title: "Let your computer reach you", button: "Turn it on")
        }
    }
}
