import LifeUI
import SwiftUI

/// What Preferences shape: he says something, Life answers. Lines stand for the words.
struct RepliesPicture: View {
    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            HStack {
                Spacer(minLength: 24)
                Capsule().fill(Palette.fg).frame(maxWidth: 76, minHeight: 20, maxHeight: 20)
            }
            HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                Glyph(.life, size: 18).foregroundStyle(Palette.fg)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Capsule().fill(Palette.tint).frame(maxWidth: .infinity, minHeight: 8, maxHeight: 8)
                    Capsule().fill(Palette.tint).frame(maxWidth: 74, minHeight: 8, maxHeight: 8)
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
