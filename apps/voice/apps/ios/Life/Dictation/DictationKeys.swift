import AVFAudio
import Accessibility
import FieldDictation
import Library
import LifeUI
import ServerAPI
import SwiftUI

struct DictationKeys: View {
    let dictation: Dictation
    let hasWords: Bool
    let send: (() -> Void)?
    let start: () -> Void
    var isCard = false

    @State private var press: DictationPress

    init(
        dictation: Dictation, hasWords: Bool, send: (() -> Void)?, start: @escaping () -> Void, isCard: Bool = false
    ) {
        (self.dictation, self.hasWords, self.send, self.start) = (dictation, hasWords, send, start)
        self.isCard = isCard
        _press = State(initialValue: DictationPress(canSend: send != nil))
    }

    var body: some View {
        let gap: CGFloat = isCard ? Metrics.Spacing.xs : Metrics.Spacing.s
        GlassEffectContainer(spacing: gap) {
            HStack(spacing: gap) {
                DictationMic(dictation: dictation, press: $press, start: start, isCard: isCard)
                if let send {
                    // Off while a run's words are written: they land first.
                    SendKey(
                        dictation: dictation,
                        isLit: (isRunning || hasWords && dictation.phase == .rest) && !press.isArmed,
                        send: send, isCard: isCard)
                }
            }
        }
    }

    private var isRunning: Bool { dictation.phase == .starting || dictation.phase == .listening }
}
