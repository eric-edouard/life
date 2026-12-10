import AVFAudio
import Accessibility
import FieldDictation
import Library
import LifeUI
import ServerAPI
import SwiftUI

struct ListeningLine: View {
    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

    let dictation: Dictation
    let live: LiveWords?
    var isOnTheMac = false

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Button(action: dictation.cancel) {
                Glyph(.close, size: 16).foregroundStyle(Palette.muted)
                    .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(GlanceCopy.cancelDictation)
            TimelineView(.periodic(from: dictation.runStarted, by: 1)) { context in
                Text(status(at: context.date)).font(.line).monospacedDigit().foregroundStyle(Palette.muted)
            }
            .fixedSize()
            if let live, !live.words.isEmpty, !live.hasFailed {
                LiveWordsText(words: live.words).lineLimit(
                    typeSize.isAccessibilitySize ? Metrics.liveWordsLines : 1
                ).truncationMode(.head)
            } else {
                DictationStream(dictation: dictation).opacity(dictation.phase == .writing ? 0.35 : 1)
            }
        }
    }

    private func status(at now: Date) -> String {
        if dictation.phase == .writing {
            if dictation.isSending { return UICopy.sending }
            return isOnTheMac ? "Writing on your computer…" : "Writing…"
        }
        return isOnTheMac ? "\(elapsed(at: now)) · On your computer" : elapsed(at: now)
    }

    private func elapsed(at now: Date) -> String {
        let seconds = max(0, Int(now.timeIntervalSince(dictation.runStarted)))
        return "\(seconds / 60):" + String(format: "%02d", seconds % 60)
    }
}
