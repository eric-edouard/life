import LifeWire

/// How far this iPhone is from unlocking his computer, and what a tap on Unlock does about it. No state sends him to
/// another page: Unlock is set up and used where it is.
public enum UnlockState: Hashable, Sendable {
    /// Nothing read yet, or Life couldn't read the switch.
    case unknown
    /// A computer that is unlocked only where it is: every Windows one.
    case atComputerOnly
    case noFaceID
    /// The switch is off.
    case off
    /// Half installed on the computer. `code`: this iPhone's key, when the computer already has it to install.
    case broken(code: String?)
    /// The switch is on, but the computer never got this iPhone's key.
    case sendKey
    /// The computer has this iPhone's key and waits for its password; its prompt shows the same code.
    case approveOnComputer(code: String)
    /// The computer trusts a key that isn't this iPhone's.
    case otherKey
    case ready

    /// Where it stands, from what Life read and this iPhone's own key's code (pure).
    public static func of(_ view: SettingsView?, myCode: String?, hasFaceID: Bool) -> UnlockState {
        guard let view else { return .unknown }
        guard let held = view.hostUnlock else { return .atComputerOnly }
        guard let isOn = view.setting(SettingsMap.unlockFromPhone), !isOn.isUnavailable else { return .unknown }
        guard hasFaceID else { return .noFaceID }
        guard isOn.value.isOn else { return .off }
        let isSent = myCode != nil && held.pendingCode == myCode
        let isTrusted = myCode != nil && held.trustedCode == myCode
        if held.hasRule && !held.isInstalled, isTrusted || !isSent { return .broken(code: isSent ? myCode : nil) }
        if held.isInstalled, isTrusted { return .ready }
        if isSent, let myCode { return .approveOnComputer(code: myCode) }
        return held.trustedCode == nil ? .sendKey : .otherKey
    }

    public enum Tap: Hashable, Sendable {
        /// Face ID, at once.
        case unlock
        /// The one sheet that turns it on, finishes it or repairs it.
        case setUp
    }

    /// What a tap on Unlock does; nil draws no key. Ready, it shows only while there is something to unlock.
    public func tap(isLocked: Bool) -> Tap? {
        switch self {
        case .ready: isLocked ? .unlock : nil
        case .off, .sendKey, .otherKey, .broken, .approveOnComputer: .setUp
        case .unknown, .atComputerOnly, .noFaceID: nil
        }
    }

    public enum Step: Hashable, Sendable {
        case turnOn, sendKey, openOnComputer

        /// Which step stopped, before Life's reason.
        public var failed: String {
            switch self {
            case .turnOn: "It couldn’t be turned on."
            case .sendKey: "Your computer didn’t get this iPhone’s key."
            case .openOnComputer: "It didn’t open on your computer."
            }
        }
    }

    /// What the sheet's one button still has to do, in order. After a failure it is asked again, so it goes on from
    /// there. Turning it on always sends a new key: that is his way out when Face ID changed.
    public var steps: [Step] {
        switch self {
        case .off: [.turnOn, .sendKey, .openOnComputer]
        case .sendKey, .otherKey, .broken(code: nil): [.sendKey, .openOnComputer]
        case .approveOnComputer, .broken: [.openOnComputer]
        case .unknown, .atComputerOnly, .noFaceID, .ready: []
        }
    }

    /// Where it stands, in a row's second line; nil once it works.
    public var word: String? {
        switch self {
        case .ready: nil
        case .unknown: "Unknown"
        case .atComputerOnly: "A Windows computer unlocks only at the computer"
        case .noFaceID: "Needs an iPhone with Face ID"
        case .off, .sendKey: "Not set up"
        case .otherKey: "Not set up for this iPhone"
        case .broken: "Needs a fix"
        case .approveOnComputer(let code): "Finish at your computer. Code \(code)"
        }
    }
}
