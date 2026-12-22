import LifeUI
import SwiftUI

/// Two things that should be joined and are not.
struct BrokenLinkPicture<Start: View, End: View>: View {
    @ViewBuilder let start: Start
    @ViewBuilder let end: End

    var body: some View {
        HStack(spacing: Metrics.Spacing.row) {
            start
            HStack {
                half; Spacer(minLength: Metrics.Spacing.s); half
            }
            .frame(maxWidth: Metrics.Settings.link)
            end
        }
        .frame(maxWidth: .infinity, minHeight: Metrics.Settings.chain)
        .accessibilityHidden(true)
    }

    private var half: some View {
        RoundedRectangle(cornerRadius: Metrics.Settings.linkHeight / 2, style: .continuous).fill(Palette.flag)
            .frame(width: Metrics.Settings.linkEnd, height: Metrics.Settings.linkHeight)
    }
}
