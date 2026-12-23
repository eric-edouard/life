import LifeUI
import SwiftUI
import UIKit

/// Where his unread messages start on a chat page, captured when it opened (§10.4): one quiet pill, no band, no rule.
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
