import LifeUI
import SwiftUI

/// One glass button over the screen.
struct GlassKey<Mark: View>: View {
    let label: String
    let action: () -> Void
    @ViewBuilder let mark: Mark

    var body: some View {
        Button(action: action) {
            mark.foregroundStyle(Palette.fg)
                .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
                .glassEffect(.bar.interactive(), in: .capsule)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}
