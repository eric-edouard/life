import AVFAudio
import Accessibility
import FieldDictation
import LifeUI
import SwiftUI

struct ListeningLine: View {

    let dictation: Dictation

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Button(action: dictation.cancel) {
                Glyph(.close, size: 16).foregroundStyle(Palette.muted)
                    .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(GlanceCopy.cancelDictation)
            DictationClock(dictation: dictation)
            DictationStream(dictation: dictation).opacity(dictation.phase == .writing ? 0.35 : 1)
        }
    }
}

/// How long he has spoken, then what his words are doing.
struct DictationClock: View {
    let dictation: Dictation

    var body: some View {
        Group {
            if dictation.phase == .writing, !dictation.isSending {
                ShimmerText(text: Text(PhoneCopy.writing), duration: Motion.askShimmer)
            } else {
                TimelineView(.periodic(from: dictation.runStarted, by: 1)) { context in
                    Text(dictation.isSending ? UICopy.sending : elapsed(at: context.date))
                        .monospacedDigit().foregroundStyle(Palette.muted)
                }
            }
        }
        .font(.line).fixedSize()
    }

    private func elapsed(at now: Date) -> String {
        let seconds = max(0, Int(now.timeIntervalSince(dictation.runStarted)))
        return "\(seconds / 60):" + String(format: "%02d", seconds % 60)
    }
}
