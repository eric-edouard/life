import LifeWire
import LifeUI
import SwiftUI

struct MatterWaitStrip: View {
    let expects: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                Glyph(.clock, size: 14)
                    .foregroundStyle(Palette.muted)
                    .accessibilityHidden(true)
                Text(expects)
                    .font(.body15)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !detail.isEmpty {
                Text(detail)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Metrics.Spacing.m)
        .card(Palette.paper)
    }
}
