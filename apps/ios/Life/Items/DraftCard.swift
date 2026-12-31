import LifeActions
import LifeMessaging
import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// One draft card wherever it shows (plan 2026-12-18-unified-draft, decision 8): the draft (`DraftView`) over its answers
/// (`DraftAnswerBar`), joined here with the store and the one send (`MessagingStore.answerSend`, by the card's ref, never
/// queued). The same card on the chat page, the card page and the matter page: an edit in one is the card every other
/// reads, Send goes from any of them, and what he tapped in one shows in all (`DraftTaps`).
///
/// Three ways in:
/// - `DraftCard(requestForOwner:context:)`: a card as Life gives it (the card page `.card`, the matter page `.matter`).
/// - `DraftCard(pageDraft:chat:target:active:)`: one of the chat page's `drafts`, drawn in its chat (`.chat`).
/// - `DraftCard(writing:chat:target:reply:)`: the one Life writes for that chat, before it has words, or what it could
///   be about when nothing obvious waits to be written. Drawn in the same
///   place, it is the same view that then holds the draft.
///
/// `answered` hears each option he taps (Later as `OwnerRequestNotification.later`), for a page that goes on after it.
struct DraftCard: View {
    private let card: Card
    let context: DraftView.Context
    /// The card still waits on him (the card page's ask); answered elsewhere, its answers go.
    var isAnswerable = true
    /// Life says it went (the card page's closed ask).
    var isSent = false
    /// On the chat page: it goes right after another message of his.
    var continuesRun = false
    /// Bound review file ids whose proof preview failed to load on the parent card screen.
    var failedReviewFileIDs: Set<String> = []
    var answered: ((String) -> Void)?

    @Environment(LifeStore.self) private var life
    @Environment(Toasts.self) private var toasts
    @Environment(LifeThread.self) private var thread
    @Environment(MessagingStore.self) private var messaging
    @Environment(ThreadRequests.self) private var cards
    @Environment(ComposerStore<AskAttachment>.self) private var composers
    @Environment(ReadStore<AgentWorkNow>.self) private var agentWork
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(\.openURL) private var openURL
    /// iPhone Duo open landscape: the chat it goes into is the left pane's (`DuoDraftContext`); here only what goes.
    @Environment(\.isDuoSplitPane) private var isDuoSplitPane
    /// His answer from here is on its way to its action.
    @State private var isAnswering = false
    /// The version whose words sweep in here, and since when.
    @State private var sweep: (cardVersion: String, start: Date)?
    /// Stop, on a draft with no chat page to keep it (mail): the version whose change he stopped.
    @State private var stoppedVersion: String?
    /// 5 s with no news from Life while sending: shows "Still working" beside Send.
    @State private var isStillWorking = false
    /// Its time came while it was on screen: Send means now.
    @State private var isPastSendAt = false
    /// True when the page was opened with a send already under way from another device/before relaunch.
    var isBusyFromRelaunch = false

    /// A card as Life gives it, on the card page or the matter page.
    init(
        requestForOwner: RequestForOwner, context: DraftView.Context, isAnswerable: Bool = true, isSent: Bool = false,
        isBusyFromRelaunch: Bool = false, failedReviewFileIDs: Set<String> = [], answered: ((String) -> Void)? = nil
    ) {
        card = .request(requestForOwner)
        (
            self.context, self.isAnswerable, self.isSent, self.isBusyFromRelaunch, self.failedReviewFileIDs,
            self.answered
        ) = (
            context, isAnswerable, isSent, isBusyFromRelaunch, failedReviewFileIDs, answered
        )
    }

    /// One of a chat page's drafts, in its chat. `active` is his send of it from this page (`ChatSends.activeDraft`).
    init(
        pageDraft: LifeWire.ChatPage.DraftCard, chat: ChatPageChat, target: ChatPageTarget,
        active: ChatSends.ActiveDraftSend?, isAnswerable: Bool = true, continuesRun: Bool = false
    ) {
        card = .page(pageDraft, chat: chat, target: target, active: active)
        context = .chat
        (self.isAnswerable, self.continuesRun) = (isAnswerable, continuesRun)
    }

    /// The draft Life writes for `chat`: its step and Stop, or its suggestions.
    init(writing: DraftReply.Writing, chat: ChatPageChat, target: ChatPageTarget, reply: DraftReply) {
        card = .writing(writing, chat: chat, target: target, reply: reply)
        context = .chat
    }

