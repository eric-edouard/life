import LifeUI
import SwiftUI

/// How a bubble travels into place, one motion for both ways (the owner, 25 Dec 2026): his rises straight up from the
/// bottom without sideways drift; theirs drops straight down.
struct BubbleTravel: ViewModifier {
    enum Way { case fromField, fromAbove }
    let way: Way
    let isThere: Bool

    /// Each side sits at its own edge: scale about its own middle so neither drifts sideways.
    private static let theirMiddle = UnitPoint(x: 0.25, y: 0)
    private static let ourMiddle = UnitPoint(x: 0.75, y: 1)
    private static let lift = Metrics.Spacing.xxl

    func body(content: Content) -> some View {
        content
            .scaleEffect(isThere ? 1 : 0.88, anchor: way == .fromField ? Self.ourMiddle : Self.theirMiddle)
            .offset(y: isThere ? 0 : way == .fromField ? Self.lift : -Self.lift)
    }
}
