import LifeMessaging
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Life drafting a reply for a chat page (`DraftReplyAsk`): whether it can, where it stands and why it failed, and the
/// drafts open there. The composer starts it, the page's foot shows it; both read it here.
@MainActor struct DraftReply {
    let life: LifeStore
    let target: ChatPageTarget

    /// The draft Life writes now, as its bubble shows it.
    struct Writing {
        /// The bubble's own id, which the draft keeps (`ChatSends.slot`).
        let id: String
        /// The network it goes through; its bubble takes its colours.
        let channel: String?
        let step: String
        /// Nothing obvious to write: what it could be about, up to three (none: only his own words). Nil while Life writes.
        var suggestions: [LifeBlock.Question.Answer]?
    }

    private var page: ChatPageStore { life.messaging.page(target) }
    private var sends: ChatSends { life.messaging.sends(target) }

    /// The page's drafts as he has them: never one he discarded, whatever a read under way still says. The one list the
    /// foot, the sparkle and the "Draft ready" pill read. One his own message takes the place of is out from his tap.
    var openDrafts: [LifeWire.ChatPage.DraftCard] {
        page.drafts.filter {
            !life.isDraftDiscarded($0.requestForOwner, cardVersion: $0.cardVersion, options: $0.options)
                && !sends.takesPlace(of: $0.requestForOwner)
        }
    }

    /// Those that still wait on him: a scheduled one is dealt with, and stays whatever he writes meanwhile.
    var waitingDrafts: [LifeWire.ChatPage.DraftCard] { openDrafts.filter { $0.scheduledFor == nil } }

    /// The drafts his message `card` takes the place of: Life withdraws each once it goes.
    func replaced(by card: OwnerComposedMessage) -> Set<String> {
        guard card.draft.replacesMessage == nil, card.draft.reaction == nil else { return [] }
        return Set(
            waitingDrafts.filter { $0.draft?.isNewMessage == true && $0.draft?.channel == card.draft.channel }
                .map(\.requestForOwner))
    }

    /// A draft he has not dealt with: not one he is sending, nor one open in the field, nor one that came after his Stop.
    var hasWaitingDraft: Bool {
        let editing = life.cards.draftEdit(in: target)?.ref
        return waitingDrafts.contains {
            sends.activeDraft($0.requestForOwner) == nil && $0.requestForOwner != editing
                && !sends.lateDrafts.contains($0.requestForOwner)
        }
    }

    /// The chat Life can draft a reply for now; nil: a draft is open, something of his is on its way, or the newest isn't held.
    var chat: ChatRef? {
        DraftReplyAsk.chatRef(
            target: target, newest: page.messages.last, hasLater: page.hasLater,
            hasDraft: !waitingDrafts.isEmpty, hasOutgoing: !sends.outgoing.isEmpty)
    }

    /// The ask in Life's thread: the one this page follows, else one for this chat still under way that it did not end.
    var entry: ThreadEntry? {
        if let id = sends.draftAskID { return life.thread.entries.first { $0.id == id } }
        guard let open = (target.chatRef ?? page.messages.last?.chat)?.description else { return nil }
        return life.thread.entries.last { entry in
            entry.screen?.tab == DraftReplyAsk.tab
                && entry.screen?.open == open && Self.isUnderWay(entry) && !sends.endedAsks.contains(entry.id)
        }
    }

    private static func isUnderWay(_ entry: ThreadEntry) -> Bool {
        entry.phase == .sending || entry.phase == .waiting || entry.handed?.contains { $0.running == true } == true
    }

    /// Its answer ended and its draft is on its way to the page.
    var isLanding: Bool { entry.map { $0.phase == .answered && !Self.isUnderWay($0) } ?? false }
    var isDrafting: Bool { entry.map { Self.isUnderWay($0) || $0.phase == .answered } ?? false && !isAnsweredInThread }

    /// He answered its question in Life's thread: that answer's draft is not this ask's, and this page is done with it.
    var isAnsweredInThread: Bool {
        guard isLanding, suggestions == nil, let entry else { return false }
        return !entry.hasCard && !life.thread.questions(in: entry).isEmpty
    }

    /// He is saying in the composer what it should be about.
    var isSayingWhat: Bool { life.cards.draftEdit(in: target)?.kind == .toWrite }
    func stopSayingWhat() { if isSayingWhat { life.cards.cancelDraftEdit(in: target) } }

    /// What the bubble shows while Life writes; nil once it does not.
    var writing: Writing? {
        guard isDrafting, let entry else { return nil }
        return Writing(
            id: sends.askSlot ?? ChatSends.slot(of: entry.id),
            channel: (target.chatRef ?? page.messages.last?.chat)?.source, step: step(of: entry),
            suggestions: suggestions)
    }

