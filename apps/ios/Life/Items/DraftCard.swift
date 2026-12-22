import LifeMessaging
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// One draft card wherever it shows (plan 2026-12-18-unified-draft, decision 8): the draft (`DraftView`) over its answers
/// (`DraftAnswerBar`), joined here with the store and the one send (`MessagingStore.answerSend`, by the card's ref, never
/// queued). The same card on the chat page, the card page and the matter page: an edit in one is the card every other
/// reads, and Send goes from any of them.
///
/// Two ways in:
/// - `DraftCard(requestForOwner:context:)`: a card as Life gives it (the card page `.card`, the matter page `.matter`).
/// - `DraftCard(pageDraft:chat:target:active:)`: one of the chat page's `drafts`, drawn in its chat (`.chat`).
///
/// `answered` hears each option he taps (Later as `OwnerRequestNotification.later`), for a page that goes on after it.
struct DraftCard: View {
    private let card: Card
    let context: DraftView.Context
    /// The card still waits on him (the card page's ask); answered elsewhere, its answers go.
    var isAnswerable = true
    /// Life says it went (the card page's closed ask).
    var isSent = false
    var answered: ((String) -> Void)?

    @Environment(LifeStore.self) private var life
    @Environment(LifeThread.self) private var thread
    @Environment(MessagingStore.self) private var messaging
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    /// iPhone Duo open landscape: the chat it goes into is the left pane's (`DuoDraftContext`); here only what goes.
    @Environment(\.isDuoSplitPane) private var isDuoSplitPane
    /// The option he tapped on this card here (`OwnerRequestNotification.later` for Later): the bar's state starts from it.
    @State private var tapped: String?
    /// The quick edits he tapped here, and the one Life is working on.
    @State private var usedQuickEdits: Set<String> = []
    @State private var quickEditing: String?

    /// A card as Life gives it, on the card page or the matter page.
    init(
        requestForOwner: RequestForOwner, context: DraftView.Context, isAnswerable: Bool = true, isSent: Bool = false,
        answered: ((String) -> Void)? = nil
    ) {
        card = .request(requestForOwner)
        (self.context, self.isAnswerable, self.isSent, self.answered) = (context, isAnswerable, isSent, answered)
    }

    /// One of a chat page's drafts, in its chat. `active` is his send of it from this page (`ChatSends.activeDraft`).
    init(
        pageDraft: LifeWire.ChatPage.DraftCard, chat: ChatPageChat, target: ChatPageTarget,
        active: ChatSends.ActiveDraftSend?, isAnswerable: Bool = true
    ) {
        card = .page(pageDraft, chat: chat, target: target, active: active)
        context = .chat
        self.isAnswerable = isAnswerable
    }

    var body: some View {
        if let draft = card.draft {
            content(draft)
                .onChange(of: card.cardVersion) {
                    // A new version (his edit anywhere, a redraft): his tap here was on the one before.
                    tapped = nil
                    if case .failed = life.state(of: .answer(ref: card.ref)) { life.forget(.answer(ref: card.ref)) }
                }
        }
    }

    // MARK: The card's parts

    private var answers: DraftAnswers {
        DraftAnswers(options: card.options, askAgainAt: card.askAgainAt, isDebt: card.isDebt)
    }
    /// His "Change something…" or quick edit and where it stands: on its way (here, or from Ask Life's field), then Life's.
    private var change: RequestForOwner.DraftChange? {
        let sent: String? = sends?.revising[card.ref] ?? cards.sentChange(card.ref)
        return card.change(sent: sent)
    }
    private var actionRef: String { card.active?.activeRef ?? card.ref }
    private var action: ActionState<ActionProof> { life.state(of: .answer(ref: actionRef)) }
    private var sends: ChatSends? { card.chatTarget.map { messaging.sends($0) } }
    /// Life redrafts it (they wrote since), or redoes it on his words: Send waits.
    private var isRedrafting: Bool {
        let isRedoing = change?.state == .redoing
        return card.active == nil && (card.isRedrafting || isRedoing || sends?.redrafting.contains(card.ref) == true)
    }
    /// His answer out of reach waits for Life (never a send): the card says so, with Cancel.
    private var isQueued: Bool { card.active == nil && cards.isQueued(card.ref) }
    private var barState: DraftBarState {
        if isQueued { return .done }
        if card.active != nil { return DraftDelivery(action) == .sent ? .done : .sending }
        return DraftBarState.of(
            action: action, tapped: tapped, send: answers.send?.id, isRedrafting: isRedrafting,
            laterUntil: card.laterUntil, isAnswerable: isAnswerable)
    }
    private var delivery: DraftDelivery {
        if isSent { return .sent }
        if card.active != nil || tapped == answers.send?.id { return DraftDelivery(action) }
        return .notSent
    }

