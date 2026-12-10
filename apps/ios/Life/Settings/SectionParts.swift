import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

// What a section's page shows beside its settings, from the same `read_settings` (and Agents' `read_registered_agents`):
// Appearance's Text and spacing, Profile's editors and Agents' list before them; Devices and pairing's paired apps and
// Agents' repos after. Their words are Gemini's (owner, 9 Dec 2026); a section's own words stay Life's.

/// The parts of section `id` drawn before (`isBefore`) or after its settings.

/// A section's Mac steps, each with its status as Life reads it: done calm, waiting subtle, needed or broken in `flag`
/// with "On your Mac", which opens it there.

/// A part's heading and its rows, or its empty line.
struct Part<Content: View>: View {
    let title: String
    var empty: String?
    var caption: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Caps(title).accessibilityAddTraits(.isHeader)
            if let empty {
                Text(empty).font(.line).foregroundStyle(Palette.muted)
            } else {
                content.padding(.horizontal, -Metrics.gutter)
            }
            if let caption { Text(caption).font(.line).foregroundStyle(Palette.muted) }
        }
    }
}

/// His paired apps, each revoked after "Are you sure?".

/// The repos his agents may post to, read-only: changed in his Mac's terminal.

/// His registered agents, each opening its page; read when the page opens.

/// Profile's editors, each pushing its page, from his directory as `read_settings` gives it.
