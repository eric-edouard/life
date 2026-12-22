import LifeWire

/// How far this iPhone is from unlocking his computer: its key sent, his approval on the computer awaited, a loud mismatch
/// when the computer trusts another key.
enum UnlockState: Equatable {
    case noEnclave, broken, sendKey, approveOnMac(String), otherKey, ready(isLocked: Bool)

    /// Where it stands, from what the Mac holds and this iPhone's own key's code (pure).
    static func of(_ u: SettingsView.HostUnlock, myCode: String?, hasEnclave: Bool) -> UnlockState {
        guard hasEnclave else { return .noEnclave }
        if u.hasRule && !u.isInstalled { return .broken }
        guard let myCode else { return u.trustedCode == nil ? .sendKey : .otherKey }
        if u.isInstalled, u.trustedCode == myCode { return .ready(isLocked: u.isLocked) }
        if u.pendingCode == myCode { return .approveOnMac(myCode) }
        return u.trustedCode == nil ? .sendKey : .otherKey
    }
}
