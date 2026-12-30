import LifeUI
import SwiftUI

/// Shared Liquid Glass container and row geometry for composers (`AskField` and Unlock's secure password bar):
/// light `Glass.bar` pill (`Metrics.Radius.pill`), `Metrics.Chat.rowFace` minimum height, and `.ownerMessage` ink.
struct ComposerGlass<Content: View>: View {
    /// Words of its own are read on it: the page's colour stands under the same glass, so no letters pass through it.
    var isOverWords = false
    /// A draft's dashed outline while he changes it here: nothing in the field is a message to send.
    var outline: Color?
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
                .glassEffect(.bar, in: .rect(cornerRadius: Metrics.Radius.pill))
                .background {
                    RoundedRectangle(cornerRadius: Metrics.Radius.pill)
                        .fill(Palette.bg.opacity(isOverWords ? Metrics.Opacity.underWords : 0))
                }
                .allowsHitTesting(false)
        }
        .overlay {
            // Always there, so it keeps to the glass as the field shrinks.
            RoundedRectangle(cornerRadius: Metrics.Radius.pill)
                .strokeBorder(outline ?? .clear, style: ChatLook.dashed)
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
            .padding(.leading, hasLeadingKey ? Metrics.Spacing.s : Metrics.Spacing.l)
            .padding(.trailing, Metrics.Spacing.s)
    }

    /// Standard outer bar insets for every bottom `ComposerGlass` (`RootView.askField`, `SearchTab`),
    /// so transitioning between Ask Life and Search keeps the glass pill in the exact same frame on iPhone and Duo.
    func composerBarInsets(sideBar: HorizontalEdge?, isKeyboardUp: Bool) -> some View {
        frame(maxWidth: .infinity)
            .padding(.leading, Metrics.Spacing.l)
            .padding(.trailing, sideBar == .trailing ? Metrics.Spacing.xs : Metrics.Spacing.l)
            .padding(.top, Metrics.Spacing.s)
            // The Duo rail ends one spacing step below the safe area. Keep the usual gap above the keyboard.
            .padding(.bottom, sideBar != nil && !isKeyboardUp ? -Metrics.Spacing.s : Metrics.Spacing.s)
            .readingWidth()
    }
}

extension ColorScheme {
    /// Placeholder ink opacity: darker in light mode where clear glass shows content underneath.
    var composerPromptOpacity: Double {
        self == .light ? Metrics.Opacity.promptLight : Metrics.Opacity.pending
    }
}
