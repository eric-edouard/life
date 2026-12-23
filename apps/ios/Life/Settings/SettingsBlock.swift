import LifeUI
import SwiftUI

/// Life's settings, no page: a block in its answer. Its rows act in place (a switch, a value pill), a green tick for a
/// second after one went through. Disabled (out of reach) its rows fade as one, notes included (`isFadedAsBlock`).
struct SettingsBlock<Rows: View>: View {
    @ViewBuilder var rows: Rows
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) { rows }.fadedAsBlock(!isEnabled).padding(.horizontal, Metrics.Spacing.l)
            .card()
    }
}
