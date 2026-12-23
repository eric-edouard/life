import LifeMessaging
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// A chat page's foot (§10.5): his Sends standing in for their messages until the page shows them, and Life's open
/// drafts for the chat, dashed. A Send held behind the one going is drawn at 60%; the one going turns solid bubble by
/// bubble as each goes (its `notifications/progress`, never a timer), each bubble leaving as its message lands; one
/// that did not go stays in place, Not sent with its reason and Try again, or May have gone with its app. Each draft of
/// the page (`ChatPageStore.drafts`) is its `DraftCard`, as on the card and matter pages; Edit opens it in the composer.
/// Sent from here, a draft stays where it is (`ChatSends.activeDrafts`, by its card), whatever the page's next read
/// says, its bubbles leaving as each message lands.
struct ChatPageSends: View {
    let target: ChatPageTarget
    let chat: ChatPageChat
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    @Environment(ThreadRequests.self) private var cards
    private var page: ChatPageStore { messaging.page(target) }
    private var sends: ChatSends { messaging.sends(target) }

    var body: some View {
        VStack(spacing: Metrics.Spacing.xs) {
            // Its last message landed: it leaves at once, never fading over the message that replaced it.
            ForEach(sends.outgoing) { one in
                outgoing(one).transition(.identity)
            }
            // One draft card per draft: the same identity from open to sent, so it changes in place. Every draft of the
            // page's chats shows (a person's page: each network's), each as the card, chat and matter pages share it.
            ForEach(draftsShown, id: \.draft.requestForOwner) { shown in
                DraftCard(
                    pageDraft: shown.draft, chat: chat, target: target, active: shown.active,
                    isAnswerable: shown.draft.requestForOwner != changing
                )
                .transition(.identity)
            }
        }
        .padding(.top, Metrics.Spacing.s)
        // An edited message's words landed: his edit stands in for them no more.
        .onChange(of: editedTexts, initial: true) { _, texts in sends.shown(texts: texts) }
    }

    private typealias ShownDraft = (draft: LifeWire.ChatPage.DraftCard, active: ChatSends.ActiveDraftSend?)

    /// The drafts he sent from here, standing in for their messages, then the page's open drafts that are not one of
    /// them; never one he is rewriting by hand in the field (its words are there). One he says what to change stays in
    /// view while he types, its answers off (`changing`), as on the card page.
    private var draftsShown: [ShownDraft] {
        let active = sends.activeDrafts.values.sorted { $0.originalRef < $1.originalRef }
        let sending = Set(active.flatMap { [$0.originalRef, $0.activeRef] })
        let shown: [ShownDraft] =
            active.map { ($0.draft, $0) }
            + page.drafts.filter { !sending.contains($0.requestForOwner) }.map { ($0, nil) }
        let edit = cards.draftEdit(in: target)
        let editing: String? = edit?.isByHand == true ? edit?.ref : nil
        return shown.filter { $0.draft.requestForOwner != editing }
    }

    /// The draft he is saying what to change in the field ("Change something…"): shown, its answers off meanwhile.
    private var changing: String? {
        guard let edit = cards.draftEdit(in: target), !edit.isByHand else { return nil }
        return edit.ref
    }

    /// The words the page shows on each message he is editing.
    private var editedTexts: [MessageRef: String] {
        Dictionary(
            page.messages.filter { sends.edits[$0.id] != nil }.map { ($0.id, $0.text) }, uniquingKeysWith: { a, _ in a }
        )
    }

    // MARK: His Sends

    @ViewBuilder private func outgoing(_ one: ChatSends.Outgoing) -> some View {
        let words = one.card.words.map { text in
            text.isEmpty ? one.card.draft.files?.map(\.name).joined(separator: ", ") ?? text : text
        }
        let look: ChatLook = .of(one.card.draft.channel)
        switch one.phase {
        case .held:
            bubbles(words, look: look, pending: words.map { _ in true }, landed: 0)
        case .going, .sent:
            let confirmed =
                one.phase == .sent
                ? words.count
                : Self.confirmedCount(of: life.state(of: .answer(ref: one.ref ?? "")), total: words.count)
            bubbles(
                words, look: look, pending: words.indices.map { $0 >= confirmed },
                landed: sends.landed(one.ref))
        case .ended(let failure):
            ended(one, words: words, look: look, failure: failure)
        }
    }

