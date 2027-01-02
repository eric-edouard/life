import LifeWire

/// Where unlocking his computer from this iPhone stands.
public enum UnlockState: Hashable, Sendable {
    /// Nothing read yet, or Life couldn't read the switch.
    case unknown
    /// A computer that is unlocked only where it is: every Windows one.
    case atComputerOnly
    case off
    case noBiometry
    /// Switched on, and this iPhone keeps no password: never typed here, or forgotten (`again` says why).
    case noPassword(again: UnlockMemory.Again?)
    case ready(isUntried: Bool, isOpen: Bool)

    /// Setting key for Unlock from iPhone (`SettingsMap.unlockFromPhone`).
    public static let settingKey = "host.unlockFromPhone"

    /// From what Life read and what this iPhone holds (pure). `isSwitchConfirmed` holds true only while a just-saved
    /// password awaits its first fresh post-save settings read.
    public static func of(
        _ view: SettingsView?, memory: UnlockMemory, hasBiometry: Bool, isSwitchConfirmed: Bool = false
    ) -> UnlockState {
        guard let view else { return .unknown }
        guard let host = view.hostUnlock else { return .atComputerOnly }
        guard let setting = view.setting(Self.settingKey), !setting.isUnavailable else { return .unknown }
        guard hasBiometry else { return .noBiometry }
        guard setting.value.isOn || isSwitchConfirmed else { return .off }
        guard memory.hasPassword else { return .noPassword(again: memory.again) }
        return .ready(isUntried: memory.isUntried, isOpen: host.isLocked == false)
    }

    public var isReady: Bool {
        if case .ready = self { true } else { false }
    }

    /// Only his computer's password is missing, which he can type here.
    public var needsPassword: Bool {
        switch self {
        case .off, .noPassword: true
        default: false
        }
    }

    public var isOpen: Bool {
        if case .ready(_, isOpen: true) = self { true } else { false }
    }

    public var isUntried: Bool {
        if case .ready(isUntried: true, _) = self { true } else { false }
    }

    /// Ready and the computer not read as open: a tap unlocks now.
    public var canUnlockNow: Bool {
        if case .ready(_, isOpen: false) = self { true } else { false }
    }

    /// Label under the Unlock key.
    public var keyTitle: String {
        switch self {
        case .ready(_, isOpen: true): "Your computer is unlocked"
        case .ready(_, isOpen: false): "Unlock your computer"
        default: "Unlock"
        }
    }

    /// Under the Unlock key.
    public var note: String? {
        switch self {
        case .unknown: "Unknown"
        case .atComputerOnly: "Only at the computer"
        case .off, .noPassword(again: nil): "Tap to turn on"
        case .noPassword: "Type it again"
        case .noBiometry: "Needs \(PhoneBiometry.current.name)"
        case .ready: nil
        }
    }

    /// Why a tap can't unlock now, as a sentence under the button that was tapped.
    public var whyNot: String {
        switch self {
        case .unknown: "Your computer didn’t answer. Try again."
        case .atComputerOnly: "This computer can only be unlocked where it is."
        case .off, .noPassword: "This iPhone doesn’t have your computer’s password yet. Tap Unlock to type it."
        case .noBiometry: PhoneBiometry.current.help
        case .ready: "Still unlocking…"
        }
    }

    /// A row's second line.
    public var summary: String {
        switch self {
        case .off, .noPassword(again: nil): "Not set up"
        case .ready(_, isOpen: true): "Your computer is unlocked"
        case .ready(_, isOpen: false): "With \(PhoneBiometry.current.name)"
        default: note ?? ""
        }
    }
}
