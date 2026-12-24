import LifeMessaging
import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

/// A tap whose chat one read names: a draft-ready card notification's (spec §9.1; which card, by its push, since the
/// notification keeps no chat on disk), or a `msg:` ref's (`MessagingStore.chatHolding`).
struct DraftLandingPresentation: Hashable {
    enum Subject: Hashable {
        /// `name`: who the draft is for, as the notification's title says; nil: not a chat draft's title.
        case draft(pushId: String, name: String?)
        case message(MessageRef)
    }

    let subject: Subject
    let life: String?
    let client: String?

    var name: String? { if case .draft(_, let name) = subject { name } else { nil } }
    var message: MessageRef? { if case .message(let message) = subject { message } else { nil } }
    /// It opens on Messaging, where its chat page will be: a titled draft's, or a message's.
    var isOnMessaging: Bool { name != nil || message != nil }
}

/// While such a tap resolves: the chat it opens, as far as it is known (a draft's name in the bar, the spinner under
/// it), then the chat page; else what the tap stands for, whose page says why itself: the card, or the message's
/// evidence in the same place. A draft's out of reach shows the notice instead of the spinner, read again once reach
/// returns or on Try again. It goes on only while it is in front: a link or push elsewhere closes it
/// (`TabbedPage.isLanding`), and left on its tab it waits for his return. Back closes it: a late answer does nothing.
struct DraftLandingPage: View {
    let presentation: DraftLandingPresentation
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(\.pageID) private var pageID
    @State private var landing: DraftLanding<NotifiedDraft>?
    @State private var began = Date.now

    var body: some View {
        ZStack {
            if isOutOfReach, presentation.message == nil {
                PageLoadNotice.unreachable(isDisabled: life.isOutOfReach) { landing?.noteReach() }
                    .padding(.horizontal, Metrics.Spacing.l)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                    .transition(Motion.replaces)
            } else {
                PageLoading(since: began)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(presentation.isOnMessaging ? .hidden : .automatic, for: .tabBar)
        .modifier(NamedHead(name: presentation.name))
        .task {
            guard landing == nil else { return }
            landing = DraftLanding(read: read, whyOutOfReach: { [life] in life.whyOutOfReach })
        }
        .onChange(of: life.isOutOfReach) { landing?.noteReach() }
        .onChange(of: isTopLayer ? end : nil) { _, end in
            if let end { land(end) }
        }
    }

    private var isOutOfReach: Bool { if case .outOfReach? = landing?.state { true } else { false } }

    /// Where it goes on now. A message out of reach doesn't wait: its evidence page says so itself.
    private var end: NotifiedDraft? { isOutOfReach && presentation.message != nil ? .card : landing?.end }

    private func read() async throws -> NotifiedDraft? {
        let pushId: String
        switch presentation.subject {
        case .message(let message):
            return try await messaging.chatHolding(message).map { NotifiedDraft.chat(.chat($0.chat), name: $0.name) }
        case .draft(let id, _): pushId = id
        }
        switch await life.lookUpNotifiedCard(pushId: pushId, life: presentation.life, client: presentation.client) {
        case .found(let ownerRequest): return NotifiedDraft.of(ownerRequest)
        case .unreachable: throw MCPError.unreachable
        case .notFound, .unreadableCard, .failed: return nil
        }
    }

    /// A draft's tap came from outside and takes its tab; a message's lands where its page stands, the pages under it
    /// kept.
    private func land(_ to: NotifiedDraft) {
        switch (to, presentation.subject) {
        case let (.chat(target, name), .draft):
            door.replace(
                with: .chatPage(
                    ChatPagePresentation(target: target, name: name, waitingSince: began, revealsDraft: true)))
        case let (.fix(request), _):
            door.closeAll(in: .life, animated: false)
            door.openFix(of: request)
        case let (.card, .draft(pushId, _)):
            door.replace(
                with: .ask(
                    .notification(pushId: pushId, kept: nil, origin: presentation.life, client: presentation.client))
            )
        case let (.chat(target, name), .message(message)):
            let chat = ChatPagePresentation(target: target, name: name, around: message, waitingSince: began)
            door.swap(pageID, for: .chatPage(chat))
        case let (.card, .message(message)):
            let evidence = AskPresentation.evidence(
                message.description, origin: presentation.life, client: presentation.client)
            door.swap(pageID, for: .ask(evidence))
        }
    }
}

/// The chat page's own bar with only the name known, its initial where the picture will come: the name of a chat with
/// one person stays in place as the page takes over.
private struct NamedHead: ViewModifier {
    let name: String?

    func body(content: Content) -> some View {
        if let name {
            content
                .chatPageHead(
                    ChatPageHead(faces: ChatFace.of(nil, name: name, kind: nil).faces, name: name, subline: ""))
        } else {
            content
        }
    }
}
