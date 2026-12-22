import LifeMessaging
import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

/// A draft-ready card notification's tap (spec §9.1): which card, by its push. The notification keeps no chat on disk,
/// so the page reads it in memory before it lands.
struct DraftLandingPresentation: Hashable {
    let pushId: String
    /// Who the draft is for, as the notification's title says; nil: not a chat draft's title.
    let name: String?
    let life: String?
    let client: String?
}

/// While a draft-ready card tap resolves: the chat it opens, as far as it is known (its name in the bar, the spinner
/// under it), then the chat page or the card itself; out of reach, the notice instead of the spinner, read again once
/// reach returns. A card that is not a chat draft, or that can't be read here, opens as every notified card does, whose
/// page says why itself. It goes on only while it is in front: a tap elsewhere closes it (`TabbedPage.isLanding`), and
/// left on its tab it waits for his return.
struct DraftLandingPage: View {
    let presentation: DraftLandingPresentation
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var landing: DraftLanding<NotifiedDraft>?
    @State private var began = Date.now

    var body: some View {
        ZStack {
            if case .outOfReach(let why)? = landing?.state {
                VStack(spacing: Metrics.Spacing.zero) {
                    // The seam's notice, or the read's own words when only the read found Life out of reach.
                    if life.isOutOfReach { MessagingOutOfReach() } else { NoticeBlock(title: why, mark: .mac) }
                }
                .padding(.horizontal, Metrics.Spacing.l).padding(.top, Metrics.Spacing.s)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .transition(Motion.replaces)
            } else {
                PageLoading(since: began)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .modifier(NamedHead(name: presentation.name))
        .task {
            guard landing == nil else { return }
            landing = DraftLanding(read: read, whyOutOfReach: { [life] in life.whyOutOfReach })
        }
        .onChange(of: life.isOutOfReach) { landing?.noteReach() }
        .onChange(of: isTopLayer ? landing?.end : nil) { _, end in
            if let end { land(end) }
        }
    }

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
            door.replace(with: .chatPage(ChatPagePresentation(target: target, name: name, waitingSince: began)))
        case .card:
            door.replace(
                with: .ask(
                    .notification(
                        pushId: presentation.pushId, kept: nil, origin: presentation.life, client: presentation.client))
            )
        }
    }
}

/// The chat page's own bar with only the name known, so the page that takes over changes nothing in it.
private struct NamedHead: ViewModifier {
    let name: String?

    func body(content: Content) -> some View {
        if let name {
            content.toolbar(.hidden, for: .tabBar)
                .chatPageHead(ChatPageHead(faces: [], name: name, subline: ""))
        } else {
            content
        }
    }
}
