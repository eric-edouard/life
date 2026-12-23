import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Unlock from iPhone, while his switch is on: this iPhone's key sent, his Mac's approval awaited (its admin prompt
/// shows the same code), a loud mismatch when the Mac trusts another key, and Unlock now while the Mac is locked.
struct HostUnlockRows: View {
    let unlock: SettingsView.HostUnlock
    @Environment(LifeStore.self) private var life
    @State private var isBusy = false
    @State private var failure: String?
    @State private var myCode = UnlockKey.kept().map { HostUnlock.shortCodeOf(UnlockKey.publicKeyOf($0)) }

    var body: some View {
        Part(title: "Unlock from iPhone") {
            RowGroup { rows }
        }
        .disabled(life.isOutOfReach || isBusy)
        if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
    }

    @ViewBuilder private var rows: some View {
        switch Self.stateOf(unlock, myCode: myCode, hasEnclave: UnlockKey.isAvailable) {
        case .noEnclave:
            Row(title: "Needs an iPhone with Face ID", detail: nil) { EmptyView() }
        case .broken:
            Row(title: "Needs a fix on your computer", detail: "Open Life on your computer to repair it") {
                EmptyView()
            }
            .foregroundStyle(Palette.flag)
        case .sendKey:
            Row(title: "Use this iPhone", detail: "Then approve it on your computer") {
                RowButton(title: "Set up", isBusy: isBusy) { run { await life.sendUnlockKey() } }
                    .accessibilityIdentifier("host.unlock.setUp")
            }
        case .approveOnMac(let code):
            Row(title: "Approve on your computer", detail: "Its password prompt shows \(code). Check it matches.") {
                EmptyView()
            }
        case .otherKey:
            Row(title: "Your computer trusts another key", detail: "Not this iPhone’s. Set up again if it should be.") {
                RowButton(title: "Set up", isBusy: isBusy) { run { await life.sendUnlockKey() } }
                    .accessibilityIdentifier("host.unlock.setUp")
            }
            .foregroundStyle(Palette.flag)
        case .ready(let isLocked):
            Row(title: "Unlock now", detail: isLocked ? "Your computer is locked" : "Your computer is unlocked") {
                RowButton(title: "Unlock", isBusy: isBusy) { run { await life.unlockHost() } }
                    .disabled(!isLocked)
                    .accessibilityIdentifier("host.unlock.now")
            }
        }
    }

    private func run(_ act: @escaping () async -> String?) {
        (isBusy, failure) = (true, nil)
        Task {
            failure = await act()
            myCode = UnlockKey.kept().map { HostUnlock.shortCodeOf(UnlockKey.publicKeyOf($0)) }
            isBusy = false
        }
    }

    enum State: Equatable {
        case noEnclave, broken, sendKey, approveOnMac(String), otherKey, ready(isLocked: Bool)
    }

    /// What the rows show, from what the Mac holds and this iPhone's own key's code (pure).
    static func stateOf(_ u: SettingsView.HostUnlock, myCode: String?, hasEnclave: Bool) -> State {
        guard hasEnclave else { return .noEnclave }
        if u.hasRule && !u.isInstalled { return .broken }
        guard let myCode else { return u.trustedCode == nil ? .sendKey : .otherKey }
        if u.isInstalled, u.trustedCode == myCode { return .ready(isLocked: u.isLocked) }
        if u.pendingCode == myCode { return .approveOnMac(myCode) }
        return u.trustedCode == nil ? .sendKey : .otherKey
    }
}
