import LifeUI
import SwiftUI

extension View {
    // Catalyst drops the glass tint in an inactive window, leaving the inverse label unreadable.
    func filterSurface(isOn: Bool, in shape: some Shape) -> some View {
        background(isOn ? Palette.fg : Color.clear, in: shape)
            .glassEffect(isOn ? .regular.tint(Palette.fg).interactive() : .regular.interactive(), in: shape)
    }

    /// Soft 24 pt horizontal fade at whichever end of a Mac filter chip strip has clipped content, none at scroll ends.
    func chipScrollFade(phoneMask: Bool = false) -> some View {
        modifier(ChipScrollFadeModifier())
    }
}

private struct ChipScrollFadeModifier: ViewModifier {
    private struct Edges: Equatable {
        var fadeLeading = false
        var fadeTrailing = false
    }

    @State private var edges = Edges()

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: Edges.self) { geo in
                let maxOffset =
                    geo.contentSize.width + geo.contentInsets.leading + geo.contentInsets.trailing
                    - geo.containerSize.width
                guard maxOffset > 1 else { return Edges() }
                let offset = geo.contentOffset.x + geo.contentInsets.leading
                return Edges(fadeLeading: offset > 1, fadeTrailing: offset < maxOffset - 1)
            } action: { _, next in
                edges = next
            }
            .mask {
                HStack(spacing: 0) {
                    if edges.fadeLeading {
                        LinearGradient(colors: [.clear, .black], startPoint: .leading, endPoint: .trailing)
                            .frame(width: 24)
                    }
                    Color.black
                    if edges.fadeTrailing {
                        LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
                            .frame(width: 24)
                    }
                }
                .padding(.vertical, -Metrics.Spacing.xl)
            }
    }
}
