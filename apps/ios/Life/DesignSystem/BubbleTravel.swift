import LifeUI
import SwiftUI

/// How a bubble travels into place, one motion for both ways (the owner, 23 Dec 2026): his leaves the field at the bottom
/// centre of the screen, up and a little to the right; theirs drops straight down. On a bubble's whole row: the row's
/// middle is the screen's.
struct BubbleTravel: ViewModifier {
    enum Way { case fromField, fromAbove }
    let way: Way
    let isThere: Bool

    /// Theirs sits at the leading side: about its own middle, so it shrinks without a sideways drift.
    private static let theirMiddle = UnitPoint(x: 0.25, y: 0)
    private static let lift = Metrics.Spacing.xxl
    private static let drift = Metrics.Spacing.xl

    func body(content: Content) -> some View {
        content
            .scaleEffect(isThere ? 1 : 0.88, anchor: way == .fromField ? .bottom : Self.theirMiddle)
            .offset(
                x: isThere || way == .fromAbove ? 0 : -Self.drift,
                y: isThere ? 0 : way == .fromField ? Self.lift : -Self.lift)
    }
}

/// A bubble he sends, up from the field.
struct BubbleRise: Transition {
    func body(content: Content, phase: TransitionPhase) -> some View {
        content
            .modifier(BubbleTravel(way: .fromField, isThere: phase.isIdentity))
            .opacity(phase.isIdentity ? 1 : 0)
    }
}
