import Foundation
import Glance
import LifeCache
import LifeReadState
import LifeTransport
import LifeWire
import Observation
import Wire

extension LifeThread {
    /// Whether an ask is active or reconnecting.
    public var isWorking: Bool { entries.contains { $0.phase == .sending } }

    private func isStoppableWireEntry(_ w: ThreadWireEntry) -> Bool {
        w.answer == nil && w.error == nil && w.answeredAt == nil
            && !(w.askKey ?? "").isEmpty
            && !pending.contains {
                ($0.phase != .sending || isStopping($0.id)) && ($0.entry == w.id || isTheAsk($0, w))
            }
    }

    /// Exact stoppable `askKey` for a specific row, or nil if that row is already settled or has no server key.
    private func stoppableKey(for id: UUID) -> String? {
        if let row = pending.first(where: { $0.id == id }) {
            return row.pressId == nil && row.phase == .sending && !row.key.isEmpty ? row.key : nil
        }
        return wire.first(where: { stableRowID(for: $0.id) == id && isStoppableWireEntry($0) })?.askKey
    }

    /// Forgets the Stop of each row that ended. One of an ask this phone does not hold waits for Life's word.
    func clearEndedStops() {
        guard !owedStops.isEmpty else { return }
        for (id, stop) in owedStops {
            let row = pending.first { $0.id == id }
            let record = wire.first { stableRowID(for: $0.id) == id }
            let hasEnded =
                row.map { $0.phase != .sending } ?? record.map(Self.isSettled) ?? stop.isConfirmed
            if hasEnded { owedStops[id] = nil }
        }
    }

    /// Not one this phone already saw end, or whose Stop it owes, for that record is only older.
    private var stoppableWireEntry: ThreadWireEntry? {
        wire.last { isStoppableWireEntry($0) && !isStopping(stableRowID(for: $0.id)) }
    }

    /// Whether a specific ask can currently be stopped (active with a known key and not already stopping).
    public func canStop(entryID id: UUID) -> Bool {
        !isStopping(id) && stoppableKey(for: id) != nil
    }

    /// Whether the active turn has a stoppable key (`pending` or the latest running `wire` turn carrying an `askKey`).
    public var canStop: Bool {
        pending.contains {
            $0.pressId == nil && $0.phase == .sending && !isStopping($0.id)
        }
            || stoppableWireEntry != nil
    }

    /// The one message whose line says Life is at work: his newest still open, spoken ones included. Words Life already
    /// said stay with the message they followed.
    public var activityID: UUID? {
        let current = now()
        return entries.last {
            $0.phase == .sending
                && (live[$0.id] != nil || $0.progress != nil
                    || ($0.entry != nil && current.timeIntervalSince($0.at) < 600))
        }?.id
    }

    /// What Life answered to a Stop. An answer that is not one (its agent service is down) has no `done`.
    struct StopReply: Decodable {
        let done: Bool?
        /// The ask had already ended.
        let ended: Bool?
        let what: String?
    }

    /// nil: Life could not be asked, or said nothing this phone understands. The Stop stays owed.
    func askStop(_ request: MainSessionRequest, key: String?) async -> StopReply? {
        do {
            let text = try await api.askLife(request, answerKey: key) { _ in
                // A Stop streams no response body.
            }
            return try JSONDecoder().decode(StopReply.self, from: Data(text.utf8))
        } catch {
            return nil
        }
    }

    /// Sends Life every Stop it has not confirmed, the wakes' cancels first, and keeps trying while there are any.
    func flushStops() async {
        let pairing = currentPairing
        await flushWakeCancels()
        for stop in notificationStops {
            guard pairing == currentPairing else { return }
            _ = await resolveNotificationStop(stop)
        }
        for id in Array(owedStops.keys) {
            guard pairing == currentPairing else { return }
            await sendStop(id, in: pairing)
            guard pairing == currentPairing else { return }
            sendAsksHeldByStops(in: pairing)
        }
        guard pairing == currentPairing else { return }
        retryStops()
    }

