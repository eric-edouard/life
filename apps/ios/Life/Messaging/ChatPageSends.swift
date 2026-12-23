import LifeMessaging
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// A chat page's foot (§10.5): his Sends standing in for their messages until the page shows them, and Life's open
/// drafts for the chat, dashed. A Send held behind the one going is drawn at 60%; the one going turns solid bubble by
/// bubble as each goes (its `notifications/progress`, never a timer), each bubble leaving as its message lands; one
/// that did not go stays in place, Not sent with its reason and Try again, or May have gone with its app. Each of Life's
/// drafts is one bubble from his tap on the sparkle to its message (`ChatSends.slot`): it launches from the field while
/// Life writes, holds the draft, and turns solid where it stands, whatever the page's next read says
/// (`ChatSends.activeDrafts`). It draws with the page's own gaps, so a message that takes its place moves nothing.
struct ChatPageSends: View {
    let target: ChatPageTarget
    let chat: ChatPageChat
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    @Environment(ThreadRequests.self) private var cards
    private var page: ChatPageStore { messaging.page(target) }
    private var sends: ChatSends { messaging.sends(target) }

    var body: some View {
        let reply = DraftReply(life: life, target: target)
        let slots = self.slots(reply)
        VStack(spacing: Metrics.Spacing.zero) {
            // Its last message landed: it leaves at once, never fading over the message that replaced it.
            ForEach(sends.outgoing) { one in
                let joins: Bool = one.id != sends.outgoing.first?.id || continuesRun(one.card.draft.channel)
                outgoing(one, joins: joins)
                    .padding(.top, joins ? Metrics.Spacing.optical : Metrics.Spacing.row)
                    .transition(.identity)
            }
            ForEach(slots) { slot in
                let joins: Bool =
                    slot.active != nil && slot.id == slots.first?.id && sends.outgoing.isEmpty
                    && continuesRun(slot.active?.draft.draft?.channel)
                draftCard(slot, joins: joins, stop: reply.stop)
                    .padding(.top, joins ? Metrics.Spacing.optical : Metrics.Spacing.row)
                    .appears(slot.active == nil ? Self.launch : Self.launchThenGone)
            }
        }
        .motion(Motion.turn, value: slots.map(\.pose))
        // An edited message's words landed: his edit stands in for them no more.
        .onChange(of: editedTexts, initial: true) { _, texts in sends.shown(texts: texts) }
    }

    // MARK: Life's drafts

    /// One of Life's drafts at the foot, by the bubble it is drawn in: being written, there, or on its way.
    private struct Slot: Identifiable {
        let id: String
        var writing: DraftReply.Writing?
        var draft: LifeWire.ChatPage.DraftCard?
        var active: ChatSends.ActiveDraftSend?
        /// What moves the foot when it changes.
        var pose: [String] { [id, draft?.cardVersion ?? "", active == nil ? "" : "sent"] }
    }

    /// Up from the field, as a message he sends; gone, it shrinks back and fades.
    private static let launch = AnyTransition.asymmetric(
        insertion: rises,
        removal: .scale(scale: 0.9, anchor: .bottomTrailing).combined(with: .opacity).animation(Motion.leave))
    /// Sent, its messages took its place: nothing of it fades over them.
    private static let launchThenGone = AnyTransition.asymmetric(insertion: rises, removal: .identity)
    private static let rises = AnyTransition.scale(scale: 0.8, anchor: .bottomTrailing)
        .combined(with: .offset(y: Metrics.Spacing.xxl)).combined(with: .opacity).animation(Motion.turn)

