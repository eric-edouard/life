import LifeWire
import LifeUI
import SwiftUI

/// A chat a message can go into, on the Forward sheet: its face, name and network.
struct ForwardRow: View {
    let avatar: ChatFace
    let network: String
    private var name: String { avatar.name }

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            avatar.badged(networks: [network])
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(name).font(.rowTitle).foregroundStyle(Palette.fg).accessibleLineLimit()
                Text(NetworkName.name(network)).font(.line).foregroundStyle(Palette.muted)
            }
            Spacer(minLength: Metrics.Spacing.zero)
        }
        .padding(.vertical, Metrics.Spacing.s)
        .frame(minHeight: Metrics.tapTarget)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}
