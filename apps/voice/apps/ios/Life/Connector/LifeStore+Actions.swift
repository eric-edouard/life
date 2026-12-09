import Foundation
import LifeConnector
import LocalAuthentication
import os
import UIKit

extension LifeStore {
    // MARK: Actions

    /// Removes an appointment from a delivered calendar notification, only when its `(life, client)` stamp matches the
    /// pairing currently held by the phone, and sends the removal bound to that exact `(origin, clientID)`.
    @discardableResult
    func removeNotifiedAppointment(_ id: String, life: String?, client: String?) async -> ActionState<ActionProof> {
        guard
            let paired = pairedOrigin,
            let currentClient = pairedClientID,
            DecisionNotification.isOf(life: life, client: client, pairedWith: paired, clientID: currentClient)
        else {
            return .failed(ActionFailure(.notPaired), steps: [])
        }
        return await changeAppointment(id, isOn: false, origin: paired, clientID: currentClient)
    }

    /// His Remove (`isOn` false) or Undo of one, from its sheet or its notification: Life's `failed` fails it, with
    /// Life's reason.
    @discardableResult
    func changeAppointment(
        _ id: String, isOn: Bool, origin: URL? = nil, clientID: String? = nil
    ) async -> ActionState<ActionProof> {
        let api = api
        await runs.perform(.appointment(id)) { [runner] in
            await runner.record(emit: $0) { _ in
                let text = try await api.changeAppointment(id, isOn: isOn, at: origin, clientID: clientID)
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
                let text = try await api.holdMatter(id, isHis: isHis, at: life.origin, clientID: life.clientID)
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
                try await api.closeMatter(id, isDropped: isDropped, at: life.origin, clientID: life.clientID)
            }
        }
    }

    /// His halo settings saved: the aura Life kept, as it answered.
    func saveAura(_ aura: AuraSetting) async throws -> AuraSetting {
        guard let kept = AuraSetting.saved(in: try await api.changeSetting(aura: aura)) else {
            throw MCPError.failed("Life did not keep it.")
        }
        return kept
    }

