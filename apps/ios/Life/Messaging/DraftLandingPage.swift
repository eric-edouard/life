import LifeMessaging
import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

/// A draft-ready card notification's tap (spec §9.1): which card, by its push. The notification keeps no chat on disk,
/// so the page reads it in memory before it lands.
struct DraftLandingPresentation: Hashable {
    let pushId: String
    let life: String?
    let client: String?
}

/// While a draft-ready card tap resolves: the resolving skeleton, then the chat page or the card itself; out of reach,
/// Messaging's out-of-reach notice over the skeleton, read again once reach returns. A card that is not a chat draft,
/// or that can't be read here, opens as every notified card does, whose page says why itself.
struct DraftLandingPage: View {
    let presentation: DraftLandingPresentation
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var landing: DraftLanding<NotifiedDraft>?

    var body: some View {
        Group {
            if case .outOfReach(let why)? = landing?.state {
                VStack(spacing: Metrics.Spacing.zero) {
                    // The seam's notice, or the read's own words when only the read found Life out of reach.
                    if life.isOutOfReach { MessagingOutOfReach() } else { NoticeBlock(title: why, mark: .mac) }
                    PageLoadingSkeleton(kind: .ask, status: "Waiting for your Mac…")
                        .padding(.horizontal, Metrics.Spacing.l)
                }
                .padding(.top, Metrics.Spacing.s)
            } else {
                PageLoadingSkeleton(
                    kind: .ask,
                    status: life.isOutOfReach ? "Connecting to your Mac…" : "Loading request…"
                )
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.top, Metrics.Spacing.s)
            }
        }
        .task {
            guard landing == nil else { return }
            landing = DraftLanding(read: read, whyOutOfReach: { [life] in life.whyOutOfReach })
        }
        .onChange(of: life.isOutOfReach) { landing?.noteReach() }
        .onChange(of: settled) { _, settled in
            if let settled { land(settled) }
        }
    }

    /// Where the page goes on, once the landing ends (`DraftLanding.end`).
    private var settled: NotifiedDraft? { landing?.end }

    private func read() async throws -> NotifiedDraft? {
        switch await life.lookUpNotifiedCard(
            pushId: presentation.pushId, life: presentation.life, client: presentation.client)
        {
        case .found(let ownerRequest): return NotifiedDraft.of(ownerRequest)
        case .unreachable: throw MCPError.unreachable
        case .notFound, .unreadableCard, .failed: return nil
        }
    }

    private func land(_ to: NotifiedDraft) {
        switch to {
        case .chat(let target, let name):
            door.replace(with: .chatPage(ChatPagePresentation(target: target, name: name)))
        case .card:
            door.replace(
                with: .ask(
                    .notification(
                        pushId: presentation.pushId, kept: nil, origin: presentation.life, client: presentation.client))
            )
        }
    }
}
