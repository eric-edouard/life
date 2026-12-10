import LifeUI
import SwiftUI

/// His tap says the phrase in its language or shows it to someone in the current turn.
struct PhraseBlock: View {
    let text: String
    let mine: String
    let lang: String
    @State private var isShown = false
    @Environment(PlaybackStore.self) private var playback
    @State private var phraseID = UUID()

    var body: some View {
        Group {
            if isShown {
                Button {
                    Motion.animate { isShown = false }
                } label: {
                    Text(text).font(.greeting).minimumScaleFactor(0.3).multilineTextAlignment(.center)
                        .environment(\.locale, Locale(identifier: lang))
                        .frame(maxWidth: .infinity, maxHeight: .infinity).containerRelativeFrame(.vertical)
                }
                .buttonStyle(.plain).accessibilityHint("Return to the phrase")
            } else {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text(text).font(.header).environment(\.locale, Locale(identifier: lang))
                        Text(mine).font(.line).foregroundStyle(Palette.muted)
                    }
                    .contentShape(.rect).onTapGesture { Motion.animate { isShown = true } }
                    .accessibilityElement(children: .combine).accessibilityAddTraits(.isButton)
                    HStack(spacing: Metrics.Spacing.s) {
                        control(.speak, UICopy.say) {
                            playback.speak(text, language: lang, id: phraseID)
                        }
                        control(.full, UICopy.show) { Motion.animate { isShown = true } }
                    }
                }
                .padding(Metrics.Spacing.l).frame(maxWidth: .infinity, alignment: .leading).card()
            }
        }
        .preference(key: PhraseShown.self, value: isShown)
        .onDisappear { playback.stopPhrase(phraseID) }
    }

    private func control(_ mark: Glyph.Mark, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Glyph(mark).frame(width: Metrics.disc, height: Metrics.disc).background(Palette.tint, in: .circle)
                .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityLabel(label)
    }
}