    /// The drafts he sent from here that the page no longer lists, its open drafts in their order (each network's on a
    /// person's page), then the one being written until its draft takes its bubble. Never one he rewrites by hand in the
    /// field (its words are there).
    private func slots(_ reply: DraftReply) -> [Slot] {
        let open = reply.openDrafts
        let edit = cards.draftEdit(in: target)
        let editing: String? = edit?.isByHand == true ? edit?.ref : nil
        let active = sends.activeDrafts.values.sorted { $0.originalRef < $1.originalRef }
        let gone = active.filter { sent in
            !open.contains { [sent.originalRef, sent.activeRef].contains($0.requestForOwner) }
        }
        var slots: [Slot] =
            gone.map { Slot(id: sends.slot(of: $0.originalRef, in: open), draft: $0.draft, active: $0) }
            + open.map { draft in
                let sent = sends.activeDraft(draft.requestForOwner)
                return Slot(
                    id: sends.slot(of: sent?.originalRef ?? draft.requestForOwner, in: open),
                    draft: sent?.draft ?? draft, active: sent)
            }
        slots.removeAll { $0.active == nil && $0.draft?.requestForOwner == editing }
        if let writing = reply.writing,
            !open.contains(where: { sends.slot(of: $0.requestForOwner, in: open) == writing.id })
        {
            slots.append(Slot(id: writing.id, writing: writing))
        }
        return slots
    }

    /// One view whatever its slot holds, so the bubble stays the same one.
    private func draftCard(_ slot: Slot, joins: Bool, stop: @escaping () -> Void) -> DraftCard {
        if let draft = slot.draft {
            // The draft he is saying what to change in the field stays in view, its answers off meanwhile.
            let edit = cards.draftEdit(in: target)
            let isChanging: Bool = edit?.isByHand == false && edit?.ref == draft.requestForOwner
            return DraftCard(
                pageDraft: draft, chat: chat, target: target, active: slot.active, isAnswerable: !isChanging,
                continuesRun: joins)
        }
        let writing = slot.writing ?? DraftReply.Writing(id: slot.id, channel: nil, step: UICopy.thinking)
        return DraftCard(writing: writing, chat: chat, target: target, stop: stop)
    }

    /// Whether what he sends now joins his last message on the page.
    private func continuesRun(_ channel: String?) -> Bool { page.continuesHisRun(through: channel, now: life.now()) }

    /// The words the page shows on each message he is editing.
    private var editedTexts: [MessageRef: String] {
        Dictionary(
            page.messages.filter { sends.edits[$0.id] != nil }.map { ($0.id, $0.text) }, uniquingKeysWith: { a, _ in a }
        )
    }

    // MARK: His Sends

    @ViewBuilder private func outgoing(_ one: ChatSends.Outgoing, joins: Bool) -> some View {
        let words = one.card.words.map { text in
            text.isEmpty ? one.card.draft.files?.map(\.name).joined(separator: ", ") ?? text : text
        }
        let look: ChatLook = .of(one.card.draft.channel)
        switch one.phase {
        case .held:
            bubbles(words, look: look, pending: words.map { _ in true }, landed: 0, joins: joins)
        case .going, .sent:
            let confirmed =
                one.phase == .sent
                ? words.count
                : Self.confirmedCount(of: life.state(of: .answer(ref: one.ref ?? "")), total: words.count)
            bubbles(
                words, look: look, pending: words.indices.map { $0 >= confirmed },
                landed: sends.landed(one.ref), joins: joins)
        case .ended(let failure):
            ended(one, words: words, look: look, failure: failure)
        }
    }

    /// Each bubble on his side from the first whose message the page does not show yet (`landed`): pending at 60%
    /// with a small clock; once it went, his sent bubble with its time and tick, as the page will show its message.
    private func bubbles(
        _ words: [String], look: ChatLook, pending: [Bool], landed: Int, joins: Bool
    ) -> some View {
        let time = chatTimeOf(life.now(), calendar: .autoupdatingCurrent)
        return VStack(alignment: .trailing, spacing: Metrics.Spacing.optical) {
            ForEach(min(landed, words.count)..<words.count, id: \.self) { i in
                let isPending = pending[i]
                let isLast = i == words.count - 1
                TextBubble(
                    text: words[i], look: look, isMine: true, isFirstOfRun: i == 0 && !joins, isLastOfRun: isLast,
                    time: time,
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
        VStack(alignment: .trailing, spacing: Metrics.Spacing.optical) {
            ForEach(words.indices, id: \.self) { i in
                if i < went {
                    TextBubble(
                        text: words[i], look: look, isMine: true, isFirstOfRun: i == 0,
                        isLastOfRun: i == words.count - 1,
                        time: time, delivery: .sent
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
