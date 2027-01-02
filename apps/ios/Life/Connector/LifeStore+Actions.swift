import Foundation
import LifeActions
import LifeMessaging
import LifeNavigation
import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import LocalAuthentication
import UIKit
import UserNotifications
import os

extension LifeStore {
    // MARK: Actions

    /// Removes an appointment from a delivered calendar notification, only when its pairing stamp matches the active
    /// `PairedLife`, and sends the removal bound to that pairing.
    @discardableResult
    func removeNotifiedAppointment(_ id: String, life: String?, client: String?) async -> ActionState<ActionProof> {
        guard let paired = pairedLife, PairingStamp(life: life, client: client).matches(paired) else {
            return .failed(ActionFailure(.notPaired), steps: [])
        }
        return await removeOrRestoreLifeAppointment(id, isOn: false, for: paired.target)
    }

    /// His Remove (`isOn` false) or Undo of one, from its sheet or its notification: Life's `failed` fails it, with
    /// Life's reason.
    @discardableResult
    func removeOrRestoreLifeAppointment(_ id: String, isOn: Bool, for target: PairingTarget) async -> ActionState<
        ActionProof
    > {
        let api = api
        await runs.perform(.appointment(id)) { [runner] in
            await runner.record(emit: $0) { _ in
                let text = try await api.removeOrRestoreLifeAppointment(id, isOn: isOn, for: target)
                try AppointmentChange.checked(text, isOn: isOn)
                return text
            }
        }
        return state(of: .appointment(id))
    }

    /// Who moves next on matter `id`: he (`isHis`, "I'm handling it", or his edit field opened on its draft) or Life
    /// (his hand-back). Bound to the pairing active at tap time (`target`) so a re-pair never sends an old matter ID
    /// to the new Mac.
    @discardableResult
    func holdMatter(_ id: String, isHis: Bool, for target: PairedLife? = nil) async -> Bool {
        guard let life = target ?? pairedLife, life.generation == parties.generation.current else { return false }
        let (api, pairing, isWritten) = (api, runs.pairing, OSAllocatedUnfairLock(initialState: false))
        await runs.perform(.matter(id)) { [runner] in
            await runner.record(emit: $0) { _ in
                let text = try await api.holdMatter(id, isHis: isHis, for: life.target)
                isWritten.withLock { $0 = MatterHolderAnswer.isWritten(text) }
                return text
            }
        }
        // Written on a Life paired before this one: nothing of it is this Life's to hand back.
        return pairing == runs.pairing && isWritten.withLock { $0 }
    }

    /// His word that matter `id` is done, or dropped (`isDropped`): its open steps end. Bound to the pairing active
    /// when the confirmation opened (`target`) so a re-pair never closes a matter on the new Mac.
    func closeMatter(_ id: String, isDropped: Bool, for target: PairedLife? = nil) async {
        guard let life = target ?? pairedLife, life.generation == parties.generation.current else { return }
        let api = api
        await runs.perform(.matter(id)) { [runner] in
            await runner.record(emit: $0) { _ in
                try await api.closeMatter(id, isDropped: isDropped, for: life.target)
            }
        }
    }

