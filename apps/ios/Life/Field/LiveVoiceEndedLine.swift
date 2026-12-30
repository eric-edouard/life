import LifeUI
import SwiftUI

/// Problem card line shown once inside `ComposerErrorCard` when live voice ends with an owner-facing message.
struct LiveVoiceEndedLine: View {
    let message: String
    let dismiss: () -> Void

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Text(message)
                .font(.threadCaption)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: dismiss) {
                Glyph(.close, size: 12)
                    .foregroundStyle(Palette.muted)
                    .frame(width: Metrics.Spacing.xl, height: Metrics.Spacing.xl)
                    .background(Palette.fg.opacity(Metrics.Opacity.well), in: .circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss")
        }
    }
}
