import LifeUI
import SwiftUI

/// What Preferences shape: he says something, Life answers. Lines stand for the words.
struct RepliesPicture: View {
    private static let spokenHeight: CGFloat = 20
    private static let replyLineHeight: CGFloat = 8

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            HStack {
                Spacer(minLength: 24)
                Capsule().fill(Palette.fg).frame(
                    maxWidth: 76, minHeight: Self.spokenHeight, maxHeight: Self.spokenHeight)
            }
            HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                Glyph(.life, size: 18).foregroundStyle(Palette.fg)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Capsule().fill(Palette.tint).frame(
                        maxWidth: .infinity, minHeight: Self.replyLineHeight, maxHeight: Self.replyLineHeight)
                    Capsule().fill(Palette.tint).frame(
                        maxWidth: 74, minHeight: Self.replyLineHeight, maxHeight: Self.replyLineHeight)
                }
                .padding(.top, Metrics.Spacing.xs)
            }
        }
        .frame(maxHeight: .infinity)
        .accessibilityHidden(true)
    }
}

#if DEBUG
    #Preview("Replies") { RepliesPicture().frame(height: Metrics.Settings.tilePicture).padding() }
#endif
