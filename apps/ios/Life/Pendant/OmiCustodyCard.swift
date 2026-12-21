import LifeUI
import SwiftUI

/// A vulnerable or unknown Omi may have no second copy even when the backlog is empty.
struct OmiCustodyCard: View {
    let isSaving: Bool

    var body: some View {
        DisclosureGroup {
            Text(
                "This Omi may erase audio as it sends it. Closing Life before your phone saves it can lose that audio, even with no backlog."
            )
            .font(.line).foregroundStyle(Palette.muted)
        } label: {
            Text(
                isSaving
                    ? "Keep Life open while saving earlier audio or receiving live audio."
                    : "Keep Life open while receiving live audio."
            )
            .font(.line).foregroundStyle(isSaving ? Palette.flag : Palette.muted)
            .frame(minHeight: Metrics.tapTarget)
        }
        .accessibilityIdentifier("pendant.card.omiCustody")
    }
}
