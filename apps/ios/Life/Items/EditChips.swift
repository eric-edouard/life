import LifeWire
import LifeUI
import SwiftUI

/// A draft's quick edits (the card's `edits`): up to three chips under the draft, at its trailing edge, muted, then
/// `more` (the draft's own Change and Edit chips) in the same flow. A tapped edit's chip goes (`ItemRow`); the round
/// back arrow that would undo it needs the server (the lab's #1429). Its frame is the capsules', not their tap areas,
/// so the space around it is the space he sees.
struct EditChips<More: View>: View {
    let edits: [String]
    /// The chip just tapped: it shows a spinner while Life changes the draft.
    var busy: String?
    var pick: (String) -> Void = { _ in }
    @ViewBuilder var more: More
    @Environment(\.dynamicTypeSize) private var size

    /// A tap area's margin past its capsule, on each side: none at accessibility sizes, where the capsule fills it.
    private var margin: CGFloat { size.isAccessibilitySize ? 0 : (Metrics.tapTarget - Metrics.chip) / 2 }

    var body: some View {
        // A chip is never broken: at large text sizes whole chips wrap to the next line, 8 pt under the last.
        RightFlow(spacing: Metrics.Spacing.s, lineSpacing: Metrics.Spacing.s - 2 * margin) {
            ForEach(edits.prefix(3), id: \.self) { edit in
                QuietChip(edit, isMuted: true, isBusy: edit == busy) { pick(edit) }.fixedSize()
            }
            more
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.vertical, -margin)
    }
}
