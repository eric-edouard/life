import LifeWire
import LifeUI
import SwiftUI

struct SettingsBlock<Rows: View>: View {
    @ViewBuilder var rows: Rows
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) { rows }.fadedAsBlock(!isEnabled).padding(.horizontal, Metrics.Spacing.l)
            .card()
    }
}
