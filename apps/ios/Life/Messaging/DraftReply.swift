import LifeMessaging
import LifeThreadState
import LifeWire
import SwiftUI

/// Life drafting a reply for a chat page (`DraftReplyAsk`): whether it can, where it stands and why it failed. The composer
/// starts it, the page's foot shows it; both read it here.
@MainActor struct DraftReply {
    let life: LifeStore
    let target: ChatPageTarget

    private var page: ChatPageStore { life.messaging.page(target) }
    private var sends: ChatSends { life.messaging.sends(target) }

    /// The chat Life can draft a reply for now; nil: a draft is open, something of his is on its way, or the newest isn't held.
    var chat: ChatRef? {
        DraftReplyAsk.chatRef(
            target: target, newest: page.messages.last, hasLater: page.hasLater,
            hasDraft: !page.drafts.isEmpty, hasOutgoing: !sends.outgoing.isEmpty)
    }

    /// The ask in Life's thread: the one started here, else one for this chat still under way.
    var entry: ThreadEntry? {
        guard let chat else { return nil }
        if let id = sends.draftAskID, let entry = life.thread.entries.first(where: { $0.id == id }) { return entry }
        let open = chat.description
        return life.thread.entries.last { entry in
            entry.words == DraftReplyAsk.words && entry.screen?.tab == DraftReplyAsk.tab
                && entry.screen?.open == open && (entry.phase == .sending || entry.phase == .waiting)
        }
    }

    var isDrafting: Bool {
        guard let entry else { return false }
        return entry.phase == .sending || entry.phase == .waiting
            || entry.handed?.contains { $0.running == true } == true
    }

    var failure: String? {
        guard let entry, entry.phase == .failed else { return nil }
        return entry.failure
    }

    func start() {
        guard let chat, !isDrafting else { return }
        page.goToFoot()
        sends.draftAskID = life.thread.ask(DraftReplyAsk.words, screen: DraftReplyAsk.screen(for: chat))
    }

    /// Lets go of the ask: its draft landed, they wrote since, or he read why it failed.
    func forget() { sends.draftAskID = nil }
}

/// Lets a chat page's drafting go when its draft lands or a newer message ends it. On the page, never on a lazy row: a
/// row off screen hears nothing.
struct FollowsDraftReply: ViewModifier {
    let target: ChatPageTarget
    @Environment(LifeStore.self) private var life

    func body(content: Content) -> some View {
        let page = life.messaging.page(target)
        let reply = DraftReply(life: life, target: target)
        content
            .onChange(of: page.drafts.map(\.requestForOwner)) { _, drafts in if !drafts.isEmpty { reply.forget() } }
            .onChange(of: page.messages.last?.id) { if !reply.isDrafting { reply.forget() } }
    }
}
