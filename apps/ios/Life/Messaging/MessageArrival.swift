import LifeUI
import SwiftUI

/// How a message lands at a chat's foot, one motion both ways: another's drops straight down into place, his rises from
/// the field, while the room it needs opens and the messages above slide up.
struct MessageArrival: Transition {
    var way = BubbleTravel.Way.fromAbove

    func body(content: Content, phase: TransitionPhase) -> some View {
        let isThere = phase.isIdentity
        OpeningRoom(share: isThere ? 1 : 0) {
            content
                .modifier(BubbleTravel(way: way, isThere: isThere))
                .opacity(isThere ? 1 : 0)
        }
    }
}

/// A date line or "New messages" that comes with a newest message: its room opens as the bubble's does, so the chat glides
/// up as one.
struct LineArrival: Transition {
    func body(content: Content, phase: TransitionPhase) -> some View {
        let isThere = phase.isIdentity
        OpeningRoom(share: isThere ? 1 : 0) { content.opacity(isThere ? 1 : 0) }
    }
}

/// A draft leaving the foot: its room closes as it shrinks and fades, so the messages above glide down without jumping.
struct DraftRemoval: Transition {
    var scales = true

    func body(content: Content, phase: TransitionPhase) -> some View {
        let isThere = phase.isIdentity
        OpeningRoom(share: isThere ? 1 : 0, edge: .bottom) {
            content
                .scaleEffect(scales && !isThere ? 0.9 : 1, anchor: .bottomTrailing)
                .opacity(isThere ? 1 : 0)
        }
    }
}

extension View {
    /// What comes and goes in a chat (reactions, how far a message went, the typing dots): its room opens and closes,
    /// so the chat glides. A plain `if` takes the room at once, and a chat resting on its foot jumps by it.
    func opensRoom(_ isShown: Bool, from edge: VerticalEdge = .top) -> some View {
        OpeningRoom(share: isShown ? 1 : 0, edge: edge) { if isShown { self } }
            .motion(Motion.turn, value: isShown)
    }

    /// What grows and shrinks where it stands (Life's draft, from its shimmer to ideas to words): its room follows it,
    /// so the chat glides for the same reason.
    func glidesToItsHeight() -> some View { modifier(GlidingRoom()) }
}

private struct GlidingRoom: ViewModifier {
    @State private var height: CGFloat?

    func body(content: Content) -> some View {
        FixedRoom(height: height ?? 0, isMeasured: height != nil) {
            content.onGeometryChange(for: CGFloat.self) {
                $0.size.height
            } action: { new in
                // Its first height is taken at once: how it comes is its arrival's.
                if height == nil { height = new } else { Motion.animate(Motion.turn) { height = new } }
            }
        }
    }
}

/// Its content at its full size from the top of a room `height` tall.
private struct FixedRoom: Layout {
    var height: CGFloat
    let isMeasured: Bool
    var animatableData: CGFloat {
        get { height }
        set { height = newValue }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let size = subviews.first?.sizeThatFits(.init(width: proposal.width, height: nil)) else { return .zero }
        return CGSize(width: size.width, height: isMeasured ? max(0, height) : size.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: .init(width: bounds.width, height: nil))
    }
}

/// Its content at its full size at one edge of a room `share` as tall: the room opens, the content never reflows.
private struct OpeningRoom: Layout {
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
