import LifeUI
import SwiftUI

/// What Preferences shape: he says something, Life answers. Lines stand for the words.
struct RepliesPicture: View {
    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            HStack {
                Spacer(minLength: 0)
                Capsule().fill(Palette.fg).frame(width: 96, height: 26)
            }
            HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                Glyph(.life, size: 22).foregroundStyle(Palette.fg)
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Capsule().fill(Palette.tint).frame(width: 168, height: 9)
                    Capsule().fill(Palette.tint).frame(width: 124, height: 9)
                }
                .padding(.top, Metrics.Spacing.xs)
                Spacer(minLength: 0)
            }
        }
        .frame(maxHeight: .infinity)
        .accessibilityHidden(true)
    }
}

#if DEBUG
    #Preview("Replies") { RepliesPicture().frame(height: Metrics.Settings.tilePicture).padding() }
#endif
