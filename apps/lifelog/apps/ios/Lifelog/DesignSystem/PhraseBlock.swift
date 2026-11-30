import AVFAudio
import SwiftUI

/// His tap says the phrase in its language or shows it to someone in the current turn.
struct PhraseBlock: View {
    let text: String
    let mine: String
    let lang: String
    @State private var isShown = false
    @State private var speech: AVSpeechSynthesizer?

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
                    HStack(spacing: Metrics.Spacing.s) {
                        control(.speak, UICopy.say) {
                            let voice = speech ?? AVSpeechSynthesizer()
                            speech = voice
                            voice.stopSpeaking(at: .immediate)
                            let phrase = AVSpeechUtterance(string: text)
                            phrase.voice = AVSpeechSynthesisVoice(language: lang)
                            voice.speak(phrase)
                        }
                        control(.full, UICopy.show) { Motion.animate { isShown = true } }
                    }
                }
                .padding(Metrics.Spacing.l).frame(maxWidth: .infinity, alignment: .leading).card()
            }
        }
        .preference(key: PhraseShown.self, value: isShown)
        .onDisappear { speech?.stopSpeaking(at: .immediate) }
    }

    private func control(_ mark: Glyph.Mark, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Glyph(mark).frame(width: Metrics.disc, height: Metrics.disc).background(Palette.tint, in: .circle)
                .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityLabel(label)
    }
}
