import LifeWire

/// Where unlocking his computer from this iPhone stands.
public enum UnlockState: Hashable, Sendable {
    /// Nothing read yet, or Life couldn't read the switch.
    case unknown
    /// A computer that is unlocked only where it is: every Windows one.
    case atComputerOnly
    /// The old Unlock is still on the computer and has to be removed first.
    case oldUnlockThere
    case off
    case noFaceID
    /// Switched on, and this iPhone keeps no password: never typed here, or forgotten (`again` says why).
    case noPassword(again: UnlockMemory.Again?)
    case ready(isUntried: Bool, isOpen: Bool)

    /// From what Life read and what this iPhone holds (pure).
    public static func of(_ view: SettingsView?, memory: UnlockMemory, hasFaceID: Bool) -> UnlockState {
        guard let view else { return .unknown }
        guard let host = view.hostUnlock else { return .atComputerOnly }
        guard let setting = view.setting(SettingsMap.unlockFromPhone), !setting.isUnavailable else { return .unknown }
        if view.macStep("unlock") != nil { return .oldUnlockThere }
        guard hasFaceID else { return .noFaceID }
        guard setting.value.isOn else { return .off }
        guard memory.hasPassword else { return .noPassword(again: memory.again) }
        return .ready(isUntried: memory.isUntried, isOpen: host.isLocked == false)
    }

    public var isReady: Bool {
        if case .ready = self { true } else { false }
    }

    /// Ready and the computer not read as open: a tap unlocks now.
    public var canUnlockNow: Bool {
        if case .ready(_, isOpen: false) = self { true } else { false }
    }

    /// Under the Unlock key.
    public var note: String? {
        switch self {
        case .unknown: "Unknown"
        case .atComputerOnly: "Only at the computer"
        case .oldUnlockThere: "Finish setup"
        case .off, .noPassword(again: nil): "Tap to turn on"
        case .noPassword: "Type it again"
        case .noFaceID: "Needs Face ID"
        case .ready(isUntried: true, _): "Not tried yet"
        case .ready(_, isOpen: true): "When locked"
        case .ready: nil
        }
    }

    /// A row's second line.
    public var summary: String {
        switch self {
        case .off, .noPassword(again: nil): "Not set up"
        case .ready(isUntried: false, _): "With Face ID"
        default: note ?? ""
        }
    }
}

extension MacStep {
    /// Unlock's step only takes away what is left of it on the computer: nothing to set up.
    public var removesUnlock: Bool { id == "unlock" }
}
