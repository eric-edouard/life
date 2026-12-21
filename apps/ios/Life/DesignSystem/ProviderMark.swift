import LifeUI
import SwiftUI

/// What runs an agent's turn, as T3 draws it (`ProviderIcon` in T3's app): its provider's mark by T3's driver kind,
/// `claudeAgent` Claude's, `codex` OpenAI's, `antigravity` Antigravity's (Gemini); any other a sparkle in `muted`.
/// Claude's and OpenAI's in cream (`fg`), or `muted` inside a quiet line (`isQuiet`); Antigravity's in its own colours,
/// as T3 shows it.
struct ProviderMark: View {
    let driver: String?
    var size: CGFloat = 12
    var isQuiet = false

    private var ink: Color { isQuiet ? Palette.muted : Palette.fg }

    var body: some View {
        Group {
            switch driver {
            case "claudeAgent": Image("claude.mark").resizable().scaledToFit().foregroundStyle(ink)
            case "codex": Image("openai.mark").resizable().scaledToFit().foregroundStyle(ink)
            case "antigravity": Image("provider.antigravity").resizable().scaledToFit()
            default: Image(systemName: "sparkle").resizable().scaledToFit().foregroundStyle(Palette.muted)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
