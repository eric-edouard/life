import LifeWire
import LifeUI
import SwiftUI

struct NetworkIdentityRow: View {
    let identity: RequestForOwner.NetworkIdentity

    @Environment(\.openURL) private var openURL
    /// The system took no app for the chat's link: said under the row.
    @State private var isUnopened = false

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.m) {
                if let party = identity.party {
                    Face(party: party, size: Metrics.disc)
                } else if identity.shownName == nil, let network = identity.network {
                    NetworkMark(network: network, size: 22).frame(
                        width: Metrics.disc, height: Metrics.disc
                    )
                    .background(Palette.tint, in: .circle)
                } else {
                    let initials = SaidWords.initials(name)
                    Group {
                        if initials.isEmpty { LifeIcon("person") } else { Text(initials) }
                    }
                    .font(.rowTitle).foregroundStyle(Palette.muted)
                    .frame(width: Metrics.disc, height: Metrics.disc).background(Palette.tint, in: .circle)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                    Text(name).font(.rowTitle).foregroundStyle(Palette.fg).textSelection(.enabled)
                    if let line { Text(line).font(.line).foregroundStyle(Palette.muted).textSelection(.enabled) }
                }
                Spacer(minLength: 0)
            }
            if let url = identity.openUrl {
                QuietChip(UICopy.openChat(identity.network.map(NetworkName.app) ?? "chat"), symbol: "arrow.up.right") {
                    isUnopened = false
                    openURL(url) { isUnopened = !$0 }
                }
            }
            if isUnopened { Text(GlanceCopy.couldnTOpenTheChat).font(.line).foregroundStyle(Palette.flag) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .motion(Motion.standard, value: isUnopened)
    }

    private var name: String { identity.shownName ?? identity.party?.name ?? "No name shown" }
    /// The network, then the handle (Life sends only one he can read).
    private var line: String? {
        [identity.network, identity.handle].compactMap(\.self).joined(separator: " · ").nilIfEmpty
    }
}