    private var taps: DraftTaps { .shared }

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            if let draft = shownDraft, !isDiscarded { content(draft).appears(Motion.fade) }
        }
        .motion(Motion.turn, value: isDiscarded)
        .task(id: isRedrafting) { await followSteps() }
        .task(id: life.runs.heardAt(.answer(ref: card.ref))) { await watchStillWorking() }
        .task(id: card.sendAt) { await watchSendAt() }
        // Life's read has his schedule or his Cancel: from here it says how it stands, whoever changes it next.
        .onChange(of: card.scheduledFor) {
            guard case .succeeded = life.state(of: .answer(ref: card.ref)) else { return }
            taps.forget(card.ref)
            life.forget(.answer(ref: card.ref))
        }
        .onChange(of: confirmedCount) { old, new in
            let total = priorBubbles.count + (shownDraft?.bubbleWords.count ?? 0)
            guard new > old, total > 1 else { return }
            let announcement = new >= total ? GlanceCopy.sent : "\(new) of \(total) sent"
            UIAccessibility.post(notification: .announcement, argument: announcement)
        }
        .onChange(of: card.cardVersion, initial: true) { old, new in
            takeSweep()
            // A new version (his edit anywhere, a redraft): what failed was the one before.
            guard old != new, case .failed = life.state(of: .answer(ref: card.ref)) else { return }
            life.forget(.answer(ref: card.ref))
        }
        // This page's version changed, or an edit opened on it (one Life did not take, too): only the page he sees speaks.
        .onChange(of: [card.cardVersion, editSession, isTopLayer ? "top" : ""], initial: true) {
            guard isTopLayer, card.active == nil, let words = card.draft?.bubbleWords else { return }
            cards.draftShown(card.ref, words: words, cardVersion: card.cardVersion)
        }
    }

    private func content(_ draft: RequestForOwner.Draft) -> some View {
        let state = barState
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            // On its page the chat rests on its foot, and its answers ride on its bubbles' edge.
            if context == .chat {
                draftView(draft, state: state).glidesToItsHeight(landed: landed)
            } else {
                draftView(draft, state: state)
            }
            if !card.annotations.isEmpty {
                PluginAnnotationPills(annotations: card.annotations, alignment: .trailing) { annotation in
                    door?.open(.pluginAnnotation(annotation), zoom: .system)
                }
            }
            if isQueued, context != .card {
                // The card page draws its own (`AskActionsSection`). Once the flush is sending it, Cancel goes (it could
                // only race the send), as on the card page.
                QueuedAnswerView(
                    chosenLabel: queuedLabel,
                    isSending: cards.isSendingQueued(card.ref, isAnswerRunning: action.isRunning),
                    cancelID: AID.askCancelQueued(card.ref),
                    cancel: {
                        guard !cards.isSavingQueued(card.ref) else { return }
                        taps.forget(card.ref)
                        Motion.animate { life.cancelQueued(card.ref) }
                    }
                )
                .appears(Motion.fade)
            } else {
                answerBar(draft, state: state)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .isEditedDraft(inField != nil || isFaded)
        .motion(Motion.turn, value: card.cardVersion)
        .motion(Motion.standard, value: state)
    }

    // MARK: Where it stands

    /// The field his edit opens in: the chat's on its page and on the draft's own, else Life's (the matter page, mail).
    private var field: ChatPageTarget? { context == .matter ? nil : card.chatTarget }
    /// The message he writes, or just sent, over this draft takes its place: it stands aside, with no Send of its own.
    private var isFaded: Bool {
        guard let field, let draft = card.draft, card.active == nil, cards.draftEdit(in: field) == nil else {
            return false
        }
        switch barState {
        case .open, .notSent, .partlySent, .later, .redrafting:
            return composers.removes(draft, in: field) || isReplaced
        case .writing, .suggesting, .busy, .sending, .done, .mayHaveGone, .scheduled: return false
        }
    }
    /// His own message, on its way or gone, took its place (its own page and Life's thread; the chat leaves it out).
    private var isReplaced: Bool { messaging.replacedDrafts.contains(card.ref) }
    /// This draft in the field: he writes in one of its messages, or says what Life should change.
    private var inField: DraftEdit? { cards.draftEdit(in: field).flatMap { $0.ref == card.ref ? $0 : nil } }
    private var editSession: String {
        inField == nil ? "" : cards.captureDraftEditSubmission(in: field)?.session.uuidString ?? ""
    }
    private var editing: Int? { inField.flatMap { $0.isByHand ? $0.bubble : nil } }
    private var isAsking: Bool { inField?.isByHand == false }
    /// The draft as he has it: his edit as he types, then as saved, until Life's read has it.
    private var shownDraft: RequestForOwner.Draft? {
        guard let draft = card.draft, card.active == nil,
            let edited = cards.editedWords(of: card.ref, cardVersion: card.cardVersion, in: field)
        else { return card.draft }
        return RequestForOwner.Draft(draft, edited: edited)
    }

    private var answers: DraftAnswers {
        DraftAnswers(options: card.options, askAgainAt: card.askAgainAt, isDebt: card.isDebt)
    }
    /// The one shared answer fact for this card (survives leaving/reopening).
    private var cardAnswer: ActionRuns<LifeStore.ActionKey>.CardAnswer? {
        life.runs.cardAnswer(on: card.ref, version: card.cardVersion)
    }
    private var remainderChain: RemainderChain? { cards.remainderChain(of: card.ref) }
    private var priorBubbles: [String] { context == .chat ? [] : (remainderChain?.sentBubbles ?? []) }
    private var action: ActionState<ActionProof> {
        guard cardAnswer != nil || card.active != nil else { return .idle }
        return life.state(of: .answer(ref: card.active?.activeRef ?? card.ref))
    }
    private var ownConfirmedCount: Int {
        ChatPageSends.confirmedCount(of: action, total: shownDraft?.bubbleWords.count ?? 0)
    }
    private var confirmedCount: Int {
        priorBubbles.count + ownConfirmedCount
    }
    private var sends: ChatSends? { card.chatTarget.map { messaging.sends($0) } }
    private var isDiscarded: Bool {
        card.active == nil && life.isDraftDiscarded(card.ref, cardVersion: card.cardVersion, options: card.options)
    }
    /// The option running or last run on this card (from any surface: notification, widget, Watch, or this tap),
    /// else the option he last tapped on this version while its answer is under way or says how it ended.
    private var tapped: String? {
        if let option = cardAnswer?.request.options.first { return option }
        guard let option = taps.tapped(card.ref, cardVersion: card.cardVersion) else { return nil }
        if case .idle = action, !isAnswering, sends?.answeringDrafts.contains(card.ref) != true { return nil }
        return option
    }
    /// His change of it: on its way (here, or from Ask Life's field), then where Life says it stands.
    private var change: RequestForOwner.DraftChange? {
        card.change(sent: sends?.revising[card.ref] ?? cards.sentChange(card.ref))
    }
    /// Life changes it on his words, until he stops that.
    private var isRedrafting: Bool {
        guard card.active == nil, stoppedVersion != card.cardVersion,
            sends?.isChangeStopped(of: card.ref, cardVersion: card.cardVersion) != true
        else { return false }
        return change?.state == .redoing
    }
    /// What the agent rewriting it says it is doing (its matter's turn under way), once it says; until then that it is.
    private var step: String {
        let doing = agentWork.value?.running.first { $0.matter != nil && $0.matter == card.matter }?.doing
        return doing.flatMap { $0.isEmpty ? nil : $0 } ?? DraftAnswerBar.rewriting
    }
    /// How often the agents' steps are read while one rewrites this draft: the app's own reads come too far apart.
    private static let stepsEvery: Duration = .seconds(3)
    private func followSteps() async {
        while !Task.isCancelled, isRedrafting {
            await life.refreshAgentWork()
            do { try await Task.sleep(for: Self.stepsEvery) } catch { return }
        }
    }

    private func watchStillWorking() async {
        isStillWorking = false
        guard let heard = life.runs.heardAt(.answer(ref: card.ref)) else { return }
        let remaining = max(0, MacSilence.stillWorkingAfter - life.now().timeIntervalSince(heard))
        do { try await Task.sleep(for: .seconds(remaining)) } catch { return }
        if life.runs.heardAt(.answer(ref: card.ref)) == heard { isStillWorking = true }
    }

    /// His answer out of reach waits for Life (never a send): the card says so, with Cancel.
    private var isQueued: Bool { card.active == nil && cards.isQueued(card.ref) }
    private var barState: DraftBarState {
        if card.step != nil { return .writing }
        if card.suggestions != nil { return .suggesting }
        if isQueued { return .done }
        if isBusyFromRelaunch && tapped == nil && !isSent {
            return life.isOutOfReach ? .mayHaveGone : .sending
        }
        if card.active != nil {
            return switch DraftDelivery(action) {
            case .sent: .done
            case .mayHaveGone: .mayHaveGone
            case .notSent, .handed, .partlySent: .sending
            }
        }
        return DraftBarState.of(
            action: action, tapped: tapped, send: answers.send?.id, isRedrafting: isRedrafting,
            laterUntil: card.laterUntil, isAnswerable: isAnswerable,
            stopLine: remainderChain?.stopLine(remaining: shownDraft?.bubbleWords.count ?? 0),
            notSent: card.notSent, scheduledFor: card.scheduledFor)
    }
    private var delivery: DraftDelivery {
        if isSent { return .sent }
        if card.active != nil || (tapped != nil && tapped == answers.send?.id) {
            return DraftDelivery(action)
        }
        return .notSent
    }
    /// What waits for Life, in his words: Later, or the option he picked.
    private var queuedLabel: String? {
        guard let entry = cards.queued.entry(for: card.ref) else { return nil }
        if entry.request.options == [OwnerRequestNotification.later] { return UICopy.later }
        return entry.request.options.first.flatMap { id in card.options.first { $0.id == id }?.label }
    }

    // MARK: Its words coming in

    /// The page's drafts as he has them, for which one lands in a bubble already there.
    private var openDrafts: [LifeWire.ChatPage.DraftCard] {
        card.chatTarget.map { DraftReply(life: life, target: $0).openDrafts } ?? []
    }
    /// A version Life just wrote sweeps in once, on the chat page; anything else is there.
    private func takeSweep() {
        guard let draft = card.landed, let sends, sends.takesSweep(draft, in: openDrafts) else { return }
        sweep = (card.cardVersion, life.now())
    }
    private var reveal: DraftReveal {
        if let sweep, sweep.cardVersion == card.cardVersion { return .sweeping(from: sweep.start) }
        return card.landed.map { sends?.isNew($0) == true } == true ? .waiting : .still
    }

    // MARK: The draft and its answers

    /// How many of its bubbles the page already shows as messages.
    private var landed: Int { sends?.landed(card.active?.activeRef ?? card.ref) ?? 0 }

    private func draftView(_ draft: RequestForOwner.Draft, state: DraftBarState) -> DraftView {
        let isInChat: Bool = context == .chat
        // A scheduled one opens on a tap of its words, and stays scheduled.
        let isOpen: Bool = state.controls.contains(.edit) || state.controls.contains(.unschedule)
        return DraftView(
            card: card.ref, draft: draft, recipient: card.recipient, context: context, delivery: delivery,
            note: card.note, isHandEdited: card.isHandEdited, isSending: state == .sending,
            confirmed: ownConfirmedCount, priorBubbles: priorBubbles, step: card.step,
            suggestions: card.suggestions,
            pickSuggestion: life.isOutOfReach ? nil : { pickSuggestion($0) },
            reveal: reveal,
            isRedrafting: isRedrafting,
            // While he says what to change, its bubbles only show what that is about. Faded under a message he only writes,
            // a tap still opens it, his own words kept; under one on its way, it is going.
            edit: isOpen && card.canHandEdit && !isAsking && !isReplaced && !life.isOutOfReach
                ? { beginEdit($0) } : nil,
            editing: editing, isAside: isAsking || isFaded,
            thumbnails: life.draftThumbnails,
            landed: isInChat ? landed : 0,
            continuesRun: continuesRun, openChat: isInChat ? nil : openChat,
            section: context == .card && (isDuoSplitPane || card.activeVisual != nil) ? .outgoing : .all,
            isGuessed: card.isGuessed)
    }

    private func answerBar(_ draft: RequestForOwner.Draft, state: DraftBarState) -> DraftAnswerBar {
        let network: String? = draft.isMail ? nil : card.recipient.network
        let isNotChanged: Bool = change?.state == .notChanged
        return DraftAnswerBar(
            ref: card.ref, context: context, answers: answers,
            destination: DraftDestination(
                draft: draft, name: card.recipient.name, network: network, isGuessed: card.isGuessed),
            look: .of(draft.channel), state: state, isSent: delivery == .sent, isStillWorking: isStillWorking,
            isRemainder: card.request?.remainderOf != nil, confirmed: confirmedCount, step: step,
            // The matter page draws no head: only Send says who it goes to.
            isMessageEdit: draft.replacesMessage != nil, namesRecipient: card.isGuessed || context == .matter,
            sendAt: isPastSendAt ? nil : card.sendAt,
            notice: taps.refusal(of: card.ref, cardVersion: card.cardVersion) ?? (isNotChanged ? "Not changed" : nil),
            whyNotSend: whyNotSend(draft), blockedBy: blockedBy,
            whyNotOption: { option in
                card.request?.unavailableProofReason(forOption: option.id, failedFileIDs: failedReviewFileIDs)
            },
            now: life.now(),
            pick: { pick($0) }, unschedule: { unschedule() }, later: { later() },
            edit: card.canHandEdit ? { beginEdit(0) } : nil,
            change: card.canRevise ? { beginChange() } : nil,
            canEdit: editing == nil && !life.isOutOfReach,
            // A discard names the version he sees: not while a save makes another.
            canDiscard: !isSavingEdit && sends?.answeringDrafts.contains(card.ref) != true,
            // The change is asked of what is saved: not while a save runs, nor before his words are translated.
            canChange: !isAsking && !life.isOutOfReach && !action.isRunning
                && sends?.answeringDrafts.contains(card.ref) != true
                && cards.captureDraftEditSubmission(in: field)?.needsTranslation != true,
            updateDraft: { updateDraft() }, stop: { stop() }, dismiss: { dismissSuggestions() },
            somethingElse: { beginOwnWords() },
            check: opensNetworkApp,
            // Only his edit open here: one left in a chat never dims this card's Send on its card or matter page. One on
            // its way holds Send everywhere: what goes is what Life has.
            isEditing: inField != nil || isSavingEdit, open: inField.map { $0.isByHand ? .edit : .change },
            // In its chat it is leaving: its line goes with it, as it read.
            aside: isFaded ? (isReplaced && context != .chat ? .replaced : .removedByYours) : nil)
    }

    /// Who wrote before his Send could go, where he can't see the chat: he sends anyway, or Life updates the draft. Send
    /// waits for the card that says so (its `blockedBy`), which is the one that can go.
    private var blockedBy: DraftAnswerBar.BlockedBy? {
        guard context != .chat, card.active == nil else { return nil }
        if let wrote = card.request?.blockedBy { return .init(by: wrote.by, text: wrote.text, canSend: true) }
        guard tapped != nil, tapped == answers.send?.id, case .failed(let failure, _) = action,
            failure.stopped == nil, let wrote = failure.wrote
        else { return nil }
        return .init(by: wrote.by ?? card.recipient.name, text: wrote.text ?? "", canSend: false)
    }

    private var isSavingEdit: Bool { cards.isSavingEdit(of: card.ref, cardVersion: card.cardVersion) }

    /// Send waits on intact bound proof files and the draft's own network (`canSendDraft`); mail only on Life. Off, it says why.
    /// On `.card`, `RequestReviewFilesView` already shows the single proof error beside Retry, while `whyNotOption` disables
    /// Send and `moreMenu` options and preserves their accessible reason.
    private func whyNotSend(_ draft: RequestForOwner.Draft) -> String? {
        if context != .card, let sendID = answers.send?.id,
            let proofWhy = card.request?.unavailableProofReason(
                forOption: sendID, failedFileIDs: failedReviewFileIDs)
        {
            return proofWhy
        }
        if life.isOutOfReach { return "Your computer is offline" }
        return messaging.whyNotSendDraft(through: draft.isMail ? nil : draft.channel, in: card.chatTarget)
    }

    // MARK: His taps

    private func pick(_ option: RequestForOwner.Option) {
        guard card.request?.unavailableProofReason(forOption: option.id, failedFileIDs: failedReviewFileIDs) == nil
        else { return }
        if option.isDiscard {
            life.discardDraft(card.ref, cardVersion: card.cardVersion, option: option.id, in: card.chatTarget)
            cards.setAsideDraftEdit(card.ref)
            answered?(option.id)
            return
        }
        answered?(option.id)
        let request = DraftAnswers.answer(option, ref: card.ref, cardVersion: card.cardVersion)
        life.forget(.answer(ref: request.ref))
        if option.outgoing == true {
            var approval = request
            approval.approvedEdit = card.draft?.replacesMessage
            approval.isFromChat = context == .chat
            if card.scheduledFor != nil { approval.sendAtOnce = true }
            send(approval)
            return
        }
        let (target, shown) = (life.pairedLife, card.request)
        answer(option.id) { await life.answerTapped(request, on: shown, for: target) }
    }

    /// An answer that sends nothing, waiting for Life when it is out of reach. A tap that never left says nothing.
    private func answer(_ option: String, _ act: @escaping @MainActor () async -> Bool) {
        taps.tap(option, on: card.ref, cardVersion: card.cardVersion)
        isAnswering = true
        Task {
            if await !act() { taps.forget(card.ref) }
            isAnswering = false
        }
    }

    /// The one send: through the chat's sends when the draft has a chat (so the chat page shows it going wherever he
    /// tapped), else straight to `answerSend`. Never queued: out of reach nothing goes.
    private func send(_ request: AnswerRequest) {
        let channel: String? = card.draft?.isMail == true ? nil : card.draft?.channel
        if let sends {
            let shown = ChatSends.standIn(card.pageDraft, isOnChatPage: context == .chat)
            Task {
                _ = await sends.answerDraft(
                    .card(request), ref: request.ref, shown: shown, channel: channel)
            }
        } else {
            answer(request.options.first ?? OwnerComposedMessage.send) {
                await messaging.answerSend(.card(request), in: nil, channel: channel) != .outOfReach
            }
        }
    }

    /// One-tap Later with no `until`: Life brings it back at its own `askAgainAt` (SHARED-RULES §11).
    private func later() {
        answered?(OwnerRequestNotification.later)
        let target = life.pairedLife
        answer(OwnerRequestNotification.later) {
            await life.later(card.ref, for: target)
            return true
        }
    }

    /// His Cancel: it no longer goes by itself, and waits for him as before he sent it.
    private func unschedule() {
        life.forget(.answer(ref: card.ref))
        answer(AnswerRequest.unscheduleTap) {
            await messaging.answerSend(.sendsNothing(.unscheduling(card.ref)), in: card.chatTarget) != .outOfReach
        }
    }

    private func watchSendAt() async {
        guard let sendAt = card.sendAt else { return }
        let left = sendAt.timeIntervalSince(life.now())
        isPastSendAt = left <= 0
        guard left > 0 else { return }
        do { try await Task.sleep(for: .seconds(left)) } catch { return }
        isPastSendAt = true
    }

    /// Stop: the draft Life writes goes, or the one it changes stays as it was.
    private func stop() {
        if case .writing(_, _, _, let reply) = card {
            reply.stop()
            return
        }
        if change?.state == .redoing { Task { await life.stopDraftChange(card.ref) } }
        if let sends {
            sends.stopChange(of: card.ref, cardVersion: card.cardVersion)
        } else {
            stoppedVersion = card.cardVersion
        }
    }

    // MARK: Nothing obvious to write

    private func pickSuggestion(_ about: String) {
        guard case .writing(_, _, _, let reply) = card else { return }
        Haptics.play(.light)
        if inField != nil { cards.cancelDraftEdit(in: field) }
        reply.write(about: about)
    }

    private func dismissSuggestions() {
        guard case .writing(_, _, _, let reply) = card else { return }
        if inField != nil { Motion.animate(Motion.keyboard) { cards.cancelDraftEdit(in: field) } }
        reply.forget()
    }

    /// He says what it should be about, in the chat's composer; its send is Ask Life's (`ChatComposer`).
    private func beginOwnWords() {
        Motion.animate(Motion.keyboard) {
            cards.beginDraftEdit(.init(ref: card.ref, title: card.title, matter: nil, kind: .toWrite), in: field)
        }
    }

    /// His hand edit of message `bubble`, in its field (`field`). Already
    /// editing here, that message takes the last one's place there.
    private func beginEdit(_ bubble: Int) {
        guard let words = shownDraft?.bubbleWords, bubble != editing else { return }
        if editing != nil {
            Motion.animate(Motion.standard) { cards.editDraftBubble(bubble, in: field) }
            return
        }
        taps.forget(card.ref)
        Motion.animate(Motion.keyboard) {
            cards.beginDraftEdit(
                .init(
                    ref: card.ref, title: card.title, matter: card.matter, kind: .byHand(original: words),
                    cardVersion: card.cardVersion, bubble: bubble),
                in: field)
        }
    }

    /// Life takes the message that stopped his Send into account: one tap, no field.
    private func updateDraft() {
        guard let sends else {
            beginChange()
            return
        }
        let (ref, version) = (card.ref, card.cardVersion)
        taps.forget(ref)
        Task {
            _ = await sends.reviseDraft(ref, words: Self.updateWords, cardVersion: version)
            // Said by the draft here, never over the field of a chat he hasn't opened.
            guard let why = sends.refusal else { return }
            sends.clearRefusal()
            taps.refused(ref, cardVersion: version, why: why)
        }
    }
    private static let updateWords = "Update it for their new message"

    /// What Life should change, in the same field. What he had changed himself is saved first: Life changes that.
    private func beginChange() {
        taps.forget(card.ref)
        Motion.animate(Motion.keyboard) {
            let left = cards.askForChange(
                .init(
                    ref: card.ref, title: card.title, matter: card.matter, kind: .byWords,
                    cardVersion: card.cardVersion, quickEdits: card.quickEdits),
                in: field)
            if let left { life.saveDraftEdit(left, in: field) }
        }
    }

    private var openChat: ((String?) -> Void)? {
        guard let target = card.chatTarget else { return nil }
        let name = card.recipient.name
        return { source in
            door?.open(
                .chatPage(ChatPagePresentation(target: target, name: name, revealsDraft: true)), zoom: .of(source))
        }
    }

    /// His look in the network's own app, where a send that may have gone is checked.
    private var opensNetworkApp: (() -> Void)? {
        if let open = card.open { return { ChatOpenLink.follow(open, toasts: toasts) } }
        guard let url = card.recipient.openUrl else { return nil }
        return { openURL(url) }
    }
}

