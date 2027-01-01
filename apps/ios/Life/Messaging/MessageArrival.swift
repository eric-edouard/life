import LifeMessaging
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
    static let comes = AnyTransition.asymmetric(
        insertion: AnyTransition(LineArrival()).animation(Motion.turn), removal: .identity)

    func body(content: Content, phase: TransitionPhase) -> some View {
        let isThere = phase.isIdentity
        OpeningRoom(share: isThere ? 1 : 0) { content.opacity(isThere ? 1 : 0) }
    }
}

/// A draft leaving the foot: it shrinks and fades where it stands, while the drafts' `ClosingRoom` closes. One his own
/// message takes the place of only fades: its room stays (`ChatSends.keepsDraftRoom`).
struct DraftRemoval: Transition {
    var scales = true
    var sends: ChatSends?

    func body(content: Content, phase: TransitionPhase) -> some View {
        let isThere = phase.isIdentity
        content
            .scaleEffect(scales && !isThere && sends?.keepsDraftRoom != true ? 0.9 : 1, anchor: .bottomTrailing)
            .opacity(isThere ? 1 : 0)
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
    /// so the chat glides for the same reason. But as `landed` changes: a bubble of it is a message over it now, at its
    /// full height at once, so its room goes at once too, else everything over it jumps up and glides back.
    func glidesToItsHeight(landed: Int = 0) -> some View { modifier(GlidingRoom(landed: landed)) }
}

private struct GlidingRoom: ViewModifier {
    let landed: Int
    @State private var height: CGFloat?
    @State private var measuredAt = 0

    func body(content: Content) -> some View {
        FixedRoom(height: height ?? 0, isMeasured: height != nil && measuredAt == landed) {
            content.onGeometryChange(for: CGFloat.self) {
                $0.size.height
            } action: { new in
                // Its first height is taken at once: how it comes is its arrival's.
                if height == nil || measuredAt != landed {
                    (height, measuredAt) = (new, landed)
                } else {
                    Motion.animate(Motion.turn) { height = new }
                }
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
