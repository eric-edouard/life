import LifeUI
import SwiftUI

/// What a choice does, drawn under it: a caption, maybe a figure, then the picture. No fill, no chevron and no button
/// trait, so it never reads as something to tap; VoiceOver hears it as one sentence.
struct ExampleFigure<Picture: View>: View {
    let caption: String
    var figure: String?
    var side: String?
    /// The whole picture in one sentence.
    let spoken: String
    @ViewBuilder let picture: Picture

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(caption).font(.line).foregroundStyle(Palette.muted)
                if let figure {
                    HStack(alignment: .firstTextBaseline) {
                        Text(figure).font(.settingsFigure).foregroundStyle(Palette.fg)
                        Spacer(minLength: Metrics.Spacing.s)
                        if let side { Text(side).font(.line).foregroundStyle(Palette.muted) }
                    }
                }
            }
            picture
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .allowsHitTesting(false)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(caption). \(spoken)")
        .accessibilityAddTraits(.isImage)
    }
}
