import LifeUI
import SwiftUI

/// Reusable concentric error banner inside the composer pill (dictation errors today; any future composer error
/// should wrap its content in this card rather than inventing a new chrome).
struct ComposerErrorCard<Content: View>: View {
    @ViewBuilder let content: Content

    private var cardRadius: CGFloat {
        max(Metrics.Radius.control, Metrics.Radius.pill - Metrics.Spacing.s)
    }

    var body: some View {
        content
            .padding(.horizontal, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.s)
            .background(Palette.fg.opacity(0.04), in: .rect(cornerRadius: cardRadius))
            .overlay(
                RoundedRectangle(cornerRadius: cardRadius)
                    .stroke(Palette.fg.opacity(0.08), lineWidth: 0.5)
            )
            .padding(.top, Metrics.Spacing.s)
            .padding(.bottom, Metrics.Spacing.xs)
    }
}
