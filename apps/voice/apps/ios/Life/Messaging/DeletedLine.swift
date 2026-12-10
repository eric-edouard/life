import LifeReadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct DeletedLine: View {
    let text: String
    var isMine = false
    let look: ChatLook
    /// "21:04".
    let time: String
    /// Beside the time; nil: the time alone.
    var mark: String? = GlanceCopy.deleted

    var body: some View {
        MessageBubble(tone: isMine ? .washed : .theirs, look: look) {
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
