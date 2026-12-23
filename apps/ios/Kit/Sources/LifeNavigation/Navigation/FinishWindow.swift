/// What the computer runs, when it said so.
public enum ComputerSystem: Hashable, Sendable, CaseIterable { case mac, windows, unknown }

/// The Life window that opens at the computer, in that computer's own words: what he looks for there. The Mac app shows
/// it, or on Windows the setup page in his browser; both are held to it by `scripts/gates/finish-window.test.ts`.
public struct FinishWindow: Hashable, Sendable {
    public let title: String
    public let button: String
    /// The browser tab it opens in, on Windows.
    public var tab: String?

    /// Nil where none opens for `step`.
    static func of(_ step: FinishStep, isRepair: Bool, on system: ComputerSystem) -> FinishWindow? {
        system == .windows ? onWindows(step, isRepair: isRepair) : onMac(step, isRepair: isRepair)
    }

    private static func onMac(_ step: FinishStep, isRepair: Bool) -> FinishWindow {
        switch step {
        case .unlock:
            FinishWindow(title: "Let your iPhone unlock this computer?", button: "Let my iPhone unlock this computer")
        case .neverSleep: FinishWindow(title: "Keep your computer always on?", button: "Keep it always on")
        case .backup where isRepair: FinishWindow(title: "Life already keeps a copy", button: "Continue")
        case .backup: FinishWindow(title: "Where should Life keep a copy?", button: "Back up here")
        case .screen: FinishWindow(title: "Let your computer reach you", button: "Turn it on")
        }
    }

    /// Windows asks for nothing to stay awake or to show its screen, and has no Unlock: only a backup waits there.
    private static func onWindows(_ step: FinishStep, isRepair: Bool) -> FinishWindow? {
        guard step == .backup else { return nil }
        let tab = "Set up Life"
        return isRepair
            ? FinishWindow(title: "Life already keeps a copy", button: "Continue", tab: tab)
            : FinishWindow(title: "Where should Life keep a copy?", button: "Back up here", tab: tab)
    }
}
