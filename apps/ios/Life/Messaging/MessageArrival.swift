import LifeUI
import SwiftUI

/// How another's message lands at a chat's foot: the mirror of his own send (`ChatPageSends.rises`). It grows from its
/// own side and settles down into place, while the room it needs opens and the messages above slide up.
struct MessageArrival: Transition {
    func body(content: Content, phase: TransitionPhase) -> some View {
        let isThere = phase.isIdentity
        OpeningRoom(share: isThere ? 1 : 0) {
            content
                .scaleEffect(isThere ? 1 : 0.8, anchor: .topLeading)
                .offset(y: isThere ? 0 : -Metrics.Spacing.l)
                .opacity(isThere ? 1 : 0)
        }
    }
}

/// Its content at its full size on the bottom of a room `share` as tall: the room opens, the content never reflows.
private struct OpeningRoom: Layout {
    var share: CGFloat
    var animatableData: CGFloat {
        get { share }
        set { share = newValue }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
        let whole = subviews.first?.sizeThatFits(proposal) ?? .zero
        return CGSize(width: whole.width, height: max(0, whole.height * share))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) {
        subviews.first?.place(
            at: CGPoint(x: bounds.minX, y: bounds.maxY), anchor: .bottomLeading,
            proposal: ProposedViewSize(width: bounds.width, height: nil))
    }
}