// MARK: The three shapes a draft card comes in

extension DraftCard {
    /// A card as Life gives it, or one of a chat page's drafts: what the draft card needs of each.
    fileprivate enum Card {
        case request(RequestForOwner)
        case page(
            LifeWire.ChatPage.DraftCard, chat: ChatPageChat, target: ChatPageTarget, active: ChatSends.ActiveDraftSend?)
        case writing(DraftReply.Writing, chat: ChatPageChat, target: ChatPageTarget, reply: DraftReply)

        var ref: String {
            switch self {
            case .request(let card): card.ref
            case .page(let draft, _, _, _): draft.requestForOwner
            case .writing(let writing, _, _, _): writing.id
            }
        }
        var cardVersion: String {
            switch self {
            case .request(let card): card.cardVersion
            case .page(let draft, _, _, _): draft.cardVersion
            case .writing: ""
            }
        }
        var draft: RequestForOwner.Draft? {
            switch self {
            case .request(let card): card.draft
            case .page(let draft, _, _, let active):
                // Sent from his edit: the words he sent, not the draft's.
                draft.draft.map { shown in
                    guard let active, active.words != shown.bubbleWords else { return shown }
                    return RequestForOwner.Draft(shown, inHisWords: active.words)
                }
            case .writing(let writing, let chat, _, _):
                RequestForOwner.Draft(to: chat.name, channel: writing.channel, words: [])
            }
        }
        var activeVisual: LifeBlock.Visual? {
            switch self {
            case .request(let card): card.activeVisual
            case .page, .writing: nil
            }
        }
        var options: [RequestForOwner.Option] {
            switch self {
            case .request(let card): card.options
            case .page(let draft, _, _, _): draft.options
            case .writing: []
            }
        }
        var matter: String? {
            switch self {
            case .request(let card): card.conversationMatter
            case .page(let draft, _, _, _): draft.matter
            case .writing: nil
            }
        }
        /// Life's return time for a one-tap Later; nil: no Later.
        var askAgainAt: Date? {
            switch self {
            case .request(let card): card.askAgainAt
            case .page(let draft, _, _, _): draft.askAgainAt
            case .writing: nil
            }
        }
        var isDebt: Bool {
            switch self {
            case .request(let card): card.isPayment
            case .page(let draft, _, _, _): draft.isPayment
            case .writing: false
            }
        }
        var laterUntil: Date? {
            switch self {
            case .request(let card): card.laterUntil
            case .page(let draft, _, _, _): draft.laterUntil
            case .writing: nil
            }
        }
        var sendAt: Date? {
            switch self {
            case .request(let card): card.sendAt
            case .page(let draft, _, _, _): draft.sendAt
            case .writing: nil
            }
        }
        var scheduledFor: Date? {
            switch self {
            case .request(let card): card.scheduledFor
            case .page(let draft, _, _, _): draft.scheduledFor
            case .writing: nil
            }
        }
        /// His last Send of it that did not go, as Life holds it.
        var notSent: RequestForOwner.NotSent? {
            switch self {
            case .request(let card): card.notSent
            case .page(let draft, _, _, _): draft.failedSend
            case .writing: nil
            }
        }
        var title: String {
            switch self {
            case .request(let card): card.head?.name ?? card.title
            case .page(_, let chat, _, _), .writing(_, let chat, _, _): chat.name
            }
        }
        var note: String? {
            switch self {
            case .request(let card): DraftView.note(of: card)
            case .page, .writing: nil
            }
        }
        var isHandEdited: Bool {
            switch self {
            case .request(let card): card.isHandEdited
            case .page(let draft, _, _, _): draft.handEditedAt != nil
            case .writing: false
            }
        }
        var recipient: DraftView.Recipient {
            switch self {
            case .request(let card): .of(card)
            case .page(let draft, let chat, _, _):
                .init(name: chat.name, network: NetworkName.name(draft.draft?.channel))
            case .writing(let writing, let chat, _, _):
                .init(name: chat.name, network: NetworkName.name(writing.channel))
            }
        }
        /// Life only guesses who it goes to: every page shows its "~ " (SHARED-RULES §1), the chat page by its wire's flag.
        var isGuessed: Bool {
            switch self {
            case .request(let card): card.isRecipientGuessed
            case .page(let draft, _, _, _): draft.isRecipientGuessed
            case .writing: false
            }
        }
        var canRevise: Bool {
            switch self {
            case .request(let card): card.canRevise
            case .page(let draft, _, _, _): draft.canRevise
            case .writing: false
            }
        }
        var quickEdits: [String] {
            switch self {
            case .request(let card): card.edits ?? []
            case .page(let draft, _, _, _): draft.edits
            case .writing: []
            }
        }
        var annotations: [PluginAnnotation] {
            switch self {
            case .page(let draft, _, _, _): draft.annotations
            case .request, .writing: []
            }
        }
        var canHandEdit: Bool { draft.map { !$0.bubbleWords.isEmpty && $0.reaction == nil } ?? false }
        func change(sent: String?) -> RequestForOwner.DraftChange? {
            switch self {
            case .request(let card): card.change(sent: sent)
            case .page(let draft, _, _, _): draft.change(sent: sent)
            case .writing: nil
            }
        }
        /// What Life is doing while it writes; nil once there is a draft.
        var step: String? {
            if case .writing(let writing, _, _, _) = self, writing.suggestions == nil { return writing.step }
            return nil
        }
        var suggestions: [LifeBlock.Question.Answer]? {
            if case .writing(let writing, _, _, _) = self { return writing.suggestions }
            return nil
        }
        /// The chat page's draft, whose words may still be to come in; nil once he sends it.
        var landed: LifeWire.ChatPage.DraftCard? {
            if case .page(let draft, _, _, nil) = self { return draft }
            return nil
        }
        /// Its chat in its network's app.
        var open: ChatOpen? {
            guard case .page(let draft, let chat, _, _) = self else { return nil }
            return chat.merged?.first { $0.ref.source == draft.draft?.channel }?.open ?? chat.open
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
            case .page(_, _, let target, _), .writing(_, _, let target, _): target
            }
        }
        /// The draft as the chat page holds it, so a send from the card shows going on the chat page too.
        var pageDraft: LifeWire.ChatPage.DraftCard? {
            switch self {
            case .writing: nil
            case .page(let draft, _, _, _): draft
            case .request(let card):
                LifeWire.ChatPage.DraftCard(
                    requestForOwner: card.ref, cardVersion: card.cardVersion, draft: card.draft,
                    options: card.options, matter: card.conversationMatter, title: card.title,
                    handEditedAt: card.handEditedAt, askAgainAt: card.askAgainAt,
                    edits: card.edits ?? [], revision: card.revision,
                    isRevisable: card.draft != nil && !card.isLifesOwn,
                    isRecipientGuessed: card.isRecipientGuessed, failedSend: card.notSent, sendAt: card.sendAt,
                    scheduledFor: card.scheduledFor)
            }
        }
    }
}
