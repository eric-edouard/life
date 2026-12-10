import SwiftUI

extension View {
    /// A card's named radius and caller-owned fill, with no implicit padding.
    public func card(_ fill: Color = Palette.card, radius: CGFloat = Metrics.Radius.block) -> some View {
        background(fill, in: .rect(cornerRadius: radius))
    }

    /// The shared pill surface used by controls and compact value chips.
    public func pillFill(_ fill: some ShapeStyle) -> some View { background(fill, in: .capsule) }
}
