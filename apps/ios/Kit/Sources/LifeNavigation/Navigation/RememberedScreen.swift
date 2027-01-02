import LifeWire

/// Remember the screen as one line: what it read today, or the one thing it needs. The computer's own overview says the
/// same (`overview-controls.ts`).
public struct RememberedScreen: Equatable, Sendable {
    public let isOn: Bool
    /// On, and reading nothing until macOS allows the screen, or Windows can read its text.
    public let needsHim: Bool
    /// That is open at the computer now.
    public let isWaiting: Bool
    private let windows: Int?
    private let system: ComputerSystem

    /// `windows`: how many it read today; nil before any read.
    public init(_ view: SettingsView?, windows: Int?, system: ComputerSystem = .unknown) {
        isOn = view?.setting(SettingsMap.remembersScreen)?.value.isOn == true
        let step = view?.macStep("computer_screen")?.status
        needsHim = isOn && step?.needsHim == true
        isWaiting = isOn && step == .waiting
        (self.windows, self.system) = (windows, system)
    }

    /// What its button does about what it needs.
    public var fix: String { system == .windows ? "Add" : "Allow" }

    public var line: String? {
        if !isOn { return "Find anything you saw on it" }
        if isWaiting { return "Waiting for your computer" }
        if needsHim { return system == .windows ? "Needs text reading" : "Needs Screen Recording" }
        return windows.map { $0 == 0 ? "Nothing yet today" : "\(ScreenToday.windows($0)) today" }
    }
}
