import AVFAudio
import Accessibility
import FieldDictation
import LifeUI
import SwiftUI

struct SendKey: View {
    /// What his words do: they go; he reads their translation over first; they are saved to a draft, nothing goes; or
    /// Life changes the draft on them.
    enum Act {
        case send, review, save, askLife
        var glyph: Glyph.Mark {
            switch self {
            case .send: .send
            case .review: .translate
            case .save: .tick
            case .askLife: .sparkle
            }
        }
        var label: String {
            switch self {
            case .send: GlanceCopy.send
            case .review: "See the translation"
            case .save: GlanceCopy.done
            case .askLife: "Ask Life"
            }
        }
    }

    let dictation: Dictation
    let isLit: Bool
    let send: () -> Void
    var isCard = false
    var act = Act.send
    /// Its tap area's width when the slot sets it (a chat's); nil: its look's own.
    var width: CGFloat?

    var body: some View {
        Button {
            if dictation.phase == .rest { send() } else { dictation.send() }
        } label: {
            Group {
                if dictation.isSending {
                    Spinner(size: .regular, track: Palette.on.opacity(0.2)).foregroundStyle(Palette.on)
                } else {
                    Glyph(act.glyph, size: 20)
                        .foregroundStyle(isOn ? Palette.on : Palette.muted.opacity(isCard ? 0.45 : 1))
                }
            }
            .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
            .background {
                if isCard {
                    Circle().fill(isOn ? Palette.fg : Palette.fg.opacity(Metrics.Opacity.well))
                }
            }
            // Inline fields keep their own glass disc (the bar's clear glass until lit); the card field already sits
            // inside Liquid Glass.
            .modifier(
                CardOrGlass(
                    isCard: isCard, glass: isOn ? Glass.regular.tint(Palette.fg).interactive() : Glass.bar.interactive()
                )
            )
            .scaleEffect(isCard && !isOn ? 0.96 : 1)
            .motion(Motion.standard, value: isOn)
            .frame(
                width: width ?? (isCard ? Metrics.Dictation.cardDiscMin : Metrics.tapTarget), height: Metrics.tapTarget
            )
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!isLit || dictation.isSending)
        .accessibilityLabel(act.label)
    }

    private var isOn: Bool { isLit || dictation.isSending }
}
