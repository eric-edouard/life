import SwiftUI

/// Its content at its full size at one edge of a room `share` as tall: the room opens, the content never reflows.
struct OpeningRoom: Layout {
    var share: CGFloat
    var edge = VerticalEdge.bottom
    var animatableData: CGFloat {
        get { share }
        set { share = newValue }
    }

    /// How tall its content last was: gone from here at once, it still closes its room.
    func makeCache(subviews: Subviews) -> CGFloat { 0 }
    func updateCache(_ cache: inout CGFloat, subviews: Subviews) {}

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout CGFloat) -> CGSize {
        let whole = subviews.first?.sizeThatFits(proposal)
        if let whole { cache = whole.height }
        return CGSize(width: whole?.width ?? 0, height: max(0, cache * share))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout CGFloat) {
        subviews.first?.place(
            at: CGPoint(x: bounds.minX, y: edge == .top ? bounds.minY : bounds.maxY),
            anchor: edge == .top ? .topLeading : .bottomLeading,
            proposal: ProposedViewSize(width: bounds.width, height: nil))
    }
}

/// A stack whose last view left: it closes the room that view had, as `share` goes to 0. A removed view counts in no
/// layout, whatever its transition draws, so without this what rests on the stack jumps by it.
struct ClosingRoom: Layout {
    var share: CGFloat
    var animatableData: CGFloat {
        get { share }
        set { share = newValue }
    }

    /// How tall the stack last was with a view in it.
    func makeCache(subviews: Subviews) -> CGFloat { 0 }
    func updateCache(_ cache: inout CGFloat, subviews: Subviews) {}

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout CGFloat) -> CGSize {
        let size = subviews.first?.sizeThatFits(.init(width: proposal.width, height: nil)) ?? .zero
        if size.height > 0 { cache = size.height }
        return CGSize(
            width: proposal.width ?? size.width, height: size.height > 0 ? size.height : max(0, cache * share))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout CGFloat) {
        subviews.first?.place(at: bounds.origin, proposal: .init(width: bounds.width, height: nil))
    }
}
