import LifeConnector
import SwiftUI

/// The Ask screen's head: its matter's link, whom it is about, its title, and where it stands.
struct AskHeader: View {
    let check: Check?
    /// The card as last open, once Life's read no longer holds it.
    let keptCheck: Check?
    let look: AskLook?
    let title: String
    let state: ItemState
    /// Where it stands (`AskFullScreenView.stateBadgeLine`); nil: nothing under the title.
    let line: String?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(LifeStore.self) private var life

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            // Easy one-tap jump from any Ask into its full-screen Matter view.
            if let matterId = check?.matterID ?? keptCheck?.matterID {
                let matterName = check?.shownMatter?.name ?? keptCheck?.shownMatter?.name ?? "Matter"
                MatterBreadcrumbLink(title: matterName) { zoomID in
                    door?.open(
                        .matter(
                            MatterPresentation(
                                matterId: matterId, title: matterName,
                                origin: life.pairedOrigin?.absoluteString,
                                client: life.pairedClientID,
                                pairing: life.asks.pairing, sourceID: zoomID)))
                }
            }

            // Only show a real person's face or network mark when meaningful (never a generic icon disc).
            // A draft names its chat in its head, a person check its person in its identity row.
            if check?.draft == nil, !(check?.group == .guessedPerson && check?.networkIdentity != nil) {
                if case .party(let party)? = look?.face {
                    HStack(spacing: Metrics.Spacing.s) {
                        Face(party: party, size: Metrics.Spacing.xl)
                        Text(party.name)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    }
                } else if case .network(let network)? = look?.face {
                    NetworkMark(network: network, size: Metrics.Spacing.xl)
                }
            }

            Text(title)
                .font(.profileName)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)

            if let line {
                HStack(spacing: Metrics.Spacing.xs) {
                    if state == .settled {
                        Glyph(.tick, size: 13)
                            .foregroundStyle(Palette.ok)
                            .accessibilityLabel("Settled")
                    } else if state == .queued {
                        Glyph(.clock, size: 13)
                            .foregroundStyle(Palette.muted)
                    } else if case .looking = state {
                        Spinner(size: .small)
                            .foregroundStyle(Palette.muted)
                    }
                    Text(line)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }
            }
        }
    }
}
