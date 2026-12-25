import LifeUI
import LifeWire
import SwiftUI

/// A call in a chat: native bubble on its sender's side with direction, outcome, known duration and time.
/// Informational only: no dial or call-back action.
struct CallCard: View {
    let call: ChatCall
    let at: Date
    let look: ChatLook
    var isMine = false
    var isFirstOfRun = true
    var isLastOfRun = true
    internal var isHighlighted: Bool = false

    private var tone: BubbleTone { isMine ? .sent : .theirs }

    private var shown: ChatCall.Presentation {
        call.presentation(fromMe: isMine, at: at, calendar: .autoupdatingCurrent)
    }

    private var mark: Glyph.Mark {
        if call.video { return .video }
        if shown.isMissedIncoming { return .phoneMissed }
        return isMine ? .phoneOutgoing : .phoneIncoming
    }

    private var shape: UnevenRoundedRectangle {
        look.bubble(isMine: isMine, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun)
    }

    private var accentInk: Color {
        shown.isMissedIncoming ? Palette.flag : look.ink(tone)
    }

    private var detailInk: Color {
        isMine ? look.ink(.sent).opacity(Metrics.Opacity.dim * 1.4) : Palette.muted
    }

    var body: some View {
        MessageBubble(tone: tone, look: look, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun) {
            HStack(spacing: Metrics.Spacing.s) {
                Glyph(mark)
                    .foregroundStyle(accentInk)
                    .frame(width: Metrics.disc, height: Metrics.disc)
                    .background(
                        shown.isMissedIncoming
                            ? AnyShapeStyle(Palette.flag.opacity(Metrics.Opacity.wash))
                            : AnyShapeStyle(look.quoteTint),
                        in: .circle
                    )
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    Text(shown.title)
                        .font(.lineStrong)
                        .foregroundStyle(accentInk)
                        .lineLimit(2)
                    Text(shown.detail)
                        .font(.meta)
                        .monospacedDigit()
                        .foregroundStyle(detailInk)
                        .lineLimit(2)
                }
            }
        }
        .overlay { messageHighlight(shape, isHighlighted) }
        .messageSide(isMine: isMine)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(shown.accessibilityLabel)
    }
}
