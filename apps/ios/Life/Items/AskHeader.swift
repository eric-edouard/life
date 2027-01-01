import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// The Ask screen's head: whom it is about, its title, optional matter link directly beneath, and where it stands.
struct AskHeader: View {
    struct MatterLine {
        let name: String
        let zoomSource: String
        let onOpen: () -> Void
    }

    let requestForOwner: RequestForOwner?
    /// The card as last open, once Life's read no longer holds it.
    let keptRequest: RequestForOwner?
    let look: AskLook?
    let title: String
    /// Directly under the title (`"Part of <name> ↗"`): nil draws nothing and adds no gap.
    var matter: MatterLine?
    let state: ItemState
    /// Where it stands (`CardFullScreenView.stateBadgeLine`); nil: nothing under the title.
    let line: String?
    /// His answer runs: the line that stood keeps its room, so nothing under it moves as he taps.
    var isAnswering = false
    @State private var stood: String?
    /// A step he ended (`RequestThreadItem.ended`): drawn as its own settled block in place of `line`.
    var ended: RequestThreadItem.Ended?
    /// How his admin command went wrong, in the same block as a done step.
    var trouble: AnswerOutcome?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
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

            if let matter {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(title)
                        .font(.profileName)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)

                    ChatLinkRow(title: matter.name, lead: "Part of", onOpen: matter.onOpen)
                        .pageZoomSource(matter.zoomSource)
                }
            } else {
                Text(title)
                    .font(.profileName)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }

            if let ended {
                NoticeBlock(
                    title: ended.label, message: ended.when.map { $0.prefix(1).uppercased() + $0.dropFirst() },
                    mark: ended.isDropped ? .close : .tick
                )
                .padding(.top, Metrics.Spacing.s)
            } else if let title = trouble?.title {
                NoticeBlock(title: title, message: trouble?.detail)
                    .padding(.top, Metrics.Spacing.s)
            } else if let shown = line ?? (isAnswering ? stood : nil) {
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
                    Text(shown)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }
                .heldOutOfSight(line == nil)
            }
        }
        .stands(as: "card's head")
        .onChange(of: line, initial: true) { _, now in if now != nil || !isAnswering { stood = now } }
    }
}
