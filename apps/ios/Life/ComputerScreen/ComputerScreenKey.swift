import LifeUI
import SwiftUI

/// One glass button over the screen.
struct ComputerScreenKey<Mark: View>: View {
    let label: String
    /// The one thing to tap next: cream, as a filled pill is.
    var isNext = false
    let action: () -> Void
    @ViewBuilder let mark: Mark

    var body: some View {
        Button(action: action) {
            mark.foregroundStyle(isNext ? Palette.on : Palette.fg)
                .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
                .background(isNext ? Palette.fg : .clear, in: .capsule)
                .glassEffect(.bar.interactive(), in: .capsule)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}
