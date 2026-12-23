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
    /// The computer has this iPhone's new key and waits for its password; its prompt shows the same code.
    /// `stillUnlocks`: it trusts an earlier key of this iPhone until then.
    case approveOnComputer(code: String, stillUnlocks: Bool = false)
    /// The computer trusts a key that isn't this iPhone's.
    case otherKey
    case ready
    /// Life unlocks no computer for now; `isOn`: his switch, which he can still turn off. `isOnComputer`: some of
    /// it is still there, for Computer setup to remove.
    case paused(isOn: Bool, isOnComputer: Bool)

    /// Where it stands, from what Life read and the codes of the keys this iPhone keeps (pure).
    public static func of(_ view: SettingsView?, myCodes: [String], hasFaceID: Bool) -> UnlockState {
        guard let view else { return .unknown }
        guard let held = view.hostUnlock else { return .atComputerOnly }
        guard let isOn = view.setting(SettingsMap.unlockFromPhone), !isOn.isUnavailable else { return .unknown }
        guard hasFaceID else { return .noFaceID }
        guard isOn.value.isOn else { return .off }
        let sent = held.pendingCode.flatMap { myCodes.contains($0) ? $0 : nil }
        let canUnlock = held.isInstalled && held.trustedCode.map(myCodes.contains) == true
        // The computer keeps a key it agreed to as the last one sent.
        if let sent, sent != held.trustedCode { return .approveOnComputer(code: sent, stillUnlocks: canUnlock) }
        // His password was typed and the parts go in one by one: the key is trusted a moment before the rest is there.
        if let sent, held.isAskingPassword == true, !held.isInstalled { return .approveOnComputer(code: sent) }
        if held.hasRule && !held.isInstalled { return .broken(code: sent) }
        if canUnlock { return .ready }
        return held.trustedCode == nil ? .sendKey : .otherKey
    }

    /// Where it stands while Unlock is paused: only what was never unlocked from here, or isn't known, keeps its words.
    public func paused(isOn: Bool, isOnComputer: Bool) -> UnlockState {
        switch self {
        case .unknown, .atComputerOnly: self
        default: .paused(isOn: isOn, isOnComputer: isOnComputer)
        }
    }

    public enum Tap: Hashable, Sendable {
        /// Face ID, at once.
        case unlock
        /// The one sheet that says where it stands, and turns it on, finishes it or repairs it.
        case openSheet
    }

    /// What a tap on Unlock does. There is always one: the key never leaves the page (the owner, 23 Dec 2026).
    public func tap(isLocked: Bool) -> Tap { canUnlock && isLocked ? .unlock : .openSheet }

    /// Whether Face ID opens the computer once it is locked.
    private var canUnlock: Bool {
        switch self {
        case .ready, .approveOnComputer(_, stillUnlocks: true): true
        default: false
        }
    }

    /// Whether he may start over with a new key: it works, or waits at the computer.
    public var offersSetUpAgain: Bool {
        switch self {
        case .ready, .approveOnComputer: true
        default: false
        }
    }

    /// What his tap does, the computer read once more when an old read alone says there is nothing to unlock.
    @preconcurrency @MainActor
    public static func freshTap(
        now: @MainActor () -> (state: UnlockState, isLocked: Bool), reread: @MainActor () async -> Void
    ) async -> Tap {
        if now().state.canUnlock, !now().isLocked { await reread() }
        return now().state.tap(isLocked: now().isLocked)
    }

    /// Under Unlock: why it isn't Face ID right now; nil only when it is.
    public func note(isLocked: Bool) -> String? {
        if tap(isLocked: isLocked) == .unlock { return nil }
        return switch self {
        case .ready: "When locked"
        case .off: "Tap to turn on"
        case .sendKey, .broken: "Didn’t finish"
        case .approveOnComputer: "Finish at your computer"
        case .otherKey: "Set up again"
        case .noFaceID: "Needs Face ID"
        case .atComputerOnly: "Only at the computer"
        case .unknown: "Unknown"
        case .paused: "Paused"
        }
    }

    /// How full the key is: turned on, then the computer has this iPhone's key, then Face ID opens it. Empty while
    /// there is nothing to unlock.
    public func progress(isLocked: Bool) -> Double {
        if tap(isLocked: isLocked) == .unlock { return 1 }
        return switch self {
        case .sendKey, .broken: 0.3
        case .approveOnComputer, .otherKey: 0.55
        case .unknown, .atComputerOnly, .noFaceID, .off, .ready, .paused: 0
        }
    }

    /// The short code of the key the computer has and doesn't trust yet; its password prompt shows the same.
    public var waitingCode: String? {
        switch self {
        case .approveOnComputer(let code, _): code
        case .broken(let code): code
        default: nil
        }
    }

    /// Setup stopped half way, and his tap goes on from there.
    public var isUnfinished: Bool {
        switch self {
        case .sendKey, .broken: true
        default: false
        }
    }

    /// No tap makes this iPhone unlock it.
    public var isImpossible: Bool { self == .noFaceID || self == .atComputerOnly }

    /// The sheet's steps before the computer's window opens; `failure`: why his tap just stopped.
    public func setupLines(failure: String?) -> [FinishLine] {
        guard !steps.isEmpty else { return [] }
        let hasKey = !steps.contains(.sendKey) && self != .off
        let stopped = FinishLine.Mark.failed
        return [
            hasKey
                ? FinishLine("This iPhone made its key", .done)
                : FinishLine("This iPhone makes its key", failure == nil ? .now : stopped, note: failure),
            hasKey
                ? FinishLine("Press the button at your computer", failure == nil ? .now : stopped, note: failure)
                : FinishLine("Press the button at your computer", .next),
            FinishLine("See the same number, enter your password", .next),
        ]
    }

    public enum Step: Hashable, Sendable {
        case turnOn, sendKey, openOnComputer

        /// Which step stopped, before Life's reason.
        public var failed: String {
            switch self {
            case .turnOn: "It couldn’t be turned on."
            case .sendKey: "This iPhone’s key couldn’t be set up."
            case .openOnComputer: "It didn’t open on your computer."
            }
        }
    }

    /// What the sheet's one button still has to do, in order. After a failure it is asked again, so it goes on from
    /// there. Once on, what is missing is judged again: a key that still works is left alone (`UnlockSetUp`).
    public var steps: [Step] {
        switch self {
        case .off: [.turnOn]
        case .sendKey, .otherKey, .broken(code: nil): [.sendKey, .openOnComputer]
        case .approveOnComputer, .broken: [.openOnComputer]
        case .unknown, .atComputerOnly, .noFaceID, .ready, .paused: []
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
        case .paused: "Paused"
        case .approveOnComputer: "Finish at your computer"
        }
    }
}
