import SwiftUI

/// The one cream answer (the design's `.go`): a 44 pt capsule in the ink colour, its words in the surface's own.
struct CreamButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        Cream(label: configuration.label, isPressed: configuration.isPressed)
    }

    /// The answer itself; disabled, the tint and muted words (the design's `.go:disabled`).
    private struct Cream<Label: View>: View {
        let label: Label
        let isPressed: Bool
        @Environment(\.isEnabled) private var isEnabled

        var body: some View {
            label
                .font(Brand.sans(Brand.TextSize.body, Brand.Weight.bold))
                .foregroundStyle(isEnabled ? Brand.on : Brand.muted)
                .padding(.horizontal, Brand.Spacing.xl)
                .frame(minWidth: Brand.Size.actionMinWidth, minHeight: Brand.Size.tapTarget)
                .background(isEnabled ? Brand.fg : Brand.tint, in: Brand.pill)
                .opacity(isPressed ? Brand.Opacity.pressed : Brand.Opacity.opaque)
                .animation(Brand.Motion.fast, value: isEnabled)
        }
    }
}
