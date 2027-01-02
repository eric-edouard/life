import LifeOnboarding
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Optional step of setup, right after Recording privacy: where his passwords are now (his pick of 30 Dec 2026).
struct DayLoginsPage: View {
    let isLit: Bool
    let hasImports: Bool
    let leave: (DayLeave) -> Void
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    /// His computer keeps copies, as a phone before this one left them.
    @State private var hasComputerCopies = false

    var body: some View {
        let hasLogins = isLit || hasImports
        DayPage(
            title: hasLogins ? "Your logins are ready" : "Where are your passwords?",
            lead: hasLogins
                ? "Life asks before it signs in."
                : "Life saves a copy on this \(DestinationCopy.device). You choose when it signs in."
        ) {
            if hasLogins {
                Glyph(.key, size: 44).foregroundStyle(Palette.ok).accessibilityHidden(true)
            } else {
                LoginSourceRows()
            }
        } foot: {
            if hasLogins {
                DayButton(title: "Next") { leave(.next) }
            } else {
                if hasComputerCopies {
                    DayButton(title: "Sync from your computer") { door.open(.vault(.vaultSync), zoom: .system) }
                }
                DayQuiet(title: "Not now") { leave(.later) }
            }
        }
        .task(id: life.pairedTarget) { await readComputerCopies() }
    }

    /// Only a count of sealed records: no key, no Face ID. Out of reach, the import apps stand alone.
    private func readComputerCopies() async {
        hasComputerCopies = false
        guard let target = life.pairedTarget else { return }
        do {
            hasComputerCopies = try await life.api.readVaultItems(for: target)?.records.isEmpty == false
        } catch {
            hasComputerCopies = false
        }
    }
}
