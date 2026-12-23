import SwiftUI

/// What runs an agent's turn, as T3 draws it (`ProviderIcon` in T3's app): its provider's mark by T3's driver kind,
/// `claudeAgent` Claude's, `codex` OpenAI's, `antigravity` Antigravity's (Gemini); any other a sparkle in `muted`.
/// Claude's and OpenAI's in cream (`fg`), or `muted` inside a quiet line (`isQuiet`); Antigravity's in its own colours,
/// as T3 shows it. Its marks are in `Shared/ProviderMarks.xcassets`, in the app and in its widgets.
public struct ProviderMark: View {
    let driver: String?
    let size: CGFloat
    let isQuiet: Bool

    public init(driver: String?, size: CGFloat = 12, isQuiet: Bool = false) {
        (self.driver, self.size, self.isQuiet) = (driver, size, isQuiet)
    }

    private var ink: Color { isQuiet ? Palette.muted : Palette.fg }

    public var body: some View {
        Group {
            switch driver {
            case "claudeAgent": Image("claude.mark").resizable().scaledToFit().foregroundStyle(ink)
            case "codex": Image("openai.mark").resizable().scaledToFit().foregroundStyle(ink)
            case "antigravity": Image("provider.antigravity").resizable().scaledToFit()
            default: Glyph(.sparkle, size: size).foregroundStyle(Palette.muted)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
