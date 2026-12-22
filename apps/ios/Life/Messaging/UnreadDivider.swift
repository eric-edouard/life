import LifeUI
import SwiftUI

struct UnreadDivider: View {
    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            line
            Text("New messages").font(.metaStrong).foregroundStyle(Palette.unread).fixedSize()
            line
        }
        .padding(.top, Metrics.Spacing.m).padding(.bottom, Metrics.Spacing.xs)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private var line: some View {
        Palette.unread.opacity(Metrics.Opacity.faded).frame(height: Metrics.Spacing.hairlineGap)
    }
}
