import LifeUI
import SwiftUI

/// Where his unread messages start on a chat page, captured when it opened (§10.4): "New messages" on a
/// thin line (the owner's pick, 23 Dec 2026).
struct UnreadDivider: View {
    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            line
            Text("New messages").font(.metaStrong).foregroundStyle(Palette.unread).fixedSize()
            line
        }
        .stands(as: "line: New messages")
        .padding(.top, Metrics.Spacing.m).padding(.bottom, Metrics.Spacing.xs)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private var line: some View {
        Palette.unread.opacity(Metrics.Opacity.faded).frame(height: Metrics.Spacing.hairlineGap)
    }
}
