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
/// (`ChatSends.activeDrafts`). It draws with the page's own gaps and date line, so a message that takes its place moves
/// nothing.
struct ChatPageSends: View {
    let target: ChatPageTarget
    let chat: ChatPageChat
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    private var page: ChatPageStore { messaging.page(target) }
    private var sends: ChatSends { messaging.sends(target) }

    var body: some View {
        let reply = DraftReply(life: life, target: target)
        let slots = self.slots(reply)
        let firstSent = slots.first { $0.active != nil }?.id
        VStack(spacing: Metrics.Spacing.zero) {
            // Its last message landed: it leaves at once, never fading over the message that replaced it.
            ForEach(sends.standing) { one in
                let isDated = page.opensLine(at: one.sentAt, after: sends.sentBefore(one.id))
                let joins: Bool =
                    !isDated
                    && (one.id != sends.standing.first?.id || continuesRun(one.card.draft.channel, at: one.sentAt))
                if isDated { dateLine(at: one.sentAt) }
                outgoing(one, joins: joins)
                    .padding(.top, joins ? Metrics.Spacing.optical : Metrics.Spacing.row)
                    .appears(Self.launchThenGone, reduced: Self.fadeThenGone)
            }
            ForEach(slots) { slot in
                let sent = slot.id == firstSent ? slot.active : nil
                let isDated = sent.map { page.opensLine(at: $0.sentAt, after: sends.sentBefore(nil)) } ?? false
                let joins: Bool =
                    !isDated && slot.id == slots.first?.id && sends.standing.isEmpty
                    && sent.map { continuesRun($0.draft.draft?.channel, at: $0.sentAt) } ?? false
                if isDated, let sent { dateLine(at: sent.sentAt) }
                draftCard(slot, joins: joins, reply: reply)
                    .padding(.top, joins ? Metrics.Spacing.optical : Metrics.Spacing.row)
                    .appears(
                        slot.active == nil ? Self.launch : Self.launchThenGone,
                        reduced: slot.active == nil ? Self.fadeThenClose : Self.fadeThenGone)
            }
        }
        .motion(Motion.turn, value: slots.map(\.pose))
        .motion(Motion.turn, value: sends.launched)
        // An edited message's words landed: his edit stands in for them no more.
        .onChange(of: editedTexts, initial: true) { _, texts in sends.shown(texts: texts) }
    }

    /// The line his message will have over it (a new day, or an hour of quiet), there from his tap.
    private func dateLine(at date: Date) -> some View {
        let calendar = Calendar.autoupdatingCurrent
        return DateSeparator(
            day: chatDayOf(date, now: life.now(), calendar: calendar), time: chatTimeOf(date, calendar: calendar)
        )
        .appears(LineArrival.comes, reduced: .identity)
    }

    // MARK: Life's drafts

    /// One of Life's drafts at the foot, by the bubble it is drawn in: being written, there, or on its way.
    private struct Slot: Identifiable {
        let id: String
        var writing: DraftReply.Writing?
        var draft: LifeWire.ChatPage.DraftCard?
        var active: ChatSends.ActiveDraftSend?
        /// What moves the foot when it changes.
        var pose: [String] {
            [id, draft?.cardVersion ?? "", active == nil ? "" : "sent", writing?.suggestions == nil ? "" : "suggests"]
        }
    }

    /// Up from the field, as a message he sends; gone, its room closes as it shrinks and fades so nothing jumps.
    private static let launch = AnyTransition.asymmetric(
        insertion: rises,
        removal: AnyTransition(DraftRemoval()).animation(Motion.leave))
    /// Reduced motion: fades in, and closes its room on removal without travel or jump.
    private static let fadeThenClose = AnyTransition.asymmetric(
        insertion: Motion.fade,
        removal: AnyTransition(DraftRemoval(scales: false)).animation(Motion.leave))
    /// Sent, its messages took its place: nothing of it fades over them.
    private static let launchThenGone = AnyTransition.asymmetric(insertion: rises, removal: .identity)
    /// The same under Reduce Motion: it fades in where it stands.
    private static let fadeThenGone = AnyTransition.asymmetric(insertion: Motion.fade, removal: .identity)
    private static let rises = AnyTransition(MessageArrival(way: .fromField)).animation(Motion.turn)

