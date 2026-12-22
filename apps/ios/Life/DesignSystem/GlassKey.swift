import LifeUI
import SwiftUI

/// A small floating action beside what it acts on (Undo, Add exception): the system's Liquid Glass, pressing as it does.
struct GlassKey: View {
    let title: String
    var mark: Glyph.Mark?
    var isDisabled = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Metrics.Spacing.s) {
                if let mark { Glyph(mark, size: 16) }
                Text(title).font(.lineStrong)
            }
            .foregroundStyle(Palette.fg)
            // Dimmed inside the glass: a faded glass loses its material.
            .opacity(isDisabled ? Metrics.Opacity.dim : 1)
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassEffect(.control.interactive(!isDisabled), in: .capsule)
        .disabled(isDisabled)
        .fixedSize()
    }
}