    @ViewBuilder private func content(_ draft: RequestForOwner.Draft) -> some View {
        let state = barState
        let isOpen = state.showsAnswers && !life.isOutOfReach
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let change {
                changeAbove(change)
            }
            if let active = card.active {
                // His send from this chat page: each bubble pending, then sent, in place, leaving as its message lands.
                sendingInPlace(active, look: ChatLook.of(draft.channel))
            } else {
                draftView(draft, state: state, isOpen: isOpen)
            }
            if isQueued, context != .card {
                // The card page draws its own (`AskActionsSection`).
                // Once the flush is sending it, Cancel goes (it could only race the send), as on the card page.
                QueuedAnswerView(
                    chosenLabel: queuedLabel,
                    isSending: cards.isSendingQueued(card.ref, isAnswerRunning: action.isRunning),
                    cancelID: AID.askCancelQueued(card.ref),
                    cancel: {
                        guard !cards.isSavingQueued(card.ref) else { return }
                        tapped = nil
                        Motion.animate { life.cancelQueued(card.ref) }
                    }
                )
                .appears(Motion.fade)
            } else {
                answerBar(draft, state: state)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func draftView(_ draft: RequestForOwner.Draft, state: DraftBarState, isOpen: Bool) -> DraftView {
        let canEdit: Bool = isOpen && state != .redrafting && card.canHandEdit
        let edit: (() -> Void)? = canEdit ? { beginEdit() } : nil
        let opensChat: (() -> Void)? = context == .chat ? nil : openChat
        return DraftView(
            card: card.ref, draft: draft, recipient: card.recipient, context: context, delivery: delivery,
            note: card.note, isHandEdited: card.isHandEdited, isSending: state == .sending,
            isRedrafting: isRedrafting, edit: edit, thumbnails: life.draftThumbnails,
            openChat: opensChat,
            section: context == .card && (isDuoSplitPane || card.activeVisual != nil) ? .outgoing : .all,
            isGuessed: card.isGuessed)
    }

    private func answerBar(_ draft: RequestForOwner.Draft, state: DraftBarState) -> DraftAnswerBar {
        let network: String? = draft.isMail ? nil : card.recipient.network
        let destination = DraftDestination(
            draft: draft, name: card.recipient.name, network: network, isGuessed: card.isGuessed)
        // The chat page and the card change the draft; the matter page only hand edits it (decision 8).
        let canChange: Bool = context != .matter && card.canRevise
        let change: (() -> Void)? = canChange ? { beginChange() } : nil
        let opensCard: (() -> Void)? = context == .chat ? { openCard() } : nil
        // On the chat page a chip is a `revise` too: only where Life takes one.
        let edits: [String] = context == .matter || (context == .chat && !card.canRevise) ? [] : quickEdits
        let busy: String? = isQuickEditWorking ? quickEditing : nil
        return DraftAnswerBar(
            ref: card.ref, context: context, answers: answers, destination: destination, state: state,
            whyNotSend: whyNotSend(draft), isHeld: life.isOutOfReach && context == .chat, quickEdits: edits,
            busyQuickEdit: busy, now: life.now(),
            pick: { pick($0) }, later: { later() }, change: change, quickEdit: { quickEdit($0) },
            openChat: openChat, openCard: opensCard,
            // Only his edit open here: one left in a chat never dims this card's Send on its card or matter page.
            isEditing: cards.isEditingDraft(card.ref, in: context == .chat ? card.chatTarget : nil))
    }

    /// The draft he sent from this chat page, standing in for its messages: its provenance stays, each bubble from
    /// the first the page does not show yet goes pending at 60% then his sent bubble as its part is confirmed (Life's
    /// progress, never a timer), with "Sending 2 of 3…" under them; each leaves as its own message lands above.
    private func sendingInPlace(_ active: ChatSends.ActiveDraftSend, look: ChatLook) -> some View {
        let words = active.words
        let confirmed = ChatPageSends.confirmedCount(of: action, total: words.count)
        let handed: Int = if case .handed(let bubbles) = DraftDelivery(action) { bubbles } else { 0 }
        let time = chatTimeOf(life.now(), calendar: .autoupdatingCurrent)
        return VStack(alignment: .trailing, spacing: Metrics.Spacing.s) {
            Text(
                DraftProvenance(isHandEdited: card.isHandEdited, isRedrafting: false).headerLine(
                    onMatter: false, delivery: .notSent)
            )
            .font(.meta).foregroundStyle(Palette.muted)
            VStack(alignment: .trailing, spacing: Metrics.Spacing.compact) {
                ForEach(min(landed, words.count)..<words.count, id: \.self) { i in
                    let isPending = i >= confirmed
                    TextBubble(
                        text: words[i], look: look, isMine: true, isLastOfRun: i == words.count - 1, time: time,
                        delivery: isPending ? nil : .sent, isPending: isPending
                    ) { EmptyView() }
                    .sendingBubble(words[i], isPending: isPending)
                    .transition(.asymmetric(insertion: .opacity, removal: .identity))
                }
            }
            if confirmed < words.count {
                Text(words.count > 1 ? "Sending \(min(handed + 1, words.count)) of \(words.count)…" : UICopy.sending)
                    .font(.meta).foregroundStyle(Palette.muted)
                    .contentTransition(.numericText())
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    /// His words about the draft over it, with where they stand ("Redoing…", "Not changed", "Changed").
    private func changeAbove(_ change: RequestForOwner.DraftChange) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.xs) {
                switch change.state {
                case .redoing: Spinner(size: .small)
                case .notChanged: EmptyView()
                case .changed: Glyph(.tick, size: 13)
                }
                Text(Self.line(of: change.state)).font(.line)
            }
            .foregroundStyle(Palette.muted)
            Text("“\(change.words)”")
                .font(.threadBody).foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private static func line(of state: RequestForOwner.DraftChange.State) -> String {
        switch state {
        case .redoing: "Redoing…"
        case .notChanged: "Not changed"
        case .changed: "Changed"
        }
    }

    /// What waits for Life, in his words: Later, or the option he picked.
    private var queuedLabel: String? {
        guard let entry = cards.queued.entry(for: card.ref) else { return nil }
        if entry.request.options == [OwnerRequestNotification.later] { return UICopy.later }
        return entry.request.options.first.flatMap { id in card.options.first { $0.id == id }?.label }
    }

    private var landed: Int { sends?.landed(card.active?.activeRef) ?? 0 }

    /// Send waits on the draft's own network (`canSendDraft`); mail only on Life. Off, it says why.
    private func whyNotSend(_ draft: RequestForOwner.Draft) -> String? {
        messaging.whyNotSendDraft(through: draft.isMail ? nil : draft.channel, in: card.chatTarget)
    }

    private var quickEdits: [String] {
        card.edits.filter { !usedQuickEdits.contains($0) || ($0 == quickEditing && isQuickEditWorking) }
    }

    /// The quick edit he tapped is still on its way: the chat page's `revise`, else Ask Life's turn.
    private var isQuickEditWorking: Bool {
        if let sends, context == .chat { return sends.revising[card.ref] != nil }
        return thread.isWorking
    }

    // MARK: His taps

    private func pick(_ option: RequestForOwner.Option) {
        tapped = option.id
        answered?(option.id)
        let request = DraftAnswers.answer(option, ref: card.ref, cardVersion: card.cardVersion)
        if option.outgoing == true {
            send(request)
        } else if let sends, context == .chat {
            Task { _ = await sends.answerDraft(.sendsNothing(request), ref: card.ref) }
        } else {
            let target = life.pairedLife
            let shown = card.request
            Task { if await !life.answerTapped(request, on: shown, for: target), tapped == option.id { tapped = nil } }
        }
    }

    /// The one send: through the chat's sends when the draft has a chat (so the chat page shows it going wherever he
    /// tapped), else straight to `answerSend`. Never queued: out of reach it says so and nothing goes.
    private func send(_ request: AnswerRequest) {
        let channel = card.draft?.isMail == true ? nil : card.draft?.channel
        if let sends {
            Task {
                let end = await sends.answerDraft(
                    .card(request), ref: card.ref,
                    shown: ChatSends.standIn(card.pageDraft, isOnChatPage: context == .chat), channel: channel)
                if case .outOfReach = end { tapped = nil }
            }
        } else {
            Task {
                let end = await messaging.answerSend(.card(request), in: nil, channel: channel)
                if case .outOfReach = end { tapped = nil }
            }
        }
    }

    /// One-tap Later with no `until`: Life brings it back at its own `askAgainAt` (SHARED-RULES §11).
    private func later() {
        tapped = OwnerRequestNotification.later
        answered?(OwnerRequestNotification.later)
        if let sends, context == .chat {
            Task { _ = await sends.answerDraft(.sendsNothing(.later(card.ref)), ref: card.ref) }
        } else {
            let target = life.pairedLife
            Task { await life.later(card.ref, for: target) }
        }
    }

    /// His hand edit: in the chat's composer on the chat page, else in Ask Life's field.
    private func beginEdit() {
        guard let words = card.draft?.bubbleWords else { return }
        tapped = nil
        cards.beginDraftEdit(
            .init(
                ref: card.ref, title: card.title, matter: card.matter, kind: .byHand(original: words),
                cardVersion: card.cardVersion),
            in: context == .chat ? card.chatTarget : nil)
    }

    /// "Change something…": his words about the whole draft, in the chat's composer on the chat page (Send revises the
    /// card there), else in Ask Life's field.
    private func beginChange() {
        tapped = nil
        let isChat: Bool = context == .chat
        cards.beginDraftEdit(
            .init(
                ref: card.ref, title: card.title, matter: card.matter, kind: .byWords,
                cardVersion: card.cardVersion),
            in: isChat ? card.chatTarget : nil)
    }

    /// A quick edit: on the chat page the card's own `revise` with its words (never Ask Life), else Ask Life's turn.
    private func quickEdit(_ label: String) {
        // A new answer on this card: an earlier tap here (a failed Send) no longer says where it stands.
        tapped = nil
        quickEditing = label
        usedQuickEdits.insert(label)
        if let sends, context == .chat {
            let (ref, cardVersion) = (card.ref, card.cardVersion)
            Task {
                // Gone only once Life took it; out of reach or refused, the chip stays to try again.
                let end = await sends.reviseDraft(ref, words: label, cardVersion: cardVersion)
                if !end.isTaken { usedQuickEdits.remove(label) }
            }
            return
        }
        _ = thread.ask(
            label, screen: MainSessionScreen(open: card.ref, tab: "thread"), tap: true, matter: card.matter)
    }

    private var openChat: (() -> Void)? {
        guard let target = card.chatTarget else { return nil }
        let name = card.recipient.name
        return { door?.open(.chatPage(ChatPagePresentation(target: target, name: name))) }
    }

    private func openCard() { door?.open(.ask(.ref(card.ref, origin: nil, client: nil))) }
}

// MARK: The two shapes a draft card comes in

extension DraftCard {
    /// A card as Life gives it, or one of a chat page's drafts: what the draft card needs of each.
    fileprivate enum Card {
        case request(RequestForOwner)
        case page(
            LifeWire.ChatPage.DraftCard, chat: ChatPageChat, target: ChatPageTarget, active: ChatSends.ActiveDraftSend?)

        var ref: String {
            switch self {
            case .request(let card): card.ref
            case .page(let draft, _, _, _): draft.requestForOwner
            }
        }
        var cardVersion: String {
            switch self {
            case .request(let card): card.cardVersion
            case .page(let draft, _, _, _): draft.cardVersion
            }
        }
        var draft: RequestForOwner.Draft? {
            switch self {
            case .request(let card): card.draft
            case .page(let draft, _, _, _): draft.draft
            }
        }
        var activeVisual: LifeBlock.Visual? {
            switch self {
            case .request(let card): card.activeVisual
            case .page: nil
            }
        }
        var options: [RequestForOwner.Option] {
            switch self {
            case .request(let card): card.options
            case .page(let draft, _, _, _): draft.options
            }
        }
        var matter: String? {
            switch self {
            case .request(let card): card.conversationMatter
            case .page(let draft, _, _, _): draft.matter
            }
        }
        /// Life's return time for a one-tap Later; nil: no Later.
        var askAgainAt: Date? {
            switch self {
            case .request(let card): card.askAgainAt
            case .page(let draft, _, _, _): draft.askAgainAt
            }
        }
        var isDebt: Bool {
            switch self {
            case .request(let card): card.isPayment
            case .page(let draft, _, _, _): draft.isPayment
            }
        }
        var laterUntil: Date? {
            switch self {
            case .request(let card): card.laterUntil
            case .page(let draft, _, _, _): draft.laterUntil
            }
        }
        var isRedrafting: Bool {
            switch self {
            case .request(let card): card.wroteSince != nil
            case .page(let draft, _, _, _): draft.isRedrafting
            }
        }
        var title: String {
            switch self {
            case .request(let card): card.head?.name ?? card.title
            case .page(_, let chat, _, _): chat.name
            }
        }
        var note: String? {
            switch self {
            case .request(let card): DraftView.note(of: card)
            case .page: nil
            }
        }
        var isHandEdited: Bool {
            switch self {
            case .request(let card): card.isHandEdited
            case .page(let draft, _, _, _): draft.handEditedAt != nil
            }
        }
        var recipient: DraftView.Recipient {
            switch self {
            case .request(let card): .of(card)
            case .page(let draft, let chat, _, _):
                .init(name: chat.name, network: NetworkName.name(draft.draft?.channel))
            }
        }
        /// Life only guesses who it goes to: every page shows its "~ " (SHARED-RULES §1), the chat page by its wire's flag.
        var isGuessed: Bool {
            switch self {
            case .request(let card): card.isRecipientGuessed
            case .page(let draft, _, _, _): draft.isRecipientGuessed
            }
        }
        var canHandEdit: Bool { draft.map { !$0.bubbleWords.isEmpty && $0.reaction == nil } ?? false }
        var canRevise: Bool {
            switch self {
            case .request(let card): card.canRevise
            case .page(let draft, _, _, _): draft.canRevise
            }
        }
        var edits: [String] {
            switch self {
            case .request(let card): card.edits ?? []
            case .page(let draft, _, _, _): draft.edits
            }
        }
        func change(sent: String?) -> RequestForOwner.DraftChange? {
            switch self {
            case .request(let card): card.change(sent: sent)
            case .page(let draft, _, _, _): draft.change(sent: sent)
            }
        }
        var request: RequestForOwner? {
            if case .request(let card) = self { return card }
            return nil
        }
        var active: ChatSends.ActiveDraftSend? {
            if case .page(_, _, _, let active) = self { return active }
            return nil
        }
        var chatTarget: ChatPageTarget? {
            switch self {
            case .request(let card): card.chatPage
            case .page(_, _, let target, _): target
            }
        }
        /// The draft as the chat page holds it, so a send from the card shows going on the chat page too.
        var pageDraft: LifeWire.ChatPage.DraftCard? {
            switch self {
            case .page(let draft, _, _, _): draft
            case .request(let card):
                LifeWire.ChatPage.DraftCard(
                    requestForOwner: card.ref, cardVersion: card.cardVersion, draft: card.draft,
                    options: card.options, matter: card.conversationMatter, title: card.title,
                    handEditedAt: card.handEditedAt, wroteSince: card.wroteSince, askAgainAt: card.askAgainAt,
                    edits: card.edits ?? [], revision: card.revision,
                    isRevisable: card.draft != nil && !card.isLifesOwn,
                    isRecipientGuessed: card.isRecipientGuessed)
            }
        }
    }
}
