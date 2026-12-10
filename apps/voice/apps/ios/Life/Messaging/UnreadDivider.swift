import LifeReadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct UnreadDivider: View {
    var body: some View {
        Text(GlanceCopy.unread).font(.metaStrong).foregroundStyle(Palette.unread)
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
            .pillFill(Palette.tint)
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.s)
            .accessibilityAddTraits(.isHeader)
    }
}
