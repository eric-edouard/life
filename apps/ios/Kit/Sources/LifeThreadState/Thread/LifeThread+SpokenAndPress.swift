import Foundation
import Glance
import LifeCache
import LifeReadState
import LifeTransport
import LifeWire
import Observation
import Wire

extension LifeThread {
    /// The newest ask while no entry of Life's shows it: listening, transcribing, or ended for a reason only the phone
    /// knows, which stays until anything newer lands in the thread. What the thread's bubble and the toast draw.
    public var heyLifeBubble: SpokenAskState? {
        // Once his tap sent the words, his question row stands for them (until newer uncovered speech arrives).
        guard let ask = heyLife.shown, !ask.hasEntry, ask.sent == nil else { return nil }
        // Never surface an empty ambient-noise continuation placeholder until real follow-up words arrive.
        if ask.isContinuation == true, ask.words == nil, ask.phase == .listening || ask.phase == .transcribing {
            return nil
        }
        guard case .ended = ask.phase, let anchor = ask.activeStartedAt ?? ask.wakes.last?.start else { return ask }
        let isSuperseded = wire.contains { $0.at > anchor } || pending.contains { $0.at > anchor }
        return isSuperseded ? nil : ask
    }
    /// Whether `row` is one of this phone's "Hey Life" asks: its working line then keeps room for "Still listening".
    public func isHeyLifeRow(_ row: ThreadEntry) -> Bool { heyLife.holds(key: row.key, entry: row.entry) }

    /// Whether what he says now, with no "Hey Life", still goes with the ask in `row`: his words went, and the reducer
    /// takes more until its own window closes. Not once he tapped Stop, the pendant was lost or Hey Life went off
    /// (`stopSayingStillListening`), nor while new words of his show in the composer.
    public func isStillListening(on row: ThreadEntry) -> Bool {
        guard let ask = heyLife.shown, heyLifeBubble == nil, ask.id != notStillListening else { return false }
        return ask.isHearing(at: now()) && heyLife.holds(key: row.key, entry: row.entry, in: ask.id)
    }

    /// The pendant's level while a voice is heard in that window, before its words show; nil at rest.
    public var stillListeningLevel: Double? { heyLife.shown?.phase == .listening ? heyLife.shown?.level : nil }

    /// The ask that no longer says "Still listening", whatever its window says.

    public func stopSayingStillListening() { notStillListening = heyLife.shown?.id }

    /// The newest "Hey Life" ask while Life has no entry for it: what the thread's bubble and the listening toast
    /// stand in for. Once its entry lands, the entry's own row shows it.
    public var heyLifeBeforeEntry: SpokenAskState? { heyLife.shown.flatMap(Self.beforeEntry) }
    static func beforeEntry(_ ask: SpokenAskState) -> SpokenAskState? { ask.isBeforeEntry ? ask : nil }

    /// How often, in seconds, the open thread is read again for what Life says no other way; nil: no need. A wake the
    /// phone marked gets no push, so its entry is looked for until it lands, five minutes at most (a busy computer took
    /// two and a half); then an entry this phone doesn't stream is followed until ten minutes pass with no new step.
    public var rereadsEvery: TimeInterval? {
        if owedStops.values.contains(where: \.isConfirmed) { return 2 }
        if let wake = awaitedWake, now().timeIntervalSince(wake) < 300,
            !wire.contains(where: { $0.wakeStart.map { SpokenAsks.isSame($0, wake) } ?? false })
        {
            return 2
        }
        if let confirmed = confirmedWake, now().timeIntervalSince(confirmed.at) < 30,
            !wire.contains(where: { $0.id > confirmed.newest })
        {
            return 2
        }
        guard let id = activityID, live[id] == nil, let entry = entries.first(where: { $0.id == id }) else {
            return nil
        }
        return now().timeIntervalSince(entry.progress?.at ?? entry.at) < 600 ? 10 : nil
    }

    /// An on-device "Hey Life" wake this phone posted: listening at once, until Life's entry for it (by its `start`)
    /// or an end. `start` and `end` as posted. `screen`: what stood in front of him as he said it; none for a wake an
    /// earlier run of the app heard.
    public func noteSpokenWake(start: Date, end: Date, screen: MainSessionScreen = .init()) {
        awaitedWake = max(awaitedWake ?? start, start)
        heyLife.heard(.init(start: start, end: max(start, end)), joinGap: askJoinGap)
        if let id = heyLife.shown?.id, heyLifeScreen?.ask != id { heyLifeScreen = (id, screen) }
        // A restored wake whose entry is already cached settles at once.
        heyLife.received(wire)
        heyLife.advance(to: now())
    }