    /// The drafts he sent from here that the page no longer lists, its open drafts in their order (each network's on a
    /// person's page), then the one being written until its draft takes its bubble.
    private func slots(_ reply: DraftReply) -> [Slot] {
        let open = reply.openDrafts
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
        if let writing = reply.writing,
            !open.contains(where: { sends.slot(of: $0.requestForOwner, in: open) == writing.id })
        {
            slots.append(Slot(id: writing.id, writing: writing))
        }
        return slots
    }

    /// One view whatever its slot holds, so the bubble stays the same one.
    private func draftCard(_ slot: Slot, joins: Bool, reply: DraftReply) -> DraftCard {
        if let draft = slot.draft {
            return DraftCard(
                pageDraft: draft, chat: chat, target: target, active: slot.active, continuesRun: joins)
        }
        let writing = slot.writing ?? DraftReply.Writing(id: slot.id, channel: nil, step: UICopy.thinking)
        return DraftCard(writing: writing, chat: chat, target: target, reply: reply)
    }

    /// Whether what he sends now joins his last message on the page.
    private func continuesRun(_ channel: String?, at date: Date) -> Bool {
        page.continuesHisRun(through: channel, now: date)
    }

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
        // Only the newest tells how far it is, as only his newest message will: nothing moves as an earlier one lands.
        let isNewest = one.id == sends.standing.last?.id
        switch one.phase {
        case .held:
            bubbles(words, look: look, pending: words.map { _ in true }, landed: 0, joins: joins, isNewest: isNewest)
        case .going, .sent:
            let confirmed =
                one.phase == .sent
                ? words.count
                : Self.confirmedCount(of: life.state(of: .answer(ref: one.ref ?? "")), total: words.count)
            bubbles(
                words, look: look, pending: words.indices.map { $0 >= max(confirmed, sends.arrived(one.ref)) },
                landed: sends.landed(one.ref), joins: joins, isNewest: isNewest)
        case .ended(let failure):
            ended(one, words: words, look: look, failure: failure)
        }
    }

    /// Each bubble on his side from the first whose message the page does not show yet (`landed`): pending at 60%
    /// until it went, then his sent bubble as the page will show its message, how far they went under them.
    private func bubbles(
        _ words: [String], look: ChatLook, pending: [Bool], landed: Int, joins: Bool, isNewest: Bool
    ) -> some View {
        VStack(alignment: .trailing, spacing: Metrics.Spacing.zero) {
            VStack(alignment: .trailing, spacing: Metrics.Spacing.optical) {
                ForEach(min(landed, words.count)..<words.count, id: \.self) { i in
                    let isPending = pending[i]
                    let isLast = i == words.count - 1
                    TextBubble(
                        text: words[i], look: look, isMine: true, isFirstOfRun: i == 0 && !joins, isLastOfRun: isLast,
                        isPending: isPending
                    ) { EmptyView() }
                    .sendingBubble(words[i], isPending: isPending)
                    .transition(.identity)
                }
            }
            if isNewest {
                MessageCaption(
                    status: pending.contains(true) ? UICopy.sending : MessageCaption.status(.sent), isMine: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    /// A Send that did not go: the bubbles that went solid, the first that did not with its reason, Try again and
    /// Delete (the rest of a run marked "Not sent"), or May have gone with neither.
    @ViewBuilder private func ended(
        _ one: ChatSends.Outgoing, words: [String], look: ChatLook, failure: ActionFailure
    ) -> some View {
        let delivery = DraftDelivery(.failed(failure, steps: []))
        let went: Int = if case .partlySent(let sent, _) = delivery { sent } else { 0 }
        // Those the page shows are not drawn twice; the one that says what went wrong always stays.
        let first = min(sends.landed(one.ref), delivery == .mayHaveGone ? words.count - 1 : went)
        VStack(alignment: .trailing, spacing: Metrics.Spacing.optical) {
            ForEach(max(first, 0)..<words.count, id: \.self) { i in
                if i < went {
                    TextBubble(
                        text: words[i], look: look, isMine: true, isFirstOfRun: i == 0,
                        isLastOfRun: i == words.count - 1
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
                        canRetry: failure.canTryAgain && !sends.isGoing
                            && messaging.canSend(in: target, through: one.card.draft.channel),
                        isFinal: !failure.canTryAgain,
                        delete: { Motion.animate { sends.delete(one.id) } }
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