    var owesLifeAStop: Bool {
        !notificationStops.isEmpty || !pendingWakeCancels.isEmpty || owedStops.values.contains { !$0.isConfirmed }
    }

    /// Coming back online starts it again (`sendWaiting`).
    func retryStops() {
        guard stopRetry == nil, owesLifeAStop, canReconnect else { return }
        stopRetry = Task { [weak self] in
            var delay = 1
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                guard let self, canReconnect, owesLifeAStop else { break }
                await flushStops()
                delay = min(delay + delay, Self.retryLimitSeconds)
            }
            if !Task.isCancelled { self?.stopRetry = nil }
        }
    }

    private func sendStop(_ id: UUID, in pairing: (Int, Int)) async {
        guard let stop = owedStops[id], !stop.isConfirmed, stopsFlying.insert(id).inserted else { return }
        // Only a question's key is asked with again: its Stop says when, so it never holds back a later tap. A computer
        // from before that field refuses it.
        var reply: StopReply?
        if QuestionReply.isTap(stop.key) {
            reply = await askStop(.stop(at: stop.at), key: stop.key)
            if pairing == currentPairing, reply?.what?.hasSuffix("refused: 400") == true {
                reply = await askStop(.stop, key: stop.key)
            }
        } else {
            reply = await askStop(.stop, key: stop.key)
        }
        guard pairing == currentPairing else { return }
        stopsFlying.remove(id)
        guard let done = reply?.done, owedStops[id] != nil else { return }
        if done {
            owedStops[id]?.isConfirmed = true
            save()
            // Its stream says how it ended.
            if flying.contains(id) { return }
        }
        // Life's record may already say: an answer that won the race, or an older computer that no longer has the turn.
        await refreshConversation?()
        guard pairing == currentPairing else { return }
        clearEndedStops()
        guard owedStops[id] != nil else { return }
        let isHeld = pending.contains { $0.id == id && $0.phase == .sending } && !flying.contains(id)
        if done {
            if isHeld { endStopped(id) }
        } else if reply?.ended == true {
            owedStops[id] = nil
            save()
            // Its end is further back than the read: asked again under its key, Life only says it.
            if isHeld {
                let screen = pending.first { $0.id == id }?.screen
                Task { await deliver(id, screen: screen ?? MainSessionScreen(), in: pairing) }
            }
        }
    }

    /// His ask is over by his Stop, on this phone's word: it never left, or Life took the Stop and has no answer.
    private func endStopped(_ id: UUID, remove: Bool = false) {
        live[id] = nil
        owedStops[id] = nil
        update(id) { ($0.phase, $0.mayHaveGone) = (.stopped, nil) }
        if let key = pending.first(where: { $0.id == id })?.key { endTrace(key, .stopped) }
        if remove { pending.removeAll { $0.id == id } }
        save()
    }

    /// Whether an earlier ask under `ask`'s key still waits for its Stop, which would take this one too.
    func isHeldByStop(_ ask: ThreadEntry) -> Bool {
        owedStops.contains { $0.key != ask.id && $0.value.key == ask.key && !$0.value.isConfirmed }
    }

    private func sendAsksHeldByStops(in pairing: (Int, Int)) {
        for ask in pending where ask.phase == .waiting && QuestionReply.isTap(ask.key) && !isHeldByStop(ask) {
            Task { await deliver(ask.id, screen: ask.screen ?? MainSessionScreen(), in: pairing) }
        }
        drainNextQueuedAskIfIdle()
    }

    static func screen(on about: ThreadWireEntry.About) -> MainSessionScreen {
        MainSessionScreen(open: about.ref, tab: "thread", title: about.title)
    }

    /// Ask about the open item or matter.
    @discardableResult public func tell(
        about: ThreadWireEntry.About, matter: String? = nil, _ words: String, files: [ThreadFile] = [],
        input: MainSessionRequest.Input? = nil
    ) -> UUID? {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty || !files.isEmpty else { return nil }
        return ask(
            matter != nil ? words : about.told(words), files: files, screen: Self.screen(on: about),
            input: input, matter: matter, about: about)
    }

    /// A change on his phone (a permission, a screen opened), kept for his next words: one per key, the latest.
    public func note(_ key: PhoneChange.Key, _ value: PhoneChange.Value) {
        changes.removeAll { $0.key == key }
        changes.append(PhoneChange(at: now(), key: key, value: value))
        save()
    }

    /// Remember the first value silently and record only subsequent permission changes.
    public func noteState(_ key: PhoneChange.Key, _ value: PhoneChange.Value) {
        guard known[key] != value else { return }
        if known.updateValue(value, forKey: key) == nil { save(); return }
        note(key, value)
    }

    /// Resume offline and disconnected asks in order.
    public func sendWaiting(screen: MainSessionScreen) async {
        await flushStops()
        let pairing = currentPairing
        if !owedStops.isEmpty {
            await refreshConversation?()
            guard pairing == currentPairing else { return }
        }
        guard sendingWaitingPairing.map({ $0 == pairing }) != true else { return }
        sendingWaitingPairing = pairing
        defer { if sendingWaitingPairing.map({ $0 == pairing }) == true { sendingWaitingPairing = nil } }
        for e in pending where e.phase == .waiting || (e.phase == .sending && !flying.contains(e.id)) {
            guard pairing == currentPairing else { return }
            await deliver(e.id, screen: screen, in: pairing)
        }
        guard pairing == currentPairing else { return }
        drainNextQueuedAskIfIdle()
    }

    /// Takes up an ask that was interrupted while Life worked on it: new words naming it, so nothing it did runs twice.
    public func continueAsk(_ id: UUID, screen: MainSessionScreen) {
        guard let interrupted = entries.first(where: { $0.id == id }), interrupted.isInterrupted,
            !pending.contains(where: {
                $0.continues == interrupted.entry && ($0.phase == .sending || $0.phase == .waiting)
            })
        else { return }
        // "Continue" answers nothing, but it goes on with what he tapped.
        let key = keyAgain(for: interrupted)
        ask(
            "Continue", screen: screen, matter: interrupted.matter, continues: interrupted.entry,
            key: QuestionReply.isTap(key) ? Self.tapKey() : key)
    }

    /// A tap on his question when Life couldn't answer: the same words, as a new ask. Never an interrupted one.
    public func askAgain(_ id: UUID, screen: MainSessionScreen) {
        // A recording needs review in the composer. Never replay it as a typed instruction.
        guard let entry = entries.first(where: { $0.id == id }), entry.canAskAgain, entry.spoken == nil else {
            return
        }
        guard let at = pending.firstIndex(where: { $0.id == id && $0.phase == .failed }) else {
            guard let old = entries.first(where: { $0.id == id && $0.phase == .failed && $0.follows == nil }),
                let number = old.entry
            else { return }
            retried.insert(number)
            ask(
                old.words, files: old.files ?? [], screen: old.about.map(Self.screen(on:)) ?? screen, input: old.input,
                matter: old.matter, about: old.about, key: keyAgain(for: old))
            return
        }
        let pairing = currentPairing
        // A question's tap Life never replied to, or an ask that may have reached Life on an earlier try, keeps its key.
        let isUntakenTap =
            pending[at].entry == nil && pending[at].isRefused != true
            && QuestionReply.isTap(pending[at].key)
        let key = (pending[at].mayHaveGone == true || isUntakenTap) ? pending[at].key : keyAgain(for: pending[at])
        (pending[at].entry, pending[at].replyEntry, pending[at].memoryReceipt) = (nil, nil, nil)
        (pending[at].isRefused, pending[at].isVoiceUnverified) = (nil, nil)
        askedKey = key
        (pending[at].phase, pending[at].key, pending[at].why) = (.sending, key, nil)
        (pending[at].code, pending[at].failureAction) = (nil, nil)
        traces[pending[at].key] = AskTrace(began: now())
        asksSent += 1
        // An answer to a question stays where he reads it.
        if QuestionReply.parse(key) == nil { scroll.go(.sent(id)) } else { scroll.go(.hold) }
        save()
        Task { await deliver(id, screen: screen, in: pairing) }
    }

    private func resolveNotificationStop(_ stop: NotificationStop) async -> UUID? {
        let pairing = currentPairing
        let target = PairingTarget(origin: stop.origin, clientID: stop.client)
        let read: ThreadRead
        do {
            read = try await api.readLifeConversation(pushId: stop.push, for: target, timeout: 10)
        } catch { return nil }  // Keep the push for the next connection.
        guard pairing == currentPairing, notificationStops.remove(stop) != nil else { return nil }
        defer { save() }
        guard let match = read.matchedEntryId, stop.shown == nil || stop.shown == match,
            let entry = read.entries.first(where: { $0.id == match }),
            let key = entry.askKey, key.hasPrefix("entry_"),
            entry.answeredAt == nil, entry.answer == nil, entry.error == nil
        else { return nil }
        let id = stableRowID(for: match)
        if owedStops[id] == nil { owedStops[id] = OwedStop(key: key, at: now()) }
        return id
    }

    /// Only the paired connector's exact push match can supply the key. Never stop whichever ask is newest.
    public func actOnNotification(
        _ action: ThreadNotification.Action, route: NotificationRoute, paired: PairedLife?
    ) async -> Bool {
        let pairing = currentPairing
        guard case .thread(let push?, let shown, let origin, let client) = route,
            let paired, PairingStamp(life: origin, client: client).matches(paired)
        else { return false }
        if case .reminder(let answer) = action { return await answerReminder(answer, paired: paired) }
        // Queued before any read: the read's 10 s are background time the send needs.
        if case .answer(let tap) = action {
            await sendTapped(tap)
            return true
        }
        if case .stop = action {
            let stop = NotificationStop(push: push, shown: shown, origin: paired.origin, client: paired.clientID)
            notificationStops.insert(stop)
            save()
            await savesWritten()
            guard pairing == currentPairing else { return false }
            guard let id = await resolveNotificationStop(stop) else {
                retryStops()
                return false
            }
            await flushStops()
            return pairing == currentPairing && owedStops[id]?.isConfirmed != false
        }
        let read = try? await api.readLifeConversation(pushId: push, for: paired.target, timeout: 10)
        let entry = read?.matchedEntryId.flatMap { id in
            shown == nil || shown == id ? read?.entries.first(where: { $0.id == id }) : nil
        }
        guard pairing == currentPairing else { return false }
        // His words are never lost: with no entry to read, they wait in the chat's own queue all the same.
        if case let .reply(words, about) = action {
            let screen =
                entry.map(ThreadNotification.replyScreen(for:))
                ?? MainSessionScreen(tab: "thread", title: about.map { "Reply to the reminder: \($0)" })
            return ask(words, screen: screen) != nil
        }
        return false
    }

    /// His answer tapped on a notification, as the first reply to that question: queued and on disk, then sent. Returns
    /// once Life has it, or the attempt ended or took too long, with the notification saying which.
    private func sendTapped(_ tap: ThreadNotification.TappedAnswer) async {
        restoreIfNeeded()
        // He answered again in Life since: the old notification's answer is no longer his.
        guard !questionReplies(to: tap.holder).contains(where: { $0.reply > 0 }) else {
            await sayOfTappedAnswer?(tap, .alreadyAnswered)
            return
        }
        let key = QuestionReply.key(entry: tap.holder, reply: 0)
        let pairing = currentPairing
        let screen = MainSessionScreen(tab: "thread", title: tap.title)
        // One he stopped, or that failed before Life had it, never stands in this tap's way (`questionReplies`).
        pending.removeAll { $0.key == key && $0.entry == nil && ($0.phase == .stopped || $0.phase == .failed) }
        let id: UUID
        if let at = pending.firstIndex(where: { $0.key == key }) {
            let row = pending[at]
            guard row.words == tap.words else {
                await sayOfTappedAnswer?(tap, .alreadyAnswered)
                return
            }
            // Only an answer, or a call now hearing from Life, says it has the words: a row this phone left may have
            // failed there since. Anything else asks again under the same key.
            guard row.phase != .answered, !(flying.contains(row.id) && (live[row.id]?.lineCount ?? 0) > 0) else {
                // Still running: if it fails, its notification must stop saying Life has the answer.
                if row.phase != .answered { tapsAsked[row.id] = tap }
                await sayOfTappedAnswer?(tap, .received)
                return
            }
            if row.phase == .failed || row.phase == .stopped {
                (pending[at].entry, pending[at].replyEntry, pending[at].memoryReceipt) = (nil, nil, nil)
                (pending[at].why, pending[at].code) = (nil, nil)
            }
            if row.phase != .sending { pending[at].phase = .waiting }
            pending[at].tapped = tap
            id = row.id
            save()
        } else {
            let record = wire.first { $0.askKey == key }
            if let record, record.words != tap.words {
                await sayOfTappedAnswer?(tap, .alreadyAnswered)
                return
            }
            // A record that failed, or is not answered yet, is asked again: Life says how it went.
            if let record, record.answer != nil, record.error == nil {
                await sayOfTappedAnswer?(tap, .received)
                return
            }
            guard let asked = ask(tap.words, screen: screen, key: key, tapped: tap) else { return }
            id = asked
        }
        tapsAsked[id] = tap
        let limit = Task { [weak self, tappedLimit] in
            try? await Task.sleep(for: tappedLimit)
            if !Task.isCancelled { self?.endTappedWaits(id) }
        }
        await withCheckedContinuation { (waiting: CheckedContinuation<Void, Never>) in
            tappedWaits[id, default: []].append(waiting)
            Task { await deliver(id, screen: screen, in: pairing) }
        }
        limit.cancel()
        if pairing == currentPairing, pending.contains(where: { $0.id == id && $0.tapped != nil }) {
            await sayOfTappedAnswer?(tap, .notSent)
        }
        await savesWritten()
    }

    func endTappedWaits(_ id: UUID) {
        tappedWaits.removeValue(forKey: id)?.forEach { $0.resume() }
    }

    /// Life has the ask: a tapped one says so, once.
    func confirmTapped(_ id: UUID) async {
        guard let at = pending.firstIndex(where: { $0.id == id }), let tap = pending[at].tapped else { return }
        pending[at].tapped = nil
        save()
        await sayOfTappedAnswer?(tap, .received)
        endTappedWaits(id)
    }

    /// Whether this end of a call proves Life holds the words: an ask joined after it ended has no `received` line, only
    /// its stored answer. An error reply ends the tap as failed instead.
    static func isHeld(_ result: Result<MainSessionResult, MCPError>) -> Bool {
        switch result {
        case .success(.reply), .success(.working): true
        case .success(.error), .failure: false
        }
    }

    /// His tap on a reminder, from the thread or its notification: shown once Life holds it. A Done or Later that can't
    /// reach Life stands here and is sent later; anything else changes nothing.
    public func answerReminder(_ answer: ReminderAnswer, paired: PairedLife?) async -> Bool {
        let pairing = currentPairing
        guard let paired else { return false }
        var told: ReminderAnswered?
        do {
            if let reminderRinger, answer.answer == .done || answer.answer == .later {
                told = try await reminderRinger.answer(answer, paired: paired)
                if told == nil, pairing == currentPairing {
                    standKept(answer)
                    return true
                }
            } else {
                told = try await api.answerReminder(answer, for: paired.target)
            }
        } catch {
            // Refused or lost: this phone's own rings, which his tap may have moved, are asked for again.
            remindersMoved?()
        }
        let isSaved = told?.done == true
        guard pairing == currentPairing else { return isSaved }
        if let told {
            stand(told.reminder, for: answer.id)
            save()
            remindersMoved?()
        }
        // Lost on the way: the read says how it stands.
        await refreshConversation?()
        return isSaved
    }

    /// Whether a ring of reminder `id` rung since `since` is on the thread.
    public func showsRing(of id: String, since: Date) -> Bool {
        wire.contains { $0.reminder?.id == id && $0.at >= since }
    }

    /// His Done or Later that Life has not heard yet, on its row. No Undo until it has.
    private func standKept(_ answer: ReminderAnswer) {
        let rows = wire.flatMap { ($0.reminders ?? []) + [$0.reminder].compactMap { $0 } }
        guard var reminder = rows.last(where: { $0.id == answer.id }) else { return }
        reminder.state = answer.answer == .done ? .done : .later
        reminder.again = answer.at.flatMap(Date.init(wire:))
        reminder.undo = nil
        stand(reminder, for: answer.id)
        save()
    }

    /// Puts reminder `id` as Life now has it on its row, however old its entry: a page read never reaches that far back. Gone,
    /// or with nothing to answer on its ring, it leaves.
    private func stand(_ reminder: ThreadWireEntry.Reminder?, for id: String) {
        wire = wire.compactMap { entry in
            var entry = entry
            if entry.reminder?.id == id {
                guard let reminder, reminder.state != .set else { return nil }
                entry.reminder = reminder
            }
            entry.reminders = entry.reminders?.compactMap { $0.id == id ? reminder : $0 }
            return entry
        }
    }

    /// Lets go of an ask still waiting for Life, which never got it: nothing sends it once Life is back.
    public func drop(waiting id: UUID) {
        guard let ask = pending.first(where: { $0.id == id }), ask.phase == .waiting,
            ask.mayHaveGone != true, !flying.contains(id)
        else {
            return
        }
        endStopped(id, remove: true)
        cancelWake(of: ask)
    }

    /// The recording of a "Hey Life" he stopped may still reach Life: its wake starts nothing then. For a follow-up,
    /// only what he said from its start.
    func cancelWake(of ask: ThreadEntry) {
        guard let wake = ask.wakeStart else { return }
        // A later Stop must not cover other recordings made since this ask went.
        let cancel = HeyLifeCancel(wakeStart: wake, rest: ask.speechStart.flatMap { $0 > wake ? $0 : nil })
        enqueueWakeCancels([cancel], through: ask.at)
    }

    /// Stop the active ask targeted by the composer, reusing the exact-ask stop path.
    public func stop() async {
        stopSayingStillListening()
        if let running = pending.first(where: {
            $0.pressId == nil && $0.phase == .sending && !isStopping($0.id)
        }) {
            await stop(running.id)
            return
        }
        guard isWorking, let wireEntry = stoppableWireEntry else { return }
        await stop(stableRowID(for: wireEntry.id))
    }

    /// Stop one exact ask by row ID. One that never left ends here. Any other may be with Life: its Stop is kept until
    /// Life confirms it, and its row says "Stopping…" until then.
    public func stop(_ id: UUID) async {
        guard !isStopping(id), let key = stoppableKey(for: id), let entry = entries.first(where: { $0.id == id }) else {
            return
        }
        if isHeyLifeRow(entry) { stopSayingStillListening() }
        if pending.contains(where: { $0.id == id && $0.mayHaveGone != true }), !flying.contains(id) {
            endStopped(id)
            cancelWake(of: entry)
            return
        }
        owedStops[id] = OwedStop(key: key, at: now())
        save()
        // Only the sending phone can cancel a wake. Other devices stop the exact ask by key.
        if let local = pending.first(where: { $0.id == id }) { cancelWake(of: local) }
        await flushStops()
    }

    /// His reaction to an answer (one emoji; the same again takes it off the screen only, Life keeps its copy).
    public func react(_ id: UUID, with emoji: String) async {
        let pairing = currentPairing
        guard let number = entries.first(where: { $0.id == id })?.entry else { return }
        reacted[number] = emoji
        update(id) { $0.ownerReaction = emoji }
        save()
        guard pairing == currentPairing else { return }
        _ = try? await api.askLife(.react(entry: number, with: emoji), answerKey: nil) { _ in }
    }

    /// "That was me" on a refused wake: Life learns the voice and runs the request in it. Safe to repeat.
    public func confirmVoice(_ id: UUID, start: Double, end: Double) async throws -> OwnerVoiceConfirmation {
        let pairing = currentPairing
        guard let number = entries.first(where: { $0.id == id })?.entry else {
            return OwnerVoiceConfirmation(state: .refused)
        }
        let newest = wire.map(\.id).max() ?? number
        let text = try await api.askLife(.confirmVoice(entry: number, start: start, end: end), answerKey: nil) { _ in }
        let reply = try JSONDecoder.wire.decode(OwnerVoiceConfirmation.self, from: Data(text.utf8))
        if reply.state == .added, pairing == currentPairing { confirmedWake = (now(), newest) }
        return reply
    }

    /// Stops one under-way handed work row by entry and kind (`ask_life` `stop` + `handed`). Returns nil on success,
    /// or a plain error message when Life refused or could not be reached.
    public func stopHanded(_ id: UUID, kind: ThreadWireEntry.Handed.Kind) async -> String? {
        let pairing = currentPairing
        guard let number = entries.first(where: { $0.id == id })?.entry else {
            return "Couldn’t stop it."
        }
        do {
            let text = try await api.askLife(.stopHanded(entry: number, kind: kind), answerKey: nil) { _ in }
            let result = try JSONDecoder.wire.decode(MainSessionRequest.HandedStopResult.self, from: Data(text.utf8))
            guard pairing == currentPairing else { return nil }
            if result.done {
                let outcome = result.outcome ?? "Stopped"
                func markStopped(_ handed: inout [ThreadWireEntry.Handed]) {
                    for i in handed.indices where handed[i].kind == kind {
                        handed[i].running = false
                        handed[i].activity = "stopped"
                        handed[i].outcome = outcome
                        handed[i].waiting = nil
                        handed[i].waitUntil = nil
                    }
                }
                if let at = wire.firstIndex(where: { $0.id == number }) {
                    markStopped(&wire[at].handed)
                }
                update(id) { entry in
                    guard var handed = entry.handed else { return }
                    markStopped(&handed)
                    entry.handed = handed
                }
                save()
                return nil
            }
            return result.why ?? "Couldn’t stop it."
        } catch {
            return error.localizedDescription
        }
    }

    /// Foreground, typing and dictation can arrive together. Only empty presence goes ahead of Send.
    public func keepWarm() async {
        guard canReconnect else { return }
        let at = now()
        if let lastPresence, lastPresence.pairing == currentPairing,
            (0..<15).contains(at.timeIntervalSince(lastPresence.at))
        {
            return
        }
        lastPresence = (currentPairing, at)
        _ = try? await api.askLife(.present, answerKey: nil) { _ in }
    }

    public func wentToBackground() { isOpening = true }

    /// He opened the app on the thread: Life may have one thing to say first (`docs/glossary.md`, first message). Told
    /// once an opening, and only while he does nothing here: `field` at rest, no ask running, the end of the
    /// thread in view. Otherwise nothing is sent, and Life keeps the day's message. Only when Life spoke is the thread
    /// read again. Its message takes the thread to its bottom as it comes in (`adopt`), past an ask pinned at the top
    /// (`docs/design/thread-scroll-acceptance.md` #7), unless he moved it or asked meanwhile. A failure is silent: the
    /// thread opens as usual.
    public func opened(field: ComposerRest) async {
        struct Answer: Decodable { let spoke: Bool? }
        guard !Task.isCancelled, isOpening else { return }
        isOpening = false
        let (pairing, moves) = (currentPairing, scroll.moves)
        guard canReconnect, isOnMainThread, !isWorking, field.isAtRest,
            isAtBottom, !hasPendingExchangeReveal, scroll.jump == nil,
            let answer = try? await api.askLife(
                .opened, answerKey: nil, onProgress: { _ in /* No turn starts, so nothing streams. */ }),
            pairing == currentPairing,
            (try? JSONDecoder().decode(Answer.self, from: Data(answer.utf8)))?.spoke == true
        else { return }
        movesAtFirstMessage = moves
        defer { movesAtFirstMessage = nil }
        await refreshConversation?()
    }

}
