import AVFAudio
import Accessibility
import FieldDictation
import Library
import LifeUI
import ServerAPI
import SwiftUI

struct SendKey: View {
    let dictation: Dictation
    let isLit: Bool
    let send: () -> Void
    var isCard = false

    var body: some View {
        Button {
            if dictation.phase == .rest { send() } else { dictation.send() }
        } label: {
            Group {
                if dictation.isSending {
                    Spinner(size: .small).foregroundStyle(Palette.on)
                } else {
                    Glyph(.send).foregroundStyle(isOn ? Palette.on : Palette.muted.opacity(isCard ? 0.45 : 1))
                }
            }
            .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
            .background {
                if isCard {
                    Circle().fill(isOn ? Palette.fg : Palette.fg.opacity(Metrics.Opacity.faded / 5))
                }
            }
            // Inline fields keep their own glass disc; the card field already sits inside Liquid Glass.
            .modifier(
                CardOrGlass(isCard: isCard, glass: .regular.tint(Palette.fg.opacity(isOn ? 1 : 0.35)).interactive())
            )
            .scaleEffect(isCard && !isOn ? 0.96 : 1)
            .motion(Motion.standard, value: isOn)
            .frame(minWidth: isCard ? 38 : Metrics.tapTarget, minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!isLit || dictation.isSending)
        .accessibilityLabel(GlanceCopy.send)
    }

    private var isOn: Bool { isLit || dictation.isSending }
}
