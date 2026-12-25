import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A chat's own centred muted line: a system line or the start of his history.
struct CallLine: View {
    let text: String
    internal var isHighlighted: Bool = false

    var body: some View {
        Text(text).font(.meta).foregroundStyle(Palette.muted)
            .multilineTextAlignment(.center)
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
            .overlay { messageHighlight(Metrics.Radius.pill, isHighlighted) }
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.xs)
    }
}
