import LifeUI
import SwiftUI

/// The page behind something lifted over it: blurred, then dimmed with its own background. A tap puts it back.
struct PageVeil: View {
    let close: () -> Void

    var body: some View {
        Button(action: close) {
            Rectangle().fill(.ultraThinMaterial)
                .overlay(Palette.bg.opacity(Metrics.Opacity.pageDim))
                .ignoresSafeArea().contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(GlanceCopy.close)
    }
}
