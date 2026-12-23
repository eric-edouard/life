import LifeUI
import SwiftUI

/// A video's play mark in its tile's top corner: a small white mark on clear glass, clear of what the video shows (the
/// owner, 23 Dec 2026). It sits on the picture, not the page, so it is the same in both themes.
struct PlayDisc: View {
    var body: some View {
        Image(systemName: "play.fill").font(.meta).foregroundStyle(.white)
            .frame(width: Metrics.Chat.playDisc, height: Metrics.Chat.playDisc)
            .glassEffect(.clear, in: .circle)
            .environment(\.colorScheme, .dark)
            .padding(Metrics.Spacing.s)
            .accessibilityHidden(true)
    }
}