    /// Logs each newly landed top-level entry with no wake start, not one of this phone's own asks, from around the
    /// waiting ask's first wake on: a spoken ask Life heard without matching the phone's wake mark. Ids and seconds only.
    func traceUnmatchedSpokenEntries(new: [ThreadWireEntry], old: [ThreadWireEntry]) {
        guard let ask = heyLifeBeforeEntry, let firstWake = ask.wakes.first?.start else { return }
        let known = Set(old.map(\.id))
        let mine = Set(pending.map(\.key))
        for entry in new
        where !known.contains(entry.id) && entry.follows == nil && entry.wakeStart == nil
            && !(entry.askKey.map(mine.contains) ?? false) && entry.at >= firstWake.addingTimeInterval(-10)
        {
            traceHeyLife?([
                "entry": "\(entry.id)", "sinceWakeS": String(format: "%.1f", entry.at.timeIntervalSince(firstWake)),
            ])
        }
    }

    /// The phone knows no answer will come of this wake (`wakeStart`), or of the newest ask when it has none.
    public func endSpokenWake(_ end: HeyLifeEnd, wakeStart: Date? = nil) {
        heyLife.ended(end, wakeStart: wakeStart)
    }

    /// The phone's uploads failing since `since` (`SpokenAsks.uploadsFailing`).
    public func uploadsFailing(sentThrough: Date?, since: Date, now: Date = .now) {
        heyLife.uploadsFailing(sentThrough: sentThrough, since: since, now: now)
    }

    /// The away-from-thread toast said this ask's end: leaving the thread again never repeats it.
    public func heyLifeEndWasToasted(_ id: UUID) { heyLifeEndToasted = id }

    /// Life out of reach since `since`, last tried at `triedAt` (`SpokenAsks.outOfReach`).
    public func outOfReach(reach: AskedAsk.Reach, since: Date, triedAt: Date, now: Date = .now) {
        heyLife.outOfReach(reach: reach, since: since, triedAt: triedAt, now: now)
    }

    /// What carried his words stopped while the newest ask listened (`SpokenAsks.interrupted`).
    public func interruptSpokenWake(_ end: HeyLifeEnd) {
        stopSayingStillListening()
        heyLife.interrupted(end)
    }

    /// His words so far in the ask `ask`, with the exact captured audio range of the preview snapshot.
    public func heardWords(_ words: String, start: Date, end: Date, ask: UUID) {
        heyLife.heard(words: words, start: start, end: end, ask: ask)
    }

    /// A silent preview re-hear found no uncovered speech past `since` (`SpokenAsks.rehearFoundNoSpeech`).
    public func rehearFoundNoSpeech(ask: UUID, since: Date?) {
        heyLife.rehearFoundNoSpeech(ask: ask, since: since)
    }

    /// His speech after the wake at `wakeStart` ended (`SpokenAsks.speechEnded`).
    public func speechEnded(wakeStart: Date, at end: Date? = nil, request: String? = nil) {
        heyLife.speechEnded(wakeStart: wakeStart, at: end, request: request)
    }

    /// The voice check of the ask `ask` began or ended (`SpokenAsks.checking`).
    public func checkingHeyLife(ask: UUID, _ wait: HeyLifeWait?, _ speechEnd: Date, _ reason: String? = nil) {
        heyLife.checking(ask: ask, wait, speechEnd, reason)
    }

    /// His computer says it is writing the ask's recording down (`SpokenAsks.computerTranscribing`).
    public func computerTranscribingHeyLife(ask: UUID) { heyLife.computerTranscribing(ask: ask) }

    /// The phone's uploads reached the computer through `sentThrough` (`SpokenAsks.uploaded`).
    public func uploadsReached(through sentThrough: Date) { heyLife.uploaded(through: sentThrough) }

    /// The pendant's live level (0 to 1) now, while an ask listens (`SpokenAsks.heard(level:at:joinGap:)`).
    public func heardLevel(_ level: Double, at: Date) {
        guard heyLife.shown?.isHearing(at: at) == true else { return }
        heyLife.heard(level: level, at: at, joinGap: askJoinGap)
    }

