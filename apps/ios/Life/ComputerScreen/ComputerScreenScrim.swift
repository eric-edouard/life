import LifeUI
import SwiftUI

/// Subtle eased edge gradient in `Palette.bg` so floating Liquid Glass controls and the status bar stay legible
/// over any computer screen without a visible band or blocking touches.
struct ComputerScreenScrim: View {
    enum Edge { case top, bottom }

    let edge: Edge
    let height: CGFloat

    private static let stops: [Gradient.Stop] = [
        .init(color: Palette.bg.opacity(0.60), location: 0.00),
        .init(color: Palette.bg.opacity(0.51), location: 0.25),
        .init(color: Palette.bg.opacity(0.30), location: 0.50),
        .init(color: Palette.bg.opacity(0.09), location: 0.75),
        .init(color: Palette.bg.opacity(0.00), location: 1.00),
    ]

    var body: some View {
        LinearGradient(
            stops: Self.stops,
            startPoint: edge == .top ? .top : .bottom,
            endPoint: edge == .top ? .bottom : .top
        )
        .frame(height: max(height, 0))
        .frame(maxWidth: .infinity)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
