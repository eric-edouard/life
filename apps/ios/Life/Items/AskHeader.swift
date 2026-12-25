import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// The Ask screen's head: its matter's link, whom it is about, its title, and where it stands.
struct AskHeader: View {
    let requestForOwner: RequestForOwner?
    /// The card as last open, once Life's read no longer holds it.
    let keptRequest: RequestForOwner?
    let look: AskLook?
    let title: String
    let state: ItemState
    /// Where it stands (`CardFullScreenView.stateBadgeLine`); nil: nothing under the title.
    let line: String?
    /// A step he ended (`RequestThreadItem.ended`): drawn as its own settled block in place of `line`.
    var ended: RequestThreadItem.Ended?
    /// How his admin command went wrong, in the same block as a done step.
    var trouble: AnswerOutcome?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(LifeReachability.self) private var reachability
    @Environment(ThreadRequests.self) private var cards
    @State private var zoomScope = UUID()

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            // Easy one-tap jump from any Ask into its full-screen Matter view.
            if let matterId = requestForOwner?.matterID ?? keptRequest?.matterID {
                let matterName =
                    requestForOwner?.shownMatter?.name ?? keptRequest?.shownMatter?.name ?? GlanceCopy.matter
                MatterBreadcrumbLink(title: matterName) {
                    door?.open(
                        .matter(
                            MatterPresentation(
                                matterId: matterId, title: matterName,
                                origin: reachability.pairedOrigin?.absoluteString,
                                client: reachability.pairedClientID,
                                pairing: cards.pairing)),
                        zoom: .from(zoomID(zoomScope)))
                }
                .pageZoomSource(zoomID(zoomScope))
            }

            // Only show a real person's face or network mark when meaningful (never a generic icon disc).
            // A draft names its chat in its head, a person check its person in its identity row.
            if requestForOwner?.draft == nil,
                !(requestForOwner?.group == .guessedPerson && requestForOwner?.networkIdentity != nil)
            {
                if case .party(let party)? = look?.face {
                    HStack(spacing: Metrics.Spacing.s) {
                        Face(party: party, size: Metrics.Spacing.xl)
                        Text(party.name)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    }
                } else if case .network(let network)? = look?.face {
                    HStack(spacing: Metrics.Spacing.s) {
                        NetworkMark(network: network, size: Metrics.Spacing.l)
                        Text(NetworkName.name(network))
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    }
                }
            }

            Text(title)
                .font(.profileName)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)

            if let ended {
                NoticeBlock(
                    title: ended.label, message: ended.when.map { $0.prefix(1).uppercased() + $0.dropFirst() },
                    mark: ended.isDropped ? .close : .tick
                )
                .padding(.top, Metrics.Spacing.s)
            } else if let title = trouble?.title {
                NoticeBlock(title: title, message: trouble?.detail)
                    .padding(.top, Metrics.Spacing.s)
            } else if let line {
                HStack(spacing: Metrics.Spacing.xs) {
                    if state == .settled {
                        Glyph(.tick, size: 13)
                            .foregroundStyle(Palette.ok)
                            .accessibilityLabel(UICopy.settled)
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
