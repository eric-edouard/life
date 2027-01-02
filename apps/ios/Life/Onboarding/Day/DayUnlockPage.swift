import LifeOnboarding
import LifeUI
import LifeWire
import SwiftUI

/// Setup on a phone that doesn't keep the computer's password, where he uses Unlock: it never leaves the phone it was
/// typed on, so a new one asks for it here rather than at the first locked computer.
struct DayUnlockPage: View {
    @Environment(VaultStore.self) private var vault
    let isLit: Bool
    let setUp: @MainActor () async -> Bool
    let leave: (DayLeave) -> Void

    var body: some View {
        DayPage(
            title: isLit ? "This iPhone has the key" : "Unlock your computer\nfrom this iPhone",
            lead: isLit
                ? "When your computer is locked, tap Unlock."
                : "Type its password once.\nIt stays on this iPhone."
        ) {
            UnlockKeyPicture(
                usesTouchID: vault.status?.biometry.sensor == .touch, teeth: isLit ? UnlockKeyPicture.longest : 0,
                isKept: isLit)
        } foot: {
            if isLit {
                DayButton(title: "Next") { leave(.next) }
            } else {
                DayButton(title: "Set up Unlock", act: askForPassword)
                DayQuiet(title: "Not now") { leave(.later) }
            }
        }
    }

    private func askForPassword() { Task { _ = await setUp() } }
}