    /// His answer to an ask: sent now, or kept for when Life is back while it is out of reach (a tap on a screen; an
    /// answer from a notification is tried at once). Validates the tap's captured `PairedLife` before either queueing
    /// or sending so a re-pair between tap and task execution never queues or sends to the new Mac, and returns the
    /// pairing-scoped action state captured immediately after send (before any post-send refresh).
    @discardableResult
    func answer(_ request: AnswerRequest, for life: PairedLife? = nil, queueIfOutOfReach: Bool? = nil) async
        -> ActionState<ActionProof>
    {
        let key = ActionKey.answer(ref: request.ref)
        let shouldQueue = queueIfOutOfReach ?? (life == nil)
        let route = AnswerRoute.of(
            request, for: life ?? pairedLife, pairing: parties.generation.current, isRunning: state(of: key).isRunning,
            running: runs.runningAnswer(on: request.ref), mayQueue: shouldQueue, isOutOfReach: isOutOfReach)
        let target: PairedLife
        switch route {
        case .refused:
            await refuseUnpaired(key)
            return state(of: key)
        case .notPaired: return .failed(ActionFailure(.notPaired), steps: [])
        case .sameAnswerRunning: return state(of: key)
        case .anotherAnswerRunning: return .anotherAnswerRunning
        case .queued(let paired, let clientID):
            asks.queue(request, origin: paired.origin, clientID: clientID, at: now())
            updateBadge()
            return .idle
        case .sendNow(let paired): target = paired
        }
        // Leaving the app mid-request does not stop the send.
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "answer") { awake.end() }
        if request.isUndo { asks.unsettle(request.ref) }
        let (shown, pairing) = (asks.ask(request.ref), asks.pairing)
        await send(request, for: target)
        let outcome: ActionState<ActionProof> = target.generation == runs.pairing ? state(of: key) : .idle
        awake.end()
        // The button shows its done for a moment; then, as the card closes, its row is settled at once, before Life's read.
        if let shown, ThreadAsks.settles(shown, by: request, as: outcome) {
            if shouldQueue { try? await Task.sleep(for: .seconds(1)) }
            asks.keepAnswered(shown, by: request, at: now(), pairing: pairing)
        }
        await refreshItems()
        return outcome
    }

    /// A screen's answer, his send tap (`SendTap`): his Face ID first, once, when his switch is on and it sends
    /// (cancelled: nothing is called); a chat draft's answer out of reach is never queued, nothing is called and the
    /// out-of-reach notice stands. False when nothing was called.
    @discardableResult
    func answerTapped(_ request: AnswerRequest, on decision: Decision?, for target: PairedLife? = nil) async -> Bool {
        let tap = SendTap.of(request, on: decision, asksFaceID: AppGroup.asksFaceIDToSend)
        if tap.asksFaceID, await !proveOwner("Send this message") { return false }
        if !tap.mayQueue, isOutOfReach { return false }
        await answer(request, for: target, queueIfOutOfReach: tap.mayQueue)
        return true
    }

    /// His Face ID (or passcode): the app's one `LAContext`; the notification's own is `askOwner`.
    func proveOwner(_ reason: String) async -> Bool {
        (try? await LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) == true
    }

    /// His answer naming who an ask is about: who it is (`who`) or no one (`who` nil).
    func answerNaming(_ decision: Decision, _ request: AnswerRequest?, who: String?, for target: PairedLife? = nil)
        async
    {
        guard let request else { return }
        let life = target ?? pairedLife
        guard let life, life.generation == parties.generation.current else { return }
        asks.named(decision, who: who)
        await answer(request, for: life, queueIfOutOfReach: true)
    }

    /// Starts naming who `decision` is about: his directory is read for the Ask Life field's search.
    func startNaming(_ decision: Decision) {
        asks.startNaming(decision)
        Task { await refreshPeople() }
    }

    /// The field's Send while naming.
    func nameTyped(for target: PairedLife? = nil) async {
        guard let (decision, request, who) = asks.typedName(among: people.value) else { return }
        await answerNaming(decision, request, who: who, for: target)
    }

    /// His change of a draft sent: by hand, Life replaces the card with his exact text (ordered after any in-flight
    /// matter hand-back); by words, its agent redoes it. Bound to the edit session and exact visible words captured at
    /// Send tap time so typing more words, cancelling/reopening the same card, or a competing answer during hand-back
    /// never submits stale or newly-typed words or clears the field.
    /// `mayQueue` false (a chat's draft, `SendTap.mayQueue`) never keeps it for later out of reach.
    func commitDraftEdit(_ submission: ThreadAsks.DraftEditSubmission, for target: PairedLife? = nil, mayQueue: Bool)
        async
    {
        guard !state(of: .answer(ref: submission.edit.ref)).isRunning, mayQueue || !isOutOfReach else { return }
        guard
            let request = await asks.waitForHandBackAndCommit(
                submission, isCardBusy: { self.state(of: .answer(ref: submission.edit.ref)).isRunning })
        else { return }
        await answer(request, for: target, queueIfOutOfReach: mayQueue)
        asks.changeSettled(request.ref)
    }

    /// His Later on an ask: until his own time, or (none) Life picks until when.
    func later(_ ref: String, until: Date? = nil, for target: PairedLife? = nil) async {
        await answer(.later(ref, until: until), for: target, queueIfOutOfReach: true)
    }

    /// His Undo of an answer or a send (`answer_decision`'s `undo`): an attempt; the ask says how it went.
    func undo(_ ref: String, for target: PairedLife? = nil) async {
        await answer(.undoing(ref), for: target, queueIfOutOfReach: false)
    }

    /// The Life the phone is paired with now, as an answer decided now captures it (`PairedLife`).
    var pairedLife: PairedLife? {
        pairedOrigin.map { PairedLife(origin: $0, clientID: pairedClientID, generation: parties.generation.current) }
    }

    /// The answer's call alone, until Life's answer to it, to the Life it was decided for (`life`) and no other: one
    /// decided under an earlier pairing, or none, is refused here and never sent.
    private func send(_ request: AnswerRequest, for life: PairedLife?) async {
        let key = ActionKey.answer(ref: request.ref)
        guard runs[key]?.isRunning != true else { return }
        guard let life else { return await refuseUnpaired(key) }
        guard life.generation == parties.generation.current else { return }
        let (tap, generation) = (asks.taps.key(for: request), parties.generation)
        let isSilenced = await runs.performAnswer(request, under: key, tap: tap) { [runner] in
            await runner.answer(
                request, key: tap, at: life.origin, clientID: life.clientID,
                whilePaired: { generation.current == life.generation }, emit: $0)
        }
        // Silenced, its tap's key stays: the same tap may already run again with it.
        if !isSilenced, life.generation == runs.pairing, let ended = runs[key] {
            asks.taps.ended(request, as: ended)
        }
    }

    /// An action with no Life to go to: refused before anything leaves the phone, as not paired.
    private func refuseUnpaired(_ key: ActionKey) async {
        await runs.perform(key) { emit in
            emit(.started)
            emit(.failed(ActionFailure(.notPaired)))
        }
    }

    // MARK: Offline

    /// Back in reach, his answers taken meanwhile go (`ThreadAsks.flush`), then the asks are read again.
    func flushQueued() async {
        guard !isOutOfReach, let origin = pairedOrigin, let clientID = pairedClientID, !clientID.isEmpty,
            !asks.queued.entries.isEmpty
        else { return }
        let generation = parties.generation
        await asks.flush(origin: origin, clientID: clientID) { entry in
            let key = ActionKey.answer(ref: entry.request.ref)
            // Never overwrite an already-running answer's ownership token; return `.running` so `flush` retains it.
            if state(of: key).isRunning { return state(of: key) }
            let life = PairedLife(origin: entry.origin, clientID: entry.clientID, generation: generation.current)
            await runs.performAnswer(entry.request, under: key, tap: entry.key) { [runner] in
                await runner.answer(
                    entry.request, key: entry.key, at: life.origin, clientID: life.clientID,
                    whilePaired: { generation.current == life.generation }, emit: $0)
            }
            return state(of: key)
        }
        updateBadge()
        await refreshItems()
    }
}
