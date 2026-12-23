import LifeWire
import LifeUI
import SwiftUI

/// A draft's quick edits (the card's `edits`): up to three chips, muted, at their row's trailing edge. Its frame is the
/// capsules', not their tap areas, so the space around it is the space he sees.
struct EditChips: View {
    let edits: [String]
    /// The chip just tapped: it shows a spinner while Life changes the draft.
    var busy: String?
    /// Beside other words on one line: chips too long for it scroll sideways, never a second line.
    var isOneLine = false
    var pick: (String) -> Void = { _ in }
    @Environment(\.dynamicTypeSize) private var size

    /// A tap area's margin past its capsule, on each side: none at accessibility sizes, where the capsule fills it.
    private var margin: CGFloat { size.isAccessibilitySize ? 0 : (Metrics.tapTarget - Metrics.chip) / 2 }

    var body: some View {
        if isOneLine {
            ScrollView(.horizontal) { HStack(spacing: Metrics.Spacing.s) { chips } }
                .scrollIndicators(.hidden)
                .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                .defaultScrollAnchor(.trailing, for: .alignment)
                .frame(height: Metrics.tapTarget)
        } else {
            // A chip is never broken: at large text sizes whole chips wrap to the next line, 8 pt under the last.
            RightFlow(spacing: Metrics.Spacing.s, lineSpacing: Metrics.Spacing.s - 2 * margin) { chips }
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.vertical, -margin)
        }
    }

    private var chips: some View {
        ForEach(edits.prefix(3), id: \.self) { edit in
            QuietChip(edit, isMuted: true, isBusy: edit == busy) { pick(edit) }.fixedSize()
        }
    }
}
