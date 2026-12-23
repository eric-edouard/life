import LifeWire

/// Where unlocking his computer from this iPhone stands: paused (23 Dec 2026), so nothing here sets it up or unlocks.
public enum UnlockState: Hashable, Sendable {
    /// Nothing read yet, or Life couldn't read the switch.
    case unknown
    /// A computer that is unlocked only where it is: every Windows one.
    case atComputerOnly
    /// `isOn`: his switch, which he can still turn off. `isOnComputer`: some of it is still there, for Computer setup to
    /// remove.
    case paused(isOn: Bool, isOnComputer: Bool)

    /// From what Life read (pure).
    public static func of(_ view: SettingsView?) -> UnlockState {
        guard let view else { return .unknown }
        guard view.hostUnlock != nil else { return .atComputerOnly }
        guard let setting = view.setting(SettingsMap.unlockFromPhone), !setting.isUnavailable else { return .unknown }
        return .paused(isOn: setting.value.isOn, isOnComputer: view.macStep("unlock") != nil)
    }

    /// Under Unlock, and in a row's second line.
    public var word: String {
        switch self {
        case .unknown: "Unknown"
        case .atComputerOnly: "Only at the computer"
        case .paused: "Paused"
        }
    }
}

extension MacStep {
    /// Unlock's step only takes away what is left of it on the computer: nothing to set up.
    public var removesUnlock: Bool { id == "unlock" }
}