    /// His answer to an ask: sent now, or kept for when Life is back while it is out of reach (a tap on a screen; an
    /// answer from a notification is tried at once), but for an edit or a change of a draft, never kept. Validates the tap's captured `PairedLife` before either queueing
    /// or sending so a re-pair between tap and task execution never queues or sends to the new Mac, and returns the
    /// pairing-scoped action state captured immediately after send (before any post-send refresh).
    @discardableResult
    func answer(
        _ request: AnswerRequest, for life: PairedLife? = nil, delivery: DeliveryMode,
        settled: (ActionState<ActionProof>) -> Void = { _ in }
    ) async
        -> ActionState<ActionProof>
    {
        if cards.askOnAMatter(request.ref)?.requestForOwner?.includesPayment(in: request) == true {
            return .failed(ActionFailure(.refused("Open this purchase on your iPhone.")), steps: [])
        }
        let key = ActionKey.answer(ref: request.ref)
        let delivery: DeliveryMode = request.changesDraft ? .sendNow : delivery
        let shouldQueue = delivery == .queueIfOutOfReach
        let route = AnswerRoute.of(
            request, for: life ?? pairedLife, pairing: parties.generation.current, isRunning: state(of: key).isRunning,
            running: runs.runningAnswer(on: request.ref), delivery: delivery, isOutOfReach: isOutOfReach)
        let target: PairedLife
        switch route {
        case .refused:
            await refuseUnpaired(request)
            return state(of: key)
        case .notPaired: return .failed(ActionFailure(.notPaired), steps: [])
        case .sameAnswerRunning: return state(of: key)
        case .anotherAnswerRunning: return .anotherAnswerRunning
        case .queued(let paired, let clientID):
            cards.queue(request, origin: paired.origin, clientID: clientID, at: now())
            updateBadge()
            publishHomeCards()
            settled(.idle)
            return .idle
        case .sendNow(let paired): target = paired
        }
        // Leaving the app mid-request does not stop the send.
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "answer") { awake.end() }
        if request.isUndo { cards.unsettle(request.ref) }
        let (shown, pairing) = (cards.askOnAMatter(request.ref), cards.pairing)
        let outcome: ActionState<ActionProof> = await send(request, for: target)
        awake.end()
        settled(outcome)
        // The button shows its done for a moment; then, as the card closes, its row is settled at once, before Life's read.
        if let shown, ThreadRequests.settles(by: request, as: outcome) {
            if shouldQueue {
                do { try await Task.sleep(for: .seconds(1)) } catch { /* cancelled */  }
            }
            cards.keepAnswered(shown, by: request, at: now(), pairing: pairing)
            publishHomeCards()
        }
        await refreshItems()
        return outcome
    }

    /// A screen's answer, his send tap (`SendTap`): outward actions (sending, signing in, adding to Calendar, running,
    /// computer checks, Face ID confirmation) are never queued while out of reach; his word about himself queues (SHARED-RULES §5).
    /// On a `verifiesOwner` option, runs Face ID (with passcode fallback) before sending `ownerVerified: true`; cancel or
    /// failure sends nothing and returns false. On an `unlocksHost` one, his unlock itself (`unlockHostOutcome`: opening
    /// the kept password is the Face ID) comes first; a failure shows its reason on the card and sends nothing.
    @discardableResult
    func answerTapped(
        _ request: AnswerRequest, on requestForOwner: RequestForOwner?, for target: PairedLife? = nil,
        settled: (ActionState<ActionProof>) -> Void = { _ in }
    )
        async
        -> Bool
    {
        guard requestForOwner?.includesPayment(in: request) != true else { return false }
        let delivery = SendTap.delivery(for: request, on: requestForOwner)
        if delivery == .sendNow, isOutOfReach {
            let reason =
                requestForOwner.flatMap { card in
                    request.options.compactMap { id in card.options.first { $0.id == id } }
                        .compactMap { SendTap.outOfReachReason(for: $0, on: card) }.first
                } ?? ActionFailure(.unreachable).reason
            await failAnswer(request, ActionFailure(reason: reason, retry: .allowed))
            return false
        }
        var request = request
        if let requestForOwner, requestForOwner.unlocksHost(for: request) {
            switch await unlockHostOutcome() {
            case .unlocked: request.ownerVerified = true
            case .cancelled: return false
            case .alreadyOpen:
                await settleAlreadyUnlocked(request, for: target, settled: settled)
                return true
            case .failed(let why, let missing):
                var failure = ActionFailure(reason: why, retry: .allowed)
                failure.missing = missing
                await failAnswer(request, failure)
                return false
            }
        } else if let requestForOwner, requestForOwner.verifiesOwner(for: request) {
            if let refusal = await Self.verifyDeviceOwner(reason: PhoneServices.ownerReason) {
                var failure = ActionFailure(
                    reason: refusal.line(setPasscode: PhoneServices.setPasscode), retry: .allowed)
                failure.missing = refusal == .noPasscode ? .passcode : nil
                await failAnswer(request, failure)
                return false
            }
            request.ownerVerified = true
        }
        // A message he approved: followed outside Life when it is slow.
        let isSend =
            requestForOwner?.options.contains { $0.outgoing == true && request.options.contains($0.id) } == true
        guard isSend else {
            await answer(request, for: target, delivery: delivery, settled: settled)
            return true
        }
        let ended = sendBegan?()
        var isTold = false
        let outcome = await answer(request, for: target, delivery: delivery) {
            isTold = true
            settled($0)
            ended?($0)
        }
        // An answer refused before it went settles nothing.
        if !isTold { ended?(outcome) }
        return true
    }

    /// His Done tap over his computer's screen (`ComputerScreenPage`): sent now, never kept for later, so what he reads
    /// over the screen is what happened.
    @discardableResult
    func answerOnComputerScreen(
        _ request: AnswerRequest, for target: PairedLife?,
        settled: (ActionState<ActionProof>) -> Void
    ) async -> ActionState<ActionProof> {
        await answer(request, for: target, delivery: .sendNow, settled: settled)
    }

    /// A Face ID check his live Ask Life answer confirms in place (`InlineFaceID`, the `face_id` line): the device-owner
    /// check on tap, then its confirming option with `ownerVerified`, sent now, never queued. Verified only once Life took it.
    func confirmInline(_ check: InlineFaceID) async -> (isVerified: Bool, refusal: OwnerCheckRefusal?) {
        if let refusal = await Self.verifyDeviceOwner(reason: PhoneServices.ownerReason) { return (false, refusal) }
        let request = AnswerRequest(
            ref: check.ref, options: [InlineFaceID.option], cardVersion: check.cardVersion, ownerVerified: true)
        if case .succeeded = await answer(request, delivery: .sendNow) { return (true, nil) }
        return (false, nil)
    }

    /// Back in the app: what said this device has no passcode, Face ID or Touch ID stops saying so once it has. Asks him
    /// nothing.
    func refreshProtection() async {
        unlock.cameBack()
        guard runs.cardAnswers.keys.contains(where: { runs.missing(.answer(ref: $0)) != nil }) else { return }
        let hasPasscode = await Self.hasPasscode()
        runs.protectionAdded(keyOf: { .answer(ref: $0) }) { $0 == .passcode ? hasPasscode : unlock.hasBiometry }
    }

    /// Whether this device can check its owner now; shows nothing.
    @concurrent nonisolated static func hasPasscode() async -> Bool {
        LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
    }

    /// How this device confirms its owner, for the inline check's glyph; off the main actor.
    @concurrent nonisolated static func ownerCheckMethod() async -> InlineFaceID.Method {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        return switch context.biometryType {
        case .faceID: .faceID
        case .touchID: .touchID
        case .opticID: .opticID
        default: .passcode
        }
    }

    #if DEBUG
        nonisolated private static let e2eOwnerCheckConsumed = OSAllocatedUnfairLock(initialState: false)
        nonisolated private static func consumeE2EOwnerCheckFailure() -> OwnerCheckRefusal? {
            let args = CommandLine.arguments
            guard E2E.isOn,
                let idx = args.firstIndex(of: "-e2eOwnerCheckFailOnce"),
                args.index(after: idx) < args.endIndex,
                let refusal = OwnerCheckRefusal(rawValue: args[args.index(after: idx)])
            else { return nil }
            let shouldFail = e2eOwnerCheckConsumed.withLock { consumed in
                if consumed { return false }
                consumed = true
                return true
            }
            return shouldFail ? refusal : nil
        }
    #endif

    /// Runs Face ID (with device passcode fallback) off the main thread; returns nil on pass, or why it
    /// did not.
    @concurrent nonisolated static func verifyDeviceOwner(reason: String) async -> OwnerCheckRefusal? {
        #if DEBUG
            if E2E.isOn {
                return consumeE2EOwnerCheckFailure()
            }
        #endif
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            return OwnerCheckRefusal(error)
        }
        do {
            let passed = try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
            return passed ? nil : .unavailable
        } catch {
            return OwnerCheckRefusal(error)
        }
    }

    /// Runs Face ID (with device passcode fallback) off the main thread; returns false on cancel or failure.
    @concurrent nonisolated static func authenticateDeviceOwner(reason: String) async -> Bool {
        await verifyDeviceOwner(reason: reason) == nil
    }

    /// Cancels a queued answer taken while out of reach so the card returns to its choices (SHARED-RULES §5).
    func cancelQueued(_ ref: String) {
        cards.cancelQueued(ref)
        updateBadge()
        publishHomeCards()
    }

    /// His answer naming who an ask is about: who it is (`who`) or no one (`who` nil).
    func answerNaming(
        _ requestForOwner: RequestForOwner, _ request: AnswerRequest?, who: String?, for target: PairedLife? = nil
    )
        async
    {
        guard let request else { return }
        let life = target ?? pairedLife
        guard let life, life.generation == parties.generation.current else { return }
        cards.endNaming()
        // Named once Life took it or kept it for when it is back, before the voice leaves (a refused answer leaves it
        // waiting), so the list it returns to already shows it.
        await answer(request, for: life, delivery: .queueIfOutOfReach) { [cards] outcome in
            if case .succeeded = outcome {
                cards.named(requestForOwner, who: who)
            } else if cards.isQueued(request.ref) {
                cards.named(requestForOwner, who: who)
            }
        }
    }

    /// Starts naming who `requestForOwner` is about: his directory is read for the Ask Life field's search.
    func startNaming(_ requestForOwner: RequestForOwner) {
        cards.startNaming(requestForOwner)
        Task { await refreshPeople() }
    }

    /// The field's Send while naming a person card.
    func nameTyped(for target: PairedLife? = nil) async {
        guard let (ownerRequest, request, who) = cards.typedName(among: people.value) else { return }
        await answerNaming(ownerRequest, request, who: who, for: target)
    }

    /// What he wrote in a draft, saved to its card (or what to change, asked of Life), from a chat's field or Life's.
    /// Nothing is sent. Not taken, `cards` gives his words back; a chat's field says why itself, Life's says it by the draft.
    func saveDraftEdit(_ submission: DraftEditSubmission, in chat: ChatPageTarget? = nil) {
        let (edit, target, pairing) = (submission.edit, pairedLife, cards.pairing)
        guard !edit.isByHand || !submission.changed.isEmpty else {
            Motion.animate(Motion.keyboard) { cards.cancelDraftEdit(in: chat) }
            return
        }
        guard submission.isComplete else { return }
        Task {
            if let chat {
                _ = await messaging.sends(chat).answerDraft(.edit(submission), ref: edit.ref)
                return
            }
            await commitDraftEdit(submission, for: target)
            guard pairing == cards.pairing, case .failed(let failure, _) = state(of: .answer(ref: edit.ref)),
                let version = cards.askOnAMatter(edit.ref)?.requestForOwner?.cardVersion ?? edit.cardVersion
            else { return }
            DraftTaps.shared.refused(edit.ref, cardVersion: version, why: failure.reason)
        }
    }

    /// His change of a draft sent: by hand, Life replaces the card with his exact text (ordered after any in-flight
    /// matter hand-back); by words, its agent redoes it. Bound to the edit session and exact visible words captured at
    /// Send tap time so typing more words, cancelling/reopening the same card, or a competing answer during hand-back
    /// never submits stale or newly-typed words or clears the field.
    /// Never kept for later out of reach: the words stay in the field. The hand edit's new
    /// card, the one a Send answers next (never the withdrawn one); nil for a change by words or an edit not made.
    @discardableResult
    func commitDraftEdit(_ submission: DraftEditSubmission, for target: PairedLife? = nil) async
        -> AnswerResult.EditedCard?
    {
        guard !state(of: .answer(ref: submission.edit.ref)).isRunning, !isOutOfReach else { return nil }
        DraftTaps.shared.forget(submission.edit.ref)
        guard
            let request = await cards.waitForHandBackAndCommit(
                submission, isCardBusy: { self.state(of: .answer(ref: submission.edit.ref)).isRunning })
        else { return nil }
        let outcome = await answer(request, for: target, delivery: .sendNow)
        if case .succeeded(let proof, _) = outcome {
            let made: String? = if case .answered(let result) = proof { result.editedCard?.cardVersion } else { nil }
            cards.changeSettled(request.ref, isTaken: true, made: made)
        } else {
            cards.changeSettled(request.ref, isTaken: false)
        }
        guard case .succeeded(.answered(let result), _) = outcome else { return nil }
        // The push showed the words before his edit: it goes, so no Send there names the old version (plan
        // 2026-12-18-unified-draft, decision 7).
        await Self.removeNotifications(ofCard: submission.edit.ref)
        return result.editedCard
    }

    /// Takes back every delivered push of the card `ref` (`OwnerRequestNotification.refKey`).
    @concurrent nonisolated static func removeNotifications(ofCard ref: String) async {
        #if DEBUG
            if E2E.isOn { return }  // the simulator's notification center may never answer
        #endif
        let center = UNUserNotificationCenter.current()
        let shown = await center.deliveredNotifications().filter {
            OwnerRequestNotification.shownRef(in: $0.request.content.userInfo) == ref
        }
        center.removeDeliveredNotifications(withIdentifiers: shown.map(\.request.identifier))
    }

    /// One-tap Later on an ask: sends no `until` so Life binds its persisted `askAgainAt` (SHARED-RULES §11).
    @discardableResult
    func later(_ ref: String, for target: PairedLife? = nil) async -> ActionState<ActionProof> {
        await answer(.later(ref), for: target, delivery: .queueIfOutOfReach)
    }

    // MARK: Discard

    /// His Discard of a draft: it leaves every page at the tap, with Undo in a toast, and Life hears it only once the
    /// Undo is over or he leaves the app; out of reach it waits in the queue. Refused, the draft is back with why.
    /// `chat`: the page that shows it, read again after.
    func discardDraft(_ ref: String, cardVersion: String, option: String, in chat: ChatPageTarget?) {
        DraftTaps.shared.markDiscarding(ref, cardVersion: cardVersion)
        let (paired, subject) = (pairedLife, Toast.Subject.notice("discard-\(ref)"))
        let request = AnswerRequest(ref: ref, options: [option], cardVersion: cardVersion)
        toasts.post(
            Toast(
                mark: .trash, title: "Draft discarded",
                action: .init(label: GlanceCopy.undo) { [toasts] in
                    Motion.animate(Motion.turn) { DraftTaps.shared.undoDiscard(of: ref) }
                    self.updateBadge()
                    self.publishHomeCards()
                    toasts.withdraw(subject)
                }),
            about: subject, stay: .seconds(DraftTaps.undoSeconds))
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "discard") { awake.end() }
        Task {
            await DraftTaps.shared.discard(ref, cardVersion: cardVersion) {
                self.updateBadge()
                self.publishHomeCards()
                await Self.undoTime()
                toasts.withdraw(subject)
            } commit: {
                let why = await self.commitDiscard(request, for: paired, in: chat)
                // Undone or refused at once, the draft is back and so are the words he had begun.
                if why == nil { self.cards.forgetDraftEdit(ref) }
                return why
            }
            // Refused, it waits on him again.
            self.publishHomeCards()
            self.updateBadge()
            awake.end()
        }
    }

    /// Ends the Undo of a draft he discarded: he asks for another, so this one is gone for good.
    func endDiscardUndo(of ref: String) {
        toasts.withdraw(.notice("discard-\(ref)"))
        Task {
            await DraftTaps.shared.endUndo(of: ref)
            publishHomeCards()
        }
    }

    /// Undo's few seconds, over at once when he leaves the app.
    private static func undoTime() async {
        let left = UIApplication.didEnterBackgroundNotification
        await withTaskGroup(of: Void.self) { group in
            group.addTask {
                do { try await Task.sleep(for: .seconds(DraftTaps.undoSeconds)) } catch { /* he left the app */  }
            }
            group.addTask { for await _ in NotificationCenter.default.notifications(named: left) { return } }
            _ = await group.next()
            group.cancelAll()
        }
    }

    /// Why Life did not take the discard; nil once it did, or once it waits for Life.
    private func commitDiscard(_ request: AnswerRequest, for paired: PairedLife?, in chat: ChatPageTarget?) async
        -> String?
    {
        guard let paired else { return ActionFailure(.notPaired).reason }
        var outcome = await answer(request, for: paired, delivery: .queueIfOutOfReach)
        // Life went out of reach as it left: kept for its return, under the same tap's key.
        if case .failed(let failure, _) = outcome, failure.retry == .allowed, isOutOfReach {
            outcome = await answer(request, for: paired, delivery: .queueIfOutOfReach)
        }
        if let chat, !isOutOfReach { await messaging.rereadDrafts(in: chat) }
        guard case .failed(let failure, _) = outcome else { return nil }
        return failure.reason
    }

    /// Whether he discarded this version of a draft: just now, or in the queue since before the app last closed.
    func isDraftDiscarded(_ ref: String, cardVersion: String, options: [RequestForOwner.Option]) -> Bool {
        if DraftTaps.shared.isDiscarded(ref, cardVersion: cardVersion) { return true }
        guard let entry = cards.queued.entry(for: ref), entry.request.cardVersion == cardVersion else { return false }
        return options.contains { $0.isDiscard && entry.request.options == [$0.id] }
    }

    /// His Undo of an answer or a send (`answer_request_for_owner`'s `undo`): an attempt; the ask says how it went.
    func undo(_ ref: String, for target: PairedLife? = nil) async {
        guard case .succeeded = await answer(.undoing(ref), for: target, delivery: .sendNow) else { return }
        DraftTaps.shared.answerUndone(ref)
    }

    /// His Stop while Life changes a draft: Life hears it once his ask to change it has, so his Send is back.
    func stopDraftChange(_ ref: String) async {
        let paired = pairedLife
        while state(of: .answer(ref: ref)).isRunning {
            do { try await Task.sleep(for: .milliseconds(50)) } catch { return }
        }
        await answer(.stoppingRevision(ref), for: paired, delivery: .sendNow)
    }

    /// The Life the phone is paired with now, as an answer decided now captures it (`PairedLife`).
    var pairedLife: PairedLife? { reachability.pairedLife }

    /// His phone's approval of one purchase, over the computer link only. Never queued, never retried.
    func purchase(_ approval: PurchaseApproval, browser: String, for target: PairingTarget) async throws
        -> PurchaseApproval.Outcome
    {
        try await api.purchase(approval, browser: browser, for: target)
    }

    /// The answer's call alone, until Life's answer to it, to the Life it was decided for (`life`) and no other: one
    /// decided under an earlier pairing, or none, is refused here and never sent. Returns this attempt's own outcome so
    /// a late completion after Mac-silence never reads a retry's state from the shared book.
    private func send(_ request: AnswerRequest, for life: PairedLife?) async -> ActionState<ActionProof> {
        if cards.askOnAMatter(request.ref)?.requestForOwner?.includesPayment(in: request) == true {
            return .failed(ActionFailure(.refused("Open this purchase on your iPhone.")), steps: [])
        }
        let key = ActionKey.answer(ref: request.ref)
        guard runs[key]?.isRunning != true else { return state(of: key) }
        guard let life else {
            await refuseUnpaired(request)
            return state(of: key)
        }
        guard life.generation == parties.generation.current else { return .idle }
        let (tap, generation) = (cards.taps.key(for: request), parties.generation)
        let run: ActionRuns<ActionKey>.Run = await runs.performAnswer(request, under: key, tap: tap) { [runner] in
            await runner.answer(
                request, key: tap, for: life,
                whilePaired: { generation.current == life.generation }, emit: $0)
        }
        // Silenced, its tap's key stays: the same tap may already run again with it.
        if !run.isSilenced, life.generation == runs.pairing {
            cards.taps.ended(request, as: run.outcome)
            if case .failed(let failure, _) = run.outcome, let stopped = failure.stopped, stopped.remainder != nil,
                let parent = cards.askOnAMatter(request.ref), let draft = parent.requestForOwner?.draft
            {
                let words =
                    cards.editedWords(
                        of: parent.ref, cardVersion: parent.requestForOwner?.cardVersion, in: nil)?.map(\.text)
                    ?? draft.bubbleWords
                cards.recordStoppedRemainder(
                    parent: parent, stopped: stopped, request: request, words: words, at: now())
            }
        }
        return life.generation == runs.pairing ? run.outcome : .idle
    }

    /// Settles an unlock card locally once the computer answered `not-locked` (which already withdraws open unlock
    /// cards on the host): marks the tap confirmed without forging `ownerVerified: true`, then refreshes the thread.
    private func settleAlreadyUnlocked(
        _ request: AnswerRequest, for target: PairedLife?, settled: (ActionState<ActionProof>) -> Void
    ) async {
        guard let life = target ?? pairedLife, life.generation == parties.generation.current else { return }
        let (shown, pairing) = (cards.askOnAMatter(request.ref), cards.pairing)
        let run = await runs.performAnswer(request, under: .answer(ref: request.ref), tap: nil) { emit in
            emit(.started)
            emit(.succeeded(.recorded))
        }
        guard life.generation == runs.pairing else { return }
        settled(run.outcome)
        if let shown, ThreadRequests.settles(by: request, as: run.outcome) {
            cards.keepAnswered(shown, by: request, at: now(), pairing: pairing)
            publishHomeCards()
        }
        await refreshItems()
    }

    /// Records a pre-send failure scoped to `request`'s card version so the card shows why nothing left and stays retryable.
    private func failAnswer(_ request: AnswerRequest, _ failure: ActionFailure) async {
        await runs.performAnswer(request, under: .answer(ref: request.ref), tap: nil) { emit in
            emit(.started)
            emit(.failed(failure))
        }
    }

    /// An action with no Life to go to: refused before anything leaves the phone, as not paired.
    private func refuseUnpaired(_ request: AnswerRequest) async {
        await failAnswer(request, ActionFailure(.notPaired))
    }

    // MARK: Offline

    /// Back in reach, his answers taken meanwhile go (`ThreadRequests.flush`), then the cards are read again.
    func flushQueued() async {
        guard !isOutOfReach, let origin = pairedOrigin, let clientID = pairedClientID, !clientID.isEmpty,
            !cards.queued.entries.isEmpty
        else { return }
        let generation = parties.generation
        // The pages that show what was queued read their drafts again after.
        let pages = Set(cards.queued.entries.compactMap { cards.ask($0.request.ref)?.requestForOwner?.chatPage })
        let discards = Set(
            cards.queued.entries.filter { entry in
                cards.ask(entry.request.ref)?.requestForOwner?.options.contains {
                    $0.isDiscard && entry.request.options == [$0.id]
                } == true
                    || entry.request.cardVersion.map {
                        DraftTaps.shared.isDiscarded(entry.request.ref, cardVersion: $0)
                    } == true
            }.map(\.request.ref))
        await cards.flush(origin: origin, clientID: clientID, now: now) { entry in
            let key = ActionKey.answer(ref: entry.request.ref)
            // Never overwrite an already-running answer's ownership token; return `.running` so `flush` retains it.
            if state(of: key).isRunning { return state(of: key) }
            let life = PairedLife(origin: entry.origin, clientID: entry.clientID, generation: generation.current)
            let run: ActionRuns<ActionKey>.Run = await runs.performAnswer(
                entry.request, under: key, tap: entry.key
            ) { [runner] in
                await runner.answer(
                    entry.request, key: entry.key, for: life,
                    whilePaired: { generation.current == life.generation }, emit: $0)
            }
            let outcome: ActionState<ActionProof> = life.generation == runs.pairing ? run.outcome : .idle
            if discards.contains(entry.request.ref), let cardVersion = entry.request.cardVersion,
                case .failed(let failure, _) = outcome, failure.retry != .allowed || failure.mayHaveHappened
            {
                DraftTaps.shared.refused(entry.request.ref, cardVersion: cardVersion, why: failure.reason)
            }
            return outcome
        }
        updateBadge()
        publishHomeCards()
        await refreshItems()
        for page in pages { await messaging.rereadDrafts(in: page) }
    }
}
