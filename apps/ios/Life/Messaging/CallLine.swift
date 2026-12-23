import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A call in the chat (§10.4): one centred muted capsule, as the day's pill sits, a missed one in `flag` ("Missed video
/// call · 21:04", "Call · 12 min"). The chat's own lines take it too: a system line, the start of his history.
struct CallLine: View {
    let text: String
    var isMissed = false
    internal var isHighlighted: Bool = false

    var body: some View {
        Text(text).font(.meta).foregroundStyle(isMissed ? Palette.flag : Palette.muted)
            .multilineTextAlignment(.center)
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
            .pillFill(Palette.tint)
            .overlay { messageHighlight(Metrics.Radius.pill, isHighlighted) }
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.xs)
    }
}
