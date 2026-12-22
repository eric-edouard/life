import LifeWire
import LifeUI
import SwiftUI

/// A part's heading and its rows, or its empty line.
struct Part<Content: View>: View {
    let title: String
    var empty: String?
    var caption: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Caps(title).accessibilityAddTraits(.isHeader)
            if let empty {
                Text(empty).font(.line).foregroundStyle(Palette.muted)
            } else {
                content.padding(.horizontal, -Metrics.gutter)
            }
            if let caption { Text(caption).font(.line).foregroundStyle(Palette.muted) }
        }
    }
}
