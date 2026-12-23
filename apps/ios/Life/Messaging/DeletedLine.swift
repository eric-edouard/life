import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A message its sender deleted (D12): a bubble like any on its side, its words kept, muted and italic, and "Deleted"
/// beside its time at its foot. His own Unsend draws the same way, its words saying so and no mark.
struct DeletedLine: View {
    let text: String
    var isMine = false
    var isFirstOfRun = true
    var isLastOfRun = true
    let look: ChatLook
    /// "21:04".
    let time: String
    /// Beside the time; nil: the time alone.
    var mark: String? = GlanceCopy.deleted
    internal var isHighlighted: Bool = false

    var body: some View {
        MessageBubble(
            tone: isMine ? .washed : .theirs, look: look, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun
        ) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .lastTextBaseline, spacing: Metrics.Spacing.s) {
                    words; foot
                }
                VStack(alignment: .trailing, spacing: Metrics.Spacing.xs / 2) {
                    words.frame(maxWidth: .infinity, alignment: .leading)
                    foot
                }
            }
        }
        .font(.body15)
        .overlay {
            messageHighlight(
                look.bubble(isMine: isMine, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun), isHighlighted)
        }
        // A step back from a live bubble: gone from the chat, kept by Life. His own sits on the washed fill already, so
        // a second fade would take its words under readable contrast in dark.
        .opacity(isMine ? 1 : Metrics.Opacity.dim * 1.4)
        .messageSide(isMine: isMine)
        .accessibilityElement(children: .combine)
    }

    private var words: some View { Text(text).italic().foregroundStyle(Palette.muted) }

    private var foot: some View {
        Text(mark.map { "\($0) · \(time)" } ?? time).font(.meta).monospacedDigit().foregroundStyle(Palette.muted)
            .fixedSize()
    }
}
