import LifeUI
import SwiftUI

/// Two things that should be joined: a broken link, or a whole one once they are.
struct BrokenLinkPicture<Start: View, End: View>: View {
    var isJoined = false
    @ViewBuilder let start: Start
    @ViewBuilder let end: End

    var body: some View {
        HStack(spacing: Metrics.Spacing.row) {
            start
            HStack(spacing: isJoined ? Metrics.Spacing.hairlineGap : nil) {
                half; if !isJoined { Spacer(minLength: Metrics.Spacing.s) }; half
            }
            .frame(maxWidth: Metrics.Settings.link)
            end
        }
        .frame(maxWidth: .infinity, minHeight: Metrics.Settings.chain)
        .accessibilityHidden(true)
    }

    private var half: some View {
        RoundedRectangle(cornerRadius: Metrics.Settings.linkHeight / 2, style: .continuous)
            .fill(isJoined ? Palette.ok : Palette.flag)
            .frame(maxWidth: isJoined ? .infinity : Metrics.Settings.linkEnd)
            .frame(height: Metrics.Settings.linkHeight)
    }
}
