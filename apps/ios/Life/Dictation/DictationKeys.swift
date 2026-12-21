import AVFAudio
import Accessibility
import FieldDictation
import LifeUI
import SwiftUI

struct DictationKeys: View {
    let dictation: Dictation
    let hasWords: Bool
    let send: (() -> Void)?
    let start: () -> Void
    var isCard = false
    var isDictating: Bool? = nil
    var stop: (() -> Void)?

    @State private var press: DictationPress

    init(
        dictation: Dictation, hasWords: Bool, send: (() -> Void)?, start: @escaping () -> Void, isCard: Bool = false,
        isDictating: Bool? = nil, stop: (() -> Void)? = nil
    ) {
        (self.dictation, self.hasWords, self.send, self.start) = (dictation, hasWords, send, start)
        self.isCard = isCard
        self.isDictating = isDictating
        self.stop = stop
        _press = State(initialValue: DictationPress(canSend: send != nil))
    }

    var body: some View {
        let gap: CGFloat = isCard ? Metrics.Spacing.xs : Metrics.Spacing.s
        if isCard {
            let slot = Metrics.Dictation.cardDiscMin
            let hasStop = stop != nil && dictation.phase == .rest
            let showsTrailing = hasStop || (send != nil && showsSend)
            ZStack(alignment: .trailing) {
                DictationMic(dictation: dictation, press: $press, start: start, isCard: true)
                    .frame(width: slot, height: Metrics.tapTarget)
                    .offset(x: showsTrailing ? -(slot + gap) : 0)
                    .motion(Motion.keyboard, value: showsTrailing)
                Group {
                    if let stop, dictation.phase == .rest {
                        StopKey(stop: stop, isCard: true)
                    } else if let send {
                        // Off while a run's words are written: they land first.
                        SendKey(
                            dictation: dictation,
                            isLit: (isRunning || hasWords && dictation.phase == .rest) && !press.isArmed,
                            send: send, isCard: true
                        )
                    }
                }
                .offset(x: showsTrailing ? 0 : slot)
                .opacity(showsTrailing ? 1 : 0)
                .allowsHitTesting(showsTrailing)
                .accessibilityHidden(!showsTrailing)
                .motion(Motion.keyboard, value: showsTrailing)
                .frame(width: slot, height: Metrics.tapTarget)
                .clipped()
            }
            .frame(width: showsTrailing ? slot * 2 + gap : slot, height: Metrics.tapTarget, alignment: .trailing)
        } else {
            GlassEffectContainer(spacing: gap) {
                HStack(spacing: gap) {
                    DictationMic(dictation: dictation, press: $press, start: start, isCard: false)
                    if let stop, dictation.phase == .rest {
                        StopKey(stop: stop, isCard: false)
                    } else if let send {
                        SendKey(
                            dictation: dictation,
                            isLit: (isRunning || hasWords && dictation.phase == .rest) && !press.isArmed,
                            send: send, isCard: false
                        )
                    }
                }
            }
        }
    }

    private var isActiveDictation: Bool {
        isDictating ?? (dictation.phase != .rest)
    }

    private var showsSend: Bool {
        hasWords || isActiveDictation || dictation.isSending
    }
    private var isRunning: Bool { dictation.phase == .starting || dictation.phase == .listening }
}

/// Stop, while Life works: one solid `fg` disc with a square in it, in the place of the keys.
private struct StopKey: View {
    let stop: () -> Void
    var isCard = false

    var body: some View {
        Button(action: stop) {
            Glyph(.stop, size: 14).foregroundStyle(Palette.on).frame(
                width: Metrics.ratingMark, height: Metrics.ratingMark
            )
            .background(Palette.fg, in: .circle)
            .frame(width: isCard ? Metrics.Dictation.cardDiscMin : Metrics.tapTarget, height: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityLabel(GlanceCopy.stop)
    }
}
