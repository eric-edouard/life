import LifeWire
import Incidents
import LifeUI
import SwiftUI

struct AllSetInlineCard: View {
    let onDismiss: () -> Void

    var body: some View {
        ZStack(alignment: .topTrailing) {
            VStack(spacing: Metrics.Spacing.m) {
                Glyph(.tick, size: 22)
                    .foregroundStyle(Palette.on)
                    .frame(width: Metrics.askDisc, height: Metrics.askDisc)
                    .background(Palette.ok, in: .circle)
                VStack(spacing: Metrics.Spacing.xs) {
                    Text(GlanceCopy.youReAllSet)
                        .font(.rowTitle)
                        .foregroundStyle(Palette.fg)
                    Text("Change anytime in Settings")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.m)

            SetupDismissButton(label: "Dismiss", action: onDismiss)
        }
    }
}
