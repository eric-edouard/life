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
        .clipped()
        // Keep the pill's Liquid Glass in `.background` (a sibling, never an ancestor of inner controls) so iOS 26
        // `UIMenu` / `UIContextMenuInteraction` on `+` never hijacks or hides the entire composer pill into the menu,
        // and inner glass discs (`+`, Trash, Mic, Send) never nest inside a parent `.glassEffect`.
        .background {
            Color.clear
                .barGlass(in: .rect(cornerRadius: Metrics.Radius.pill))
                .allowsHitTesting(false)
        }
    }
}

extension View {
    /// Standard inner row typography and horizontal insets inside `ComposerGlass`.
    func composerGlassRow(hasLeadingKey: Bool = false) -> some View {
        font(.ownerMessage)
            .foregroundStyle(Palette.fg)
            .frame(minHeight: Metrics.Chat.rowFace)
            // Always the words' and keys' whole height: a minimum height alone takes any smaller offer, and the bottom bar
            // makes one, so long words rose over the photo above them and the keys fell out of the glass.
            .fixedSize(horizontal: false, vertical: true)
            .padding(.leading, hasLeadingKey ? Metrics.Spacing.s : Metrics.Spacing.l)
            .padding(.trailing, Metrics.Spacing.s)
    }

    /// Standard outer bar insets for every bottom `ComposerGlass` (`RootView.askField`, `SearchPage`),
    /// so transitioning between Ask Life and Search keeps the glass pill in the exact same frame on iPhone and Duo.
    func composerBarInsets(sideBar: HorizontalEdge?, isKeyboardUp: Bool) -> some View {
        frame(maxWidth: .infinity)
            .padding(.leading, Metrics.Spacing.l)
            .padding(.trailing, sideBar == .trailing ? Metrics.Spacing.xs : Metrics.Spacing.l)
            .padding(.top, Metrics.Spacing.s)
            // The Duo rail ends one spacing step below the safe area. Keep the usual gap above the keyboard.
            .padding(.bottom, sideBar != nil && !isKeyboardUp ? -Metrics.Spacing.s : Metrics.Spacing.s)
    }
}

extension ColorScheme {
    /// Placeholder ink opacity: darker in light mode where clear glass shows content underneath.
    var composerPromptOpacity: Double {
        self == .light ? Metrics.Opacity.promptLight : Metrics.Opacity.pending
    }
}
