import LifeWire
import Incidents
import LifeUI
import SwiftUI

struct SetupDismissButton: View {
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Glyph(.close, size: 12)
                .foregroundStyle(Palette.muted)
                .frame(width: Metrics.Chat.headFace, height: Metrics.Chat.headFace)
                .background(Palette.tint, in: .circle)
                .padding(Metrics.Spacing.s)
                .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.9))
        .padding(-Metrics.Spacing.s)
        .accessibilityLabel(label)
    }
}