    /// One wake-up at the next instant the asks change by time alone (a join gap closing, a wake with no news).
    func scheduleHeyLifeChange() {
        heyLifeChange?.cancel()
        guard let next = heyLife.nextChange else { return }
        let delay = max(0.05, next.timeIntervalSince(now()))
        heyLifeChange = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self else { return }
            self.heyLife.advance(to: self.now())
        }
    }

    /// Only the recording retries a non-paused button. Its pending display carries neither audio nor heard words.
    public func showPress(id: String, at: Date, isPaused: Bool = false) {
        guard let uuid = UUID(uuidString: id), !wire.contains(where: { $0.pressId == id }),
            !pending.contains(where: { $0.pressId == id })
        else { return }
        askedKey = id
        pending.append(
            ThreadEntry(
                id: uuid, at: at, words: "", pressId: id, isPendantPaused: isPaused ? true : nil,
                key: id, phase: .sending))
        scroll.go(.sent(uuid))
        guard !isPaused else { return }
        Task { [weak self] in
            do { try await Task.sleep(for: .seconds(SpokenAskState.noNewsAfter)) } catch { return }
            self?.expirePress(id)
        }
    }

    /// Updates a pending press row once fresh mode evidence proves the pendant was paused.
    public func markPressPaused(id: String) {
        guard let index = pending.firstIndex(where: { $0.pressId == id && $0.entry == nil }) else { return }
        pending[index].isPendantPaused = true
        if pending[index].answer == PressCopy.heardNothing {
            pending[index].answer = nil
            pending[index].phase = .sending
        }
    }

    func expirePress(_ id: String) {
        guard let row = pending.first(where: { $0.pressId == id && $0.phase == .sending }) else { return }
        if let record = wire.first(where: { $0.pressId == id }) {
            rowIDs[record.id] = row.id
            pending.removeAll { $0.id == row.id }
            return
        }
        if askedKey == id {
            (askedKey, toldAsked) = (nil, nil)
            onAskedChange?(nil)
        }
        guard row.isPendantPaused != true else { return }
        update(row.id) { item in
            item.phase = .answered
            item.answer = PressCopy.heardNothing
        }
        onPressUnanswered?(id)
    }

    @discardableResult
    public func sendPress(
        _ press: MainSessionRequest.Press, at: Date? = nil, screen: MainSessionScreen
    ) async -> Bool {
        if wire.contains(where: { $0.pressId == press.id }) { return true }
        if !pending.contains(where: { $0.pressId == press.id }) {
            guard press.isPaused == true else { return false }
            showPress(id: press.id, at: at ?? now(), isPaused: true)
        }
        guard let row = pending.first(where: { $0.pressId == press.id }) else { return false }
        await deliver(row.id, screen: screen, in: currentPairing, press: press)
        return wire.contains(where: { $0.pressId == press.id })
            || pending.contains(where: { $0.pressId == press.id && ($0.entry != nil || $0.phase == .answered) })
    }

    func screen(ofSpokenAsk id: UUID) -> MainSessionScreen {
        heyLifeScreen.flatMap { $0.ask == id ? $0.screen : nil } ?? .init()
    }

    /// His tap on Send in the "Hey Life" bubble: the live words he sees, verbatim, go to Life as his ask now, keyed by
    /// the active wake and stamped with the actual submitted preview audio bounds (`speechStart = audioStart`, the wake
    /// at the latest: only a follow-up starts after its wake; `wroteAt = audioEnd`), so any speech after that snapshot remains uncovered and continues seamlessly.
    @discardableResult public func sendHeyLifeWords() -> UUID? {
        guard let shown = heyLife.shown, shown.canSend,
            let preview = heyLife.sendablePreviewBounds(for: shown.id)
        else { return nil }
        let key = UUID().uuidString
        guard let bounds = heyLife.sent(ask: shown.id, words: preview.words, localKey: key) else { return nil }
        return ask(
            preview.words, screen: screen(ofSpokenAsk: shown.id), wakeStart: bounds.wakeStart,
            speechStart: min(bounds.start, bounds.wakeStart), byTap: true, closed: heyLife.isClosed(ask: shown.id),
            at: bounds.end,
            key: key)
    }

    /// His speech for the ask `ask` ended at `speechEnd` and the paired computer verified `words` as his
    /// (`HeyLifeLiveWords.verifiedWords`): those words, never the bubble's live ones, go as his ask even if live
    /// preview words never arrived, keyed by the active wake and carrying the actual submitted audio bounds
    /// (`speechStart = audioStart`, the wake at the latest; `wroteAt = audioEnd`, defaulting to wake/speechEnd). Hearing stays armed through
    /// `joinsUntil` so follow-up speech opens a continuation without resubmitting or double-acting on this ask.
    @discardableResult public func sendHeyLifeWords(
        _ words: String, ask id: UUID, speechEnd: Date, audioStart: Date? = nil, audioEnd: Date? = nil,
        isPartlyUnconfirmed: Bool = false
    ) -> UUID? {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let shown = heyLife.shown, shown.id == id, !words.isEmpty else {
            return nil
        }
        if shown.isContinuation == true {
            guard let wake = heyLife.followedWake(of: id) else { return nil }
            let start = audioStart ?? shown.activeStartedAt ?? speechEnd
            let end = max(start, audioEnd ?? speechEnd)
            let key = UUID().uuidString
            guard
                heyLife.sentVerifiedContinuation(
                    ask: id, words: words, speechEnd: speechEnd, audioStart: start, audioEnd: end, localKey: key)
            else { return nil }
            // A follow-up: the wake it follows and its own `[start, end]`, which Life matches it by, so it steers the
            // turn without passing for that wake's first send and the recording's later span of it opens nothing.
            return ask(
                words, screen: screen(ofSpokenAsk: id), wakeStart: wake, speechStart: start, at: end, key: key)
        }
        guard let wake = shown.activeWakeStart else { return nil }
        let start = audioStart ?? wake
        let end = max(start, audioEnd ?? speechEnd)
        let key = UUID().uuidString
        guard
            heyLife.sentVerified(
                ask: id, words: words, speechEnd: speechEnd, audioStart: start, audioEnd: end,
                localKey: key)
        else { return nil }
        return ask(
            words, screen: screen(ofSpokenAsk: id), wakeStart: wake, speechStart: min(start, wake),
            closed: heyLife.isClosed(ask: id), isPartlyUnconfirmed: isPartlyUnconfirmed, at: end, key: key)
    }

    /// Quietly clears a wake that starts nothing (`SpokenAsks.dismiss`).
    public func dismissHeyLife(ask id: UUID, why: String) {
        heyLife.dismiss(ask: id, why: why)
    }

    /// Stops listening and cancels a local "Hey Life" ask before Life has an entry for it, propagating cancellation to
    /// the host for every uncovered wake (persisted and retried on reconnect if currently offline). Once the request
    /// shows as sent, by him or from the recording, only what he said after it is cancelled.
    public func cancelHeyLife(ask id: UUID) {
        onCancelHeyLife?()
        let cancels = heyLife.cancel(ask: id)
        enqueueWakeCancels(cancels)
    }

    /// Two consecutive live readings confirmed the speaker cancelled `ask` in speech: ends the ask calmly as
    /// `.spokenCancelled` and persists/flushes the spoken-cancelled notice to the host so batch upload drops it.
    public func spokenCancelHeyLife(ask id: UUID) {
        onCancelHeyLife?()
        let cancels = heyLife.spokenCancelled(ask: id)
        enqueueWakeCancels(cancels)
    }

    func enqueueWakeCancels(_ cancels: [HeyLifeCancel], through end: Date? = nil) {
        guard !cancels.isEmpty else { return }
        let at = end ?? now()
        var added = false
        for cancel in cancels where pendingWakeCancels[cancel] == nil {
            pendingWakeCancels[cancel] = at
            added = true
        }
        if added { save() }
        Task { [weak self] in await self?.flushStops() }
    }

    func flushWakeCancels() async {
        let pairing = currentPairing
        var changed = false
        for (cancel, cancelledAt) in Array(pendingWakeCancels) {
            guard pairing == currentPairing else { return }
            let reply = await askStop(
                .cancelWake(cancel.wakeStart, at: cancelledAt, speechStart: cancel.rest, reason: cancel.reason),
                key: nil)
            guard reply?.done == true, pairing == currentPairing else { continue }
            pendingWakeCancels.removeValue(forKey: cancel)
            changed = true
        }
        if changed, pairing == currentPairing { save() }
    }

    /// own row (`answerBegan`, `adopt`).
    func hasNewSpokenAnswer(since old: SpokenAskState?) -> Bool {
        guard let ask = heyLife.shown, ask.id == old?.id, case .answered(let entry, _) = ask.phase else { return false }
        if case .answered(entry, _) = old?.phase { return false }
        // A noise can reopen listening and fall back to the same answer: once per entry.
        guard !countedSpokenAnswers.contains(entry) else { return false }
        countedSpokenAnswers.insert(entry)
        let key = wire.first { $0.id == entry }?.askKey
        return rowIDs[entry] == nil && !pending.contains { $0.entry == entry || $0.key == key }
    }
}
