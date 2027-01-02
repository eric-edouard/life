import LifeWire

/// What the computer runs, when it said so.
public enum ComputerSystem: Hashable, Sendable, CaseIterable { case mac, windows, unknown }

/// What his screen is for, in the order the Mac asks: its window is about the first one that is on and not allowed yet,
/// else the first one of all.
public enum ScreenUse: Hashable, Sendable, CaseIterable {
    case find, phone

    init(_ view: SettingsView?) {
        let settings = zip(
            Self.allCases, [SettingsMap.remembersScreen, SettingsMap.screenOnPhone])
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
        system == .windows ? onWindows(step, isRepair: isRepair, use: use) : onMac(step, isRepair: isRepair, use: use)
    }

    private static func onMac(_ step: FinishStep, isRepair: Bool, use: ScreenUse) -> FinishWindow {
        switch step {
        case .neverSleep: FinishWindow(title: "When should your computer stay awake?", button: "Save")
        case .backup where isRepair: FinishWindow(title: "Backup is configured", button: "Continue")
        case .backup: FinishWindow(title: "Where should Life keep a copy?", button: "Back up here")
        case .screen where use == .find: FinishWindow(title: "Find anything you saw", button: "Turn it on")
        case .screen: FinishWindow(title: "Use this computer from your phone", button: "Turn it on")
        }
    }

    /// Windows asks for nothing to stay awake or to show its screen: only a backup waits there, or the text reading that
    /// remembering the screen needs. Its page names the language ("Add French"), which the phone isn't told.
    private static func onWindows(_ step: FinishStep, isRepair: Bool, use: ScreenUse) -> FinishWindow? {
        let tab = "Set up Life"
        return switch step {
        case .backup where isRepair: FinishWindow(title: "Life already keeps a copy", button: "Continue", tab: tab)
        case .backup: FinishWindow(title: "Where should Life keep a copy?", button: "Back up here", tab: tab)
        case .screen where use == .find:
            FinishWindow(title: "Find anything you saw", button: "Add your language", tab: tab)
        case .screen, .neverSleep: nil
        }
    }
}
