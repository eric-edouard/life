import LifeWire

/// What the computer runs, when it said so.
public enum ComputerSystem: Hashable, Sendable, CaseIterable { case mac, windows, unknown }

/// What his screen is for, in the order the Mac asks: its window is about the first one that is on and not allowed yet,
/// else the first one of all.
public enum ScreenUse: Hashable, Sendable, CaseIterable {
    case find, calls, phone

    init(_ view: SettingsView?) {
        let settings = zip(
            Self.allCases, [SettingsMap.remembersScreen, "voice.listensToCalls", SettingsMap.screenOnPhone])
        self = settings.first { view?.setting($0.1)?.value.isOn == true }?.0 ?? .find
    }
}

/// The Life window that opens at the computer, in that computer's own words: what he looks for there. The Mac app shows
/// it, or on Windows the setup page in his browser; both are held to it by `scripts/gates/finish-window.test.ts`.
public struct FinishWindow: Hashable, Sendable {
    public let title: String
    public let button: String
    /// The browser tab it opens in, on Windows.
    public var tab: String?

    /// Nil where none opens for `step`.
    static func of(_ step: FinishStep, isRepair: Bool, use: ScreenUse, on system: ComputerSystem) -> FinishWindow? {
        system == .windows ? onWindows(step, isRepair: isRepair) : onMac(step, isRepair: isRepair, use: use)
    }

    private static func onMac(_ step: FinishStep, isRepair: Bool, use: ScreenUse) -> FinishWindow {
        switch step {
        case .neverSleep: FinishWindow(title: "Keep your computer always on?", button: "Keep it always on")
        case .backup where isRepair: FinishWindow(title: "Life already keeps a copy", button: "Continue")
        case .backup: FinishWindow(title: "Where should Life keep a copy?", button: "Back up here")
        case .screen where use == .find: FinishWindow(title: "Find anything you saw", button: "Turn it on")
        case .screen where use == .calls: FinishWindow(title: "Remember your calls", button: "Turn it on")
        case .screen: FinishWindow(title: "Use this computer from your phone", button: "Turn it on")
        }
    }

    /// Windows asks for nothing to stay awake or to show its screen: only a backup waits there.
    private static func onWindows(_ step: FinishStep, isRepair: Bool) -> FinishWindow? {
        guard step == .backup else { return nil }
        let tab = "Set up Life"
        return isRepair
            ? FinishWindow(title: "Life already keeps a copy", button: "Continue", tab: tab)
            : FinishWindow(title: "Where should Life keep a copy?", button: "Back up here", tab: tab)
    }
}
