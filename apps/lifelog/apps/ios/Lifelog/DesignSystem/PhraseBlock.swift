import SwiftUI

/// A phrase to say to someone, with what it means: tapping it shows it full screen.
struct PhraseBlock: View {
    let text: String
    let mine: String

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(text).font(.quote)
            Text(mine).font(.line).foregroundStyle(Palette.muted)
        }
        .padding(Metrics.Spacing.l).frame(maxWidth: .infinity, alignment: .leading).card()
    }
}
