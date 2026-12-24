import LifeUI
import SwiftUI

/// Shared Liquid Glass container and row geometry for composers (`AskField` and Unlock's secure password bar):
/// light `Glass.bar` pill (`Metrics.Radius.pill`), `Metrics.Chat.rowFace` minimum height, and `.ownerMessage` ink.
struct ComposerGlass<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            content
        }
        // Not `.interactive()`: it takes taps meant for inner controls once the field grows.
        .barGlass(in: .rect(cornerRadius: Metrics.Radius.pill))
    }
}

extension View {
    /// Standard inner row typography and horizontal insets inside `ComposerGlass`.
    func composerGlassRow(hasLeadingKey: Bool = false) -> some View {
        font(.ownerMessage)
            .foregroundStyle(Palette.fg)
            .frame(minHeight: Metrics.Chat.rowFace)
            .padding(.leading, hasLeadingKey ? Metrics.Spacing.s : Metrics.Spacing.l)
            .padding(.trailing, Metrics.Spacing.s)
    }
}

extension ColorScheme {
    /// Placeholder ink opacity: darker in light mode where clear glass shows content underneath.
    var composerPromptOpacity: Double {
        self == .light ? Metrics.Opacity.promptLight : Metrics.Opacity.pending
    }
}
