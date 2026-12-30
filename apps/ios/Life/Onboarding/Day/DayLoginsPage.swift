import LifeOnboarding
import LifeUI
import LifeWire
import SwiftUI

/// Optional step of setup, right after Recording privacy: where his passwords are now (his pick of 30 Dec 2026).
struct DayLoginsPage: View {
    let isLit: Bool
    let hasImports: Bool
    let leave: (DayLeave) -> Void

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
                DayQuiet(title: "Not now") { leave(.later) }
            }
        }
    }
}