    /// Each bubble on his side from the first whose message the page does not show yet (`landed`): pending at 60%
    /// with a small clock; once it went, his sent bubble with its time and tick, as the page will show its message.
    private func bubbles(
        _ words: [String], look: ChatLook, pending: [Bool], landed: Int
    ) -> some View {
        let time = chatTimeOf(life.now(), calendar: .autoupdatingCurrent)
        return VStack(alignment: .trailing, spacing: Metrics.Spacing.xs / 2) {
            ForEach(min(landed, words.count)..<words.count, id: \.self) { i in
                let isPending = pending[i]
                let isLast = i == words.count - 1
                TextBubble(
                    text: words[i], look: look, isMine: true, isLastOfRun: isLast, time: time,
                    delivery: isPending ? nil : .sent, isPending: isPending
                ) { EmptyView() }
                .sendingBubble(words[i], isPending: isPending)
                .transition(.identity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    /// A Send that did not go: the bubbles that went solid, the first that did not with its reason and Try again (the
    /// rest of a run marked "Not sent"), or May have gone with no retry.
    @ViewBuilder private func ended(
        _ one: ChatSends.Outgoing, words: [String], look: ChatLook, failure: ActionFailure
    ) -> some View {
        let delivery = DraftDelivery(.failed(failure, steps: []))
        let went: Int = if case .partlySent(let sent, _) = delivery { sent } else { 0 }
        let time = chatTimeOf(life.now(), calendar: .autoupdatingCurrent)
        VStack(alignment: .trailing, spacing: Metrics.Spacing.xs / 2) {
            ForEach(words.indices, id: \.self) { i in
                if i < went {
                    TextBubble(
                        text: words[i], look: look, isMine: true, isLastOfRun: false, time: time, delivery: .sent
                    ) { EmptyView() }
                } else if delivery == .mayHaveGone {
                    NotSentBubble(
                        text: words[i],
                        outcome: i == words.count - 1
                            ? .mayHaveGone(
                                app: chat.open?.appName ?? NetworkName.name(one.card.draft.channel),
                                open: chat.open?.url)
                            : .restOfRun,
                        look: look)
                } else {
                    NotSentBubble(
                        text: words[i], outcome: i == went ? .notSent(line: failure.reason) : .restOfRun, look: look,
                        canRetry: failure.canTryAgain
                            && messaging.canSend(in: target, through: one.card.draft.channel)
                    ) { Task { await sends.tryAgain(one.id) } }
                }
            }
        }
    }

    /// How many bubbles of `state` are actually confirmed sent (never merely `handed`, which must not draw a tick).
    static func confirmedCount(of state: ActionState<ActionProof>, total: Int) -> Int {
        switch state {
        case .succeeded(let proof, _):
            return proof.isSent ? total : 0
        case .failed(let failure, _):
            if let stopped = failure.stopped { return stopped.sent }
            let isAllConfirmed: Bool = state.steps.contains { step in
                step.kind == .confirmed && step.passedAt != nil && step.detail["part"] == step.detail["of"]
            }
            return isAllConfirmed ? total : 0
        case .idle, .running:
            guard let step = state.steps.first(where: { $0.kind == .confirmed && $0.passedAt != nil }) else {
                return 0
            }
            if step.detail["part"] == step.detail["of"] { return total }
            return step.detail["part"].flatMap(Int.init) ?? 1
        }
    }
}

extension View {
    /// A bubble standing in for a part he sent, as one element: "Sending: …" until its part is confirmed, then
    /// "Sent: …". A label alone would stamp each of its parts (words, time, tick), read three times.
    internal func sendingBubble(_ words: String, isPending: Bool) -> some View {
        accessibilityElement(children: .ignore).accessibilityLabel(isPending ? "Sending: \(words)" : "Sent: \(words)")
    }
}
