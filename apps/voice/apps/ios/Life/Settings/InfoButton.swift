import LifeWire
import LifeUI
import SwiftUI

struct InfoButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Glyph(.info, size: 16).foregroundStyle(Palette.faint)
                .padding(Metrics.Spacing.m).contentShape(.rect).padding(-Metrics.Spacing.m)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("About this setting")
    }
}
