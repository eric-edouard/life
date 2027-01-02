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
/// (`ChatSends.activeDrafts`). It draws with the page's own gaps, so a message that takes its place moves nothing: from
/// his tap on the whole foot stands still. Its last message there, how far it went takes the place of its buttons, whose
/// room goes, and any date line comes, only as something new moves the chat (`ChatSends.rested`).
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
        DraftRoom(
            number: sends.draftRoom, isKept: sends.keepsDraftRoom, ended: sends.draftRoomsEnded,
            hasDrafts: !slots.isEmpty
        ) {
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
            }
            ClosingRoom(count: slots.count) {
                VStack(spacing: Metrics.Spacing.zero) {
                    ForEach(slots) { slot in
                        let sent = slot.id == firstSent ? slot.active : nil
                        // Joined to his last message before he sends as after, so his tap moves nothing.
                        let at = sent?.sentAt ?? life.now()
                        let joins: Bool =
                            slot.id == slots.first?.id && sends.standing.isEmpty
                            && !page.opensLine(at: at, after: sends.sentBefore(nil))
                            && continuesRun(slot.draft?.draft?.channel, at: at)
                        let isAllLanded = slot.active.map(sends.isAllLanded) ?? false
                        draftCard(slot, joins: joins, reply: reply)
                            .padding(
                                .top,
                                isAllLanded
                                    ? Metrics.Spacing.zero : joins ? Metrics.Spacing.optical : Metrics.Spacing.row
                            )
                            .appears(
                                slot.active == nil ? launch : isAllLanded ? Self.rowCloses : Self.launchThenGone,
                                reduced: slot.active == nil || isAllLanded ? Self.fadeThenClose : Self.fadeThenGone)
                    }
                }
            }
        }
        .motion(Motion.turn, value: sends.draftRoomsEnded)
        .motion(Motion.turn, value: slots.map(\.pose))
        .motion(Motion.turn, value: sends.launched)
        // A new draft or a message of his own takes the foot.
        .onChange(of: slots.contains { !$0.isRested } || !sends.standing.isEmpty) { _, isTaken in
            if isTaken { sends.endRest() }
        }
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
        /// Every message of it shows, and nothing came after them.
        var isRested = false
        /// What moves the foot when it changes.
        var pose: [String] {
            [id, draft?.cardVersion ?? "", active == nil ? "" : "sent", writing?.suggestions == nil ? "" : "suggests"]
        }
    }

    /// Up from the field, as a message he sends; gone, it shrinks and fades as its room closes (`ClosingRoom`).
    private var launch: AnyTransition {
        .asymmetric(insertion: Self.rises, removal: AnyTransition(DraftRemoval(sends: sends)).animation(Motion.leave))
    }
    /// Reduced motion: fades in and out, without travel.
    private static let fadeThenClose = AnyTransition.asymmetric(
        insertion: Motion.fade,
        removal: AnyTransition(DraftRemoval(scales: false)).animation(Motion.leave))
    /// Sent, its messages took its place: nothing of it fades over them.
    private static let launchThenGone = AnyTransition.asymmetric(insertion: rises, removal: .identity)
    /// Every message of it shows: its row, all that is left, fades as its room closes (`ClosingRoom`).
    private static let rowCloses = AnyTransition.asymmetric(
        insertion: rises, removal: AnyTransition(DraftRemoval(scales: false)).animation(Motion.leave))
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
        if slots.isEmpty, sends.standing.isEmpty, let rested = sends.rested {
            slots = [
                Slot(
                    id: sends.slot(of: rested.originalRef, in: open), draft: rested.draft, active: rested,
                    isRested: true)
            ]
        }
        return slots
    }

    /// One view whatever its slot holds, so the bubble stays the same one.
    private func draftCard(_ slot: Slot, joins: Bool, reply: DraftReply) -> DraftCard {
        if let draft = slot.draft {
            return DraftCard(
                pageDraft: draft, chat: chat, target: target, active: slot.active, continuesRun: joins,
                rested: slot.isRested
                    ? page.shown.last.flatMap { page.delivery(of: $0.message) }.flatMap(MessageCaption.status)
                        ?? GlanceCopy.sent : nil)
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
        switch one.phase {
        case .held:
            bubbles(one, look: look, joins: joins) { _ in true }
        case .going, .sent:
            let confirmed =
                one.phase == .sent
                ? words.count
                : Self.confirmedCount(of: life.state(of: .answer(ref: one.ref ?? "")), total: words.count)
            bubbles(one, look: look, joins: joins) { $0 >= max(confirmed, sends.arrived(one.ref)) }
                .transition(.identity)
        case .ended(let failure):
            // In the place of the bubbles that were going, at once: they never blink.
            ended(one, words: words, look: look, failure: failure).transition(.identity)
        }
    }

    /// Each message on his side the page does not show yet, exactly as it will: pending at 60% until its bubble went.
    /// Only the newest Send tells how far it is, as only his newest message will: nothing moves as an earlier one lands.
    private func bubbles(
        _ one: ChatSends.Outgoing, look: ChatLook, joins: Bool, waits: @escaping (Int) -> Bool
    ) -> some View {
        let parts = one.card.parts
        let left = sends.left(of: one)
        return VStack(alignment: .trailing, spacing: Metrics.Spacing.zero) {
            VStack(alignment: .trailing, spacing: Metrics.Spacing.optical) {
                ForEach(left) { part in
                    let isPending = waits(part.bubble)
                    message(
                        part, look: look, opensRun: part.id == 0 && !joins, closesRun: part.id == parts.count - 1,
                        quote: part.id == 0 ? quote(in: one.card) : nil,
                        formatting: chat.takes(in: one.card.chat)?.formatting,
                        translation: sentTranslation(
                            for: one.card.draft, bubble: part.bubble, original: part.words, look: look)
                    )
                    .opacity(isPending ? Metrics.Opacity.pending : 1)
                    .sendingBubble(part.words.isEmpty ? part.file?.name ?? "" : part.words, isPending: isPending)
                    .transition(.identity)
                }
            }
            if one.id == sends.standing.last?.id {
                MessageCaption(
                    status: left.contains { waits($0.bubble) } ? UICopy.sending : MessageCaption.status(.sent),
                    isMine: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    /// One message he sends, in the bubbles and at the size `MessageRow` gives it: its file, its quote, its words.
    private func message(
        _ part: OwnerComposedMessage.Part, look: ChatLook, opensRun: Bool, closesRun: Bool, quote: MessageQuote?,
        formatting: [String]? = nil, translation: ChatTranslation? = nil
    ) -> some View {
        let isCaptioned = !look.isCaptionApart && !part.words.isEmpty && part.file?.isPictured == true
        return VStack(alignment: .trailing, spacing: Metrics.Spacing.optical) {
            if let file = part.file, !isCaptioned {
                fileBubble(file, look: look, opensRun: opensRun, closesRun: closesRun && part.words.isEmpty)
            }
            if !part.words.isEmpty {
                TextBubble(
                    text: part.words, look: look, isMine: true,
                    isFirstOfRun: opensRun && (part.file == nil || isCaptioned),
                    isLastOfRun: closesRun, quote: quote, formatting: formatting,
                    translation: translation
                ) {
                    if isCaptioned, let file = part.file { fileBubble(file, look: look, isCaptioned: true) }
                }
            }
        }
    }

    private func sentTranslation(
        for draft: OwnerComposedMessage.Draft, bubble i: Int, original: String, look: ChatLook
    ) -> ChatTranslation? {
        let raw =
            draft.translations.flatMap { $0.indices.contains(i) ? $0[i] : nil }
            ?? (i == 0 ? draft.translation : nil)
        guard let text = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty, text != original else {
            return nil
        }
        let into = messaging.list.read.value?.owner.translateInto ?? "en"
        return ChatTranslation(
            translation: ChatMessage.Translation(into: into, text: text), original: original, ink: look.ink(.sent))
    }

    private func fileBubble(
        _ file: OwnerComposedMessage.File, look: ChatLook, opensRun: Bool = true, closesRun: Bool = true,
        isCaptioned: Bool = false
    ) -> some View {
        let picture = Thumbnails.image(file.upload)
        // Life tells no size for a HEIC: its message is a square.
        let size = file.type.hasPrefix("image/hei") ? nil : picture?.size
        return FileBubble(
            kind: file.kind, name: file.name, size: file.size, look: look, isMine: true, isFirstOfRun: opensRun,
            isLastOfRun: closesRun, decodedThumb: picture, isCaptioned: isCaptioned,
            tile: ChatTile.size(
                width: size.map { Int($0.width) }, height: size.map { Int($0.height) }, side: Metrics.Chat.thumb))
    }

    /// The message it replies to, as its own will quote it.
    private func quote(in card: OwnerComposedMessage) -> MessageQuote? {
        guard let id = card.draft.onMessage,
            let message = page.messages.first(where: { $0.id == MessageRef(source: card.draft.channel, id: id) })
        else { return nil }
        let words = message.text.isEmpty ? message.files.first.map { ChatPage.word(of: $0.kind) } ?? "" : message.text
        return MessageQuote(sender: message.fromMe ? GlanceCopy.you : message.sender?.name, preview: words)
    }

    /// A Send that did not go: the bubbles that went solid, the first that did not with its reason, Try again and
    /// Delete (the rest of a run marked "Not sent"), or May have gone with neither.
    @ViewBuilder private func ended(
        _ one: ChatSends.Outgoing, words: [String], look: ChatLook, failure: ActionFailure
    ) -> some View {
        let delivery = DraftDelivery(.failed(failure, steps: []))
        let went: Int =
            switch delivery {
            case .partlySent(let sent, _), .mayHaveGone(let sent): sent
            default: 0
            }
        // Those the page shows are not drawn twice; the one that says what went wrong always stays.
        let first = min(sends.landed(one.ref), delivery.isMayHaveGone ? words.count - 1 : went)
        VStack(alignment: .trailing, spacing: Metrics.Spacing.optical) {
            ForEach(max(first, 0)..<words.count, id: \.self) { i in
                if i < went {
                    TextBubble(
                        text: words[i], look: look, isMine: true, isFirstOfRun: i == 0,
                        isLastOfRun: i == words.count - 1,
                        formatting: chat.takes(in: one.card.chat)?.formatting,
                        translation: sentTranslation(for: one.card.draft, bubble: i, original: words[i], look: look)
                    ) { EmptyView() }
                } else if delivery.isMayHaveGone {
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
                        recovery: failure.canTryAgain
                            ? failure.automationTarget?.known.map(SendRecovery.allowAutomation) : nil,
                        delete: { Motion.animate { sends.delete(one.id) } }
                    ) {
                        let drafts = DraftReply(life: life, target: target).replaced(by: one.card)
                        Task { await sends.tryAgain(one.id, over: drafts) }
                    }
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
            guard let step = state.steps.first(where: { $0.kind == .confirmed && $0.passedAt != nil }) else {
                return 0
            }
            if step.detail["part"] == step.detail["of"] { return total }
            return step.detail["part"].flatMap(Int.init) ?? 1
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

extension OwnerComposedMessage.File {
    /// Drawn as a tile, its words its caption.
    fileprivate var isPictured: Bool { kind == .photo || kind == .video }

    fileprivate var kind: FileKind {
        switch type {
        case let type where type.hasPrefix("image/"): .photo
        case let type where type.hasPrefix("video/"): .video
        case let type where type.hasPrefix("audio/"): .audio
        case "application/pdf": .pdf
        default: .document
        }
    }
}

/// The foot: his messages over Life's drafts. A draft his message takes the place of leaves its room to it: his stands at
/// its top, and the rest stays empty under it until the room is given back (`ChatSends.keepsDraftRoom`), in one glide.
private struct DraftRoom: Layout {
    let number: Int
    let isKept: Bool
    let ended: Int
    let hasDrafts: Bool
    /// Follows `ended`: behind it while a room closes.
    private var closed: CGFloat
    var animatableData: CGFloat {
        get { closed }
        set { closed = newValue }
    }

    init(number: Int, isKept: Bool, ended: Int, hasDrafts: Bool) {
        (self.number, self.isKept, self.ended, self.hasDrafts) = (number, isKept, ended, hasDrafts)
        closed = CGFloat(ended)
    }

    struct Cache {
        var number: Int
        /// The foot, and his messages in it, as last laid out.
        var height: CGFloat = 0
        var his: CGFloat = 0
        /// The foot at his tap, and how much of it his messages took since. One that lands is the page's: it gives
        /// nothing back, so what is left under it never changes.
        var room: CGFloat = 0
        var taken: CGFloat = 0
    }
    func makeCache(subviews: Subviews) -> Cache { Cache(number: number) }
    func updateCache(_ cache: inout Cache, subviews: Subviews) {}

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        guard subviews.count == 2 else { return .zero }
        let sizes = subviews.map { $0.sizeThatFits(.init(width: proposal.width, height: nil)) }
        let (his, drafts) = (sizes[0].height, sizes[1].height)
        let width = proposal.width ?? max(sizes[0].width, sizes[1].width)
        guard let asked = proposal.width, asked.isFinite, asked > 0 else {
            return CGSize(width: width, height: his + drafts)
        }
        if number != cache.number { (cache.number, cache.room, cache.taken) = (number, cache.height, cache.his) }
        cache.taken += max(0, his - cache.his)
        let left = max(0, cache.room - cache.taken) * (isKept ? 1 : min(1, max(0, CGFloat(ended) - closed)))
        cache.his = his
        cache.height = his + max(left, isLeaving ? 0 : drafts)
        return CGSize(width: width, height: cache.height)
    }

    /// The draft he sent over fades where it stood, his message in its place.
    private var isLeaving: Bool { isKept && !hasDrafts }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        guard subviews.count == 2 else { return }
        let room = ProposedViewSize(width: bounds.width, height: nil)
        let top = isLeaving ? 0 : subviews[0].sizeThatFits(room).height
        subviews[0].place(at: bounds.origin, proposal: room)
        subviews[1].place(at: CGPoint(x: bounds.minX, y: bounds.minY + top), proposal: room)
    }
}