    /// Life's question, when its answer brought no draft: the ideas he can tap.
    private var question: AskedQuestion? {
        guard let entry, !entry.hasCard, !Self.isUnderWay(entry) else { return nil }
        return life.thread.questions(in: entry).first { $0.state == .open }
    }
    var suggestions: [LifeBlock.Question.Answer]? {
        question.map { Array($0.question.answers.prefix(3)) } ?? (sends.isAskEmpty ? [] : nil)
    }

    /// What he picked, or said in his own words: Life writes that, in the same bubble.
    func write(about words: String) {
        guard let chat = target.chatRef ?? page.messages.last?.chat else { return }
        let screen = DraftReplyAsk.screen(for: chat)
        page.goToFoot()
        guard let entry, let question else {
            // An answer as a pick is: Life never takes it as his ask to send at once.
            sends.asked(life.thread.ask(words, screen: screen, key: LifeThread.tapKey()), inPlace: true)
            return
        }
        let before = Set(life.thread.entries.map(\.id))
        guard life.thread.answerOpenQuestion(question.id, in: entry, with: words, screen: screen) else { return }
        sends.asked(life.thread.entries.last { !before.contains($0.id) }?.id, inPlace: true)
    }

    /// An answer with no draft on its way and nothing to pick still never leaves him with nothing.
    func landed() {
        guard let entry, suggestions == nil else { return }
        entry.hasCard || isAnsweredInThread ? forget() : sends.askEndedEmpty()
    }

    /// Life's step. Before it has one, "Thinking…": the thread's "Sending…" would read as his message going.
    private func step(of entry: ThreadEntry) -> String {
        if entry.phase == .waiting { return UICopy.waitingForComputer }
        guard let live = life.thread.live[entry.id] else { return UICopy.thinking }
        switch live.stage {
        case .queued: return UICopy.queuedAsk
        case .reconnecting: return "Reconnecting…"
        case .offline: return PhoneCopy.offline
        case .sending, .received: return UICopy.thinking
        case .thinking:
            guard let step = live.step else { return UICopy.thinking }
            return step.what.isEmpty ? step.verb : "\(step.verb) \(step.what)"
        }
    }

    var failure: String? {
        guard let entry, entry.phase == .failed else { return nil }
        return entry.failure
    }

    func start() {
        guard let chat, !isDrafting else { return }
        // A draft he just discarded goes now: its Undo must not bring it back beside the new one.
        for draft in page.drafts { life.endDiscardUndo(of: draft.requestForOwner) }
        page.goToFoot()
        sends.asked(life.thread.ask(DraftReplyAsk.words, screen: DraftReplyAsk.screen(for: chat)))
    }

    /// Lets go of the ask: its draft landed, a newer message came, or he read why it failed.
    func forget() { sends.endAsk() }

    /// His Stop: the bubble goes at once and Life stops. A draft that lands all the same is not shown as new.
    func stop() {
        guard let entry else { return }
        if sends.draftAskID == nil { sends.asked(entry.id) }
        sends.endAsk(isStopped: true)
        life.thread.drop(waiting: entry.id)
        guard entry.phase == .sending else { return }
        let thread = life.thread
        Task { await thread.stop(entry.id) }
    }
}

/// Keeps a chat page's drafting and its drafts together: each read of the page is noted (what is new, which bubble it
/// lands in), and the ask is let go when its draft lands or a newer message ends it; one that ended with none suggests. On the page,
/// never on a lazy row: a row off screen hears nothing.
struct FollowsDraftReply: ViewModifier {
    let target: ChatPageTarget
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    /// How long an answered ask waits for its draft: the page hears of it a moment later.
    private static let landing: Duration = .seconds(4)

    func body(content: Content) -> some View {
        let page = messaging.page(target)
        let sends = messaging.sends(target)
        let reply = DraftReply(life: life, target: target)
        content
            .onChange(of: page.read.value == nil ? nil : page.drafts, initial: true) { _, drafts in
                guard let drafts else { return }
                sends.reads(drafts)
            }
            .onChange(of: page.messages.last?.id) {
                if page.messages.last?.fromMe == false { sends.newestChanged() }
                // The chat moved on, and what Life suggested with it; never under the words he is saying.
                if !reply.isDrafting || (reply.suggestions != nil && !reply.isSayingWhat) { reply.forget() }
            }
            // An ask begun before this page was drawn (another launch): its bubble is this page's too.
            .onChange(of: reply.entry?.id, initial: true) { _, ask in
                if sends.draftAskID == nil, let ask { sends.asked(ask) }
            }
            .onChange(of: reply.isAnsweredInThread, initial: true) { _, isAnswered in
                if isAnswered { reply.forget() }
            }
            // Its bubble went (a draft landed, or its question was answered elsewhere): nothing left to say here.
            .onChange(of: reply.suggestions == nil, initial: true) { _, isGone in
                if isGone { reply.stopSayingWhat() }
            }
            .task(id: reply.isLanding && reply.suggestions == nil) {
                guard reply.isLanding, reply.suggestions == nil else { return }
                do { try await Task.sleep(for: Self.landing) } catch { return }
                reply.landed()
            }
    }
}
