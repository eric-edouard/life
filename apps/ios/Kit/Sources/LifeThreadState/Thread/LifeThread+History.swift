import Foundation
import Glance
import LifeCache
import LifeReadState
import LifeTransport
import LifeWire
import Observation
import Wire

extension LifeThread {

    /// Seeds the backward cursor from cached data on launch only when no cursor is held yet, without locking out the
    /// first live read (so returning after a multi-day gap never leaves intervening days unreachable).
    public func seedCachedHistoryCursor(from read: ThreadRead) {
        guard historyCursor == nil, !hasAdvancedHistoryCursor else { return }
        historyCursor = HistoryCursor.of(read)
    }

    /// Updates the backward cursor from a fresh live latest-page read: always seeds before any scroll-back, and
    /// preserves an already-advanced cursor only when the fresh read still overlaps previously loaded contiguous
    /// history (ignoring isolated notification exchanges) or matches the same empty head window.
    public func seedHistoryCursor(from read: ThreadRead) {
        let incoming = HistoryCursor.of(read)
        let incomingIDs = read.entries.map(\.id)
        let hasContinuity: Bool =
            if read.entries.isEmpty || contiguousHistoryIDs.isEmpty {
                seededHeadCursor == incoming
            } else {
                incomingIDs.contains { contiguousHistoryIDs.contains($0) }
            }
        if !hasAdvancedHistoryCursor || !hasContinuity {
            let cursorChanged = historyCursor != incoming
            historyCursor = incoming
            seededHeadCursor = incoming
            contiguousHistoryIDs = Set(incomingIDs)
            hasAdvancedHistoryCursor = false
            if cursorChanged { historyCursorGeneration &+= 1 }
        } else {
            contiguousHistoryIDs.formUnion(incomingIDs)
        }
    }

    /// Loads older conversation pages backward using the independent `historyCursor`, omitting `ifNot` and skipping
    /// empty 3-day windows (up to `maxEmptyPages` per pull so a multi-day quiet gap still delivers older turns, while
    /// preserving `historyCursor` if more history remains beyond that bound). Discards stale responses if the cursor
    /// was reseeded or reset while the request was in flight.
    public func loadEarlier(maxEmptyPages: Int = 10) async {
        guard !isLoadingEarlier, historyCursor != nil else { return }
        let pairing = currentPairing
        isLoadingEarlier = true
        defer { if currentPairing == pairing { isLoadingEarlier = false } }
        var emptyPages = 0
        while let cursor = historyCursor, emptyPages < maxEmptyPages {
            let generation = historyCursorGeneration
            let response: VersionedReadResponse<ThreadRead>
            do {
                response = try await api.readLifeConversation(
                    before: cursor.before, beforeId: cursor.beforeId, ifNot: nil)
            } catch {
                return
            }
            guard currentPairing == pairing, historyCursorGeneration == generation, historyCursor == cursor else {
                return
            }
            guard case .value(let page, _) = response else { return }
            let added = adoptEarlier(page.entries)
            historyCursor = HistoryCursor.of(page)
            hasAdvancedHistoryCursor = true
            if added > 0 { return }
            emptyPages += 1
        }
    }

    /// Adopts older paginated entries while keeping `.bottom` anchored on size changes so prepending above never moves
    /// the visible viewport. Returns the count of newly added entries.
    private func adoptEarlier(_ page: [ThreadWireEntry]) -> Int {
        restoreIfNeeded()
        let read = page.filter { !deletedIDs.contains($0.id) }
        contiguousHistoryIDs.formUnion(read.map(\.id))
        let existingIDs = Set(wire.map(\.id))
        let newCount = read.filter { !existingIDs.contains($0.id) }.count
        guard !read.isEmpty else { return 0 }
        let numbers = Set(read.map(\.id))
        var receipts: [String: MemoryReceipt] = [:]
        for item in wire { if let key = item.askKey, let receipt = item.memoryReceipt { receipts[key] = receipt } }
        let refreshed: [ThreadWireEntry] = read.map { record in
            var item = record
            item.memoryReceipt = record.memoryReceipt ?? item.askKey.flatMap { receipts[$0] }
            return item
        }
        wire = newestRings(wire.filter { !numbers.contains($0.id) } + refreshed).sorted { $0.at < $1.at }
        return newCount
    }

    /// Absence from a page never proves deletion. Keys also cover sends whose first response was lost.
    public func adopt(_ page: [ThreadWireEntry]) {
        restoreIfNeeded()
        let read = page.filter { !deletedIDs.contains($0.id) }
        // A read can tell first that Life has a tapped answer.
        for at in pending.indices where !flying.contains(pending[at].id) {
            guard let tap = pending[at].tapped,
                read.contains(where: { Self.isSameAsk(pending[at], $0) && $0.error == nil })
            else {
                continue
            }
            pending[at].tapped = nil
            Task { await sayOfTappedAnswer?(tap, .received) }
        }
        // A refresh replaces the answer. Life's stored receipt wins; else carry this phone's across the same ask.
        var receipts: [String: MemoryReceipt] = [:]
        for item in wire { if let key = item.askKey, let receipt = item.memoryReceipt { receipts[key] = receipt } }
        for item in pending where item.phase == .answered || item.phase == .failed || item.phase == .stopped {
            if let receipt = item.memoryReceipt { receipts[item.key] = receipt }
        }
        // A read asked before Life answered can land after the answer came another way (a notification's kept
        // exchange): an entry settled here stays settled until a read says so too.
        let current = Dictionary(uniqueKeysWithValues: wire.map { ($0.id, $0) })
        let refreshed: [ThreadWireEntry] = read.map { record in
            if let settled = current[record.id], Self.isSettled(settled), !Self.isSettled(record) { return settled }
            var item: ThreadWireEntry = record
            if let held = current[record.id] { Self.keepNewerReminders(of: held, in: &item) }
            item.memoryReceipt = record.memoryReceipt ?? item.askKey.flatMap { receipts[$0] }
            return item
        }
        let existingIDs = Set(wire.map(\.id))
        let pendingKeys = Set(pending.map(\.key))
        let numbers = Set(read.map(\.id))
        let previousNewest = wire.last?.at ?? .distantPast
        let newSpokenEntry: ThreadWireEntry? =
            existingIDs.isEmpty
            ? nil
            : refreshed.filter {
                !existingIDs.contains($0.id)
                    && $0.at >= previousNewest
                    && $0.follows == nil
                    && ($0.spoken != nil || $0.wakeStart != nil)
                    && !($0.words ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    && $0.askKey.map { !pendingKeys.contains($0) } ?? true
            }.max { $0.at < $1.at }
        wire = newestRings(wire.filter { !numbers.contains($0.id) } + refreshed)
            .sorted { $0.at < $1.at }
        if let spoken = newSpokenEntry {
            scroll.go(.sent(stableRowID(for: spoken.id)))
        } else if let last = wire.last, !existingIDs.contains(last.id), (last.words ?? "").isEmpty,
            last.follows == nil, movesAtFirstMessage == scroll.moves, isAtBottom, !isWorking, !hasPendingExchangeReveal
        {
            // With the entry itself, so the thread moves once.
            scroll.go(.firstMessage)
        }
        // A completed record can win the race with a disconnected stream. Never settle by words or time.
        for ask in pending where !flying.contains(ask.id) && (ask.phase == .sending || ask.phase == .waiting) {
            guard let record = read.first(where: { Self.isSameAsk(ask, $0) && ($0.answer != nil || $0.error != nil) })
            else { continue }
            rowIDs[record.id] = ask.id
            if let input = ask.input { rowInputs[record.id] = input }
            let hadBegun = live[ask.id]?.hasBegun == true
            live[ask.id] = nil
            // Tried by this launch: what ends it here is news to him, not history.
            if traces[ask.key] != nil {
                if record.error != nil && record.error != Self.serverStoppedMessage {
                    asksFailed += 1
                } else if !hadBegun, record.replyEntry == nil, record.answer?.isEmpty == false {
                    answersBegun += 1
                }
            }
            // Life answered an ask of an earlier launch before this one tried it.
            if traces[ask.key] == nil { traces[ask.key] = AskTrace(began: now(), isRestored: true) }
            if record.error == Self.serverStoppedMessage {
                endTrace(ask.key, .stopped)
            } else if record.error != nil {
                endTrace(ask.key, .failed, reason: .adopted)
            } else {
                endTrace(ask.key, record.replyEntry == nil ? .replied : .steered)
            }
            // A tapped answer that failed stops saying it is on its way, or that Life has it.
            if record.error != nil, let tap = tapsAsked.removeValue(forKey: ask.id) ?? ask.tapped {
                Task { await sayOfTappedAnswer?(tap, .failed) }
            }
            pending.removeAll { $0.id == ask.id }
            if record.answer != nil, record.replyEntry == nil {
                latestLandedAnswer = ask.id
                completedReply()
            }
        }
        // Failed or stopped turns stay local, unless Life actually has a settled record for a lost Stop or cut ask.
        var adoptedIDs: [UUID] = []
        for index in pending.indices where pending[index].phase == .failed || pending[index].phase == .stopped {
            let entryNumber = pending[index].entry
            let (askKey, ask) = (pending[index].key, pending[index])
            guard
                let record = refreshed.first(where: { record in
                    record.follows == nil
                        && ((entryNumber != nil && record.id == entryNumber
                            && (record.askKey == nil || record.askKey == askKey))
                            || (!askKey.isEmpty && Self.isSameAsk(ask, record)))
                })
            else { continue }
            if Self.isSettled(record),
                (ask.phase == .failed && ask.mayHaveGone == true)
                    || (ask.phase == .stopped && record.error == nil)
            {
                rowIDs[record.id] = ask.id
                if let input = ask.input { rowInputs[record.id] = input }
                adoptedIDs.append(ask.id)
                continue
            }
            // The same failed ask can become resumable after a reset, or blocked again.
            // Keep its local identity and never turn it into a fresh send.
            if pending[index].phase == .failed, let error = record.error,
                record.isBlocked == true || record.canContinue == true || record.failureAction != nil
                    || record.isVoiceUnverified == true
            {
                pending[index].entry = record.id
                pending[index].why = error
                pending[index].code =
                    record.isBlocked == true ? .blocked : record.canContinue == true ? .interrupted : nil
                pending[index].failureAction = record.failureAction
                pending[index].isVoiceUnverified = record.isVoiceUnverified
            }
            pending[index].handed = record.handed
            if let receipt = record.memoryReceipt { pending[index].memoryReceipt = receipt }
        }
        if !adoptedIDs.isEmpty {
            let adoptedSet = Set(adoptedIDs)
            pending.removeAll { adoptedSet.contains($0.id) }
        }
        for e in pending where e.phase == .answered {
            if let number = e.entry, numbers.contains(number) {
                rowIDs[number] = e.id
                if let input = e.input { rowInputs[number] = input }
            }
        }
        // A read asked before Life answered can land after its answer: this phone's copy goes only once a read has it too.
        let settled = Set(refreshed.filter(Self.isSettled).map(\.id))
        pending.removeAll { $0.phase == .answered && $0.entry.map(settled.contains) == true }
        for (number, emoji) in reacted
        where read.first(where: { $0.id == number }).flatMap(Self.ownerReaction) == emoji { reacted[number] = nil }
        clearEndedStops()
        save()
        drainNextQueuedAskIfIdle()
    }

    /// Updates the ephemeral prompt suggestion from a first-page `read_life_conversation` read.
    public func setPromptSuggestion(_ suggestion: ThreadRead.PromptSuggestion?) {
        promptSuggestion = suggestion
    }

    /// Updates the main-session status from a first-page `read_life_conversation` read.
    public func setMainSession(_ status: MainSessionStatus?) {
        mainSession = status
        if status?.compacting == false && !isWorking { isLiveCompacting = false }
    }

    /// Keeps `read_life_conversation`'s text as Life sent it, asked at `at`.
    public func keep(read text: String, at: Date, deleted: [ThreadRead.Deleted] = []) {
        deletedIDs.formUnion(deleted.map(\.id))
        deletedKeys.formUnion(deleted.compactMap(\.askKey))
        forgetDeleted()
        keptRead = (text, at)
        save()
    }

    func stableRowID(for number: Int) -> UUID {
        let tail = String(format: "%012d", number)
        return rowIDs[number] ?? UUID(uuidString: "00000000-0000-0000-0000-\(tail)") ?? UUID()
    }

    func entry(of w: ThreadWireEntry) -> ThreadEntry {
        let phase: ThreadEntry.Phase =
            if w.error == Self.serverStoppedMessage {
                .stopped
            } else if w.error != nil {
                .failed
            } else if w.answer == nil {
                .sending
            } else {
                .answered
            }
        return ThreadEntry(
            id: stableRowID(for: w.id), at: w.at,
            timeZone: w.timeZone, words: w.words ?? "", spoken: w.spoken, pressId: w.pressId,
            isPendantPaused: w.isPendantPaused, files: w.files, key: "",
            phase: phase,
            entry: w.id, replyEntry: w.replyEntry, answer: w.answer, answeredAt: w.answeredAt,
            memoryReceipt: w.memoryReceipt, refs: w.refs,
            lifeReaction: w.reactions.last { $0.by == "life" }?.with,
            ownerReaction: reacted[w.id] ?? Self.ownerReaction(w), input: rowInputs[w.id], why: w.error,
            code: w.canContinue == true ? .interrupted : w.isBlocked == true ? .blocked : nil,
            failureAction: w.failureAction, isVoiceUnverified: w.isVoiceUnverified,
            wakeStart: w.wakeStart, follows: w.follows, handed: w.handed,
            reactions: w.reactions, progress: w.progress, reminder: w.reminder,
            reminders: w.reminders?.compactMap { $0.row(at: now()) },
            about: w.about, peerDirect: w.peerDirect,
            voiceExchange: w.voiceExchange,
            hostUpdate: w.hostUpdate,
            answersQuestionsOf: QuestionReply.parse(w.askKey)?.entry)
    }

    /// A reminder is drawn once, on the newest entry that names it: a ring's whole entry goes when a newer one does, and an
    /// answer only its row. Life deletes the ring a new one replaces, and a page never says so.
    private func newestRings(_ entries: [ThreadWireEntry]) -> [ThreadWireEntry] {
        let newest = entries.reduce(into: [String: Int]()) { newest, entry in
            for id in [entry.reminder?.id].compactMap(\.self) + (entry.reminders ?? []).map(\.id) {
                newest[id] = max(newest[id] ?? 0, entry.id)
            }
        }
        return entries.compactMap { entry in
            if let id = entry.reminder?.id, newest[id] != entry.id {
                movedRings[entry.id] = id
                return nil
            }
            guard let reminders = entry.reminders else { return entry }
            var entry = entry
            entry.reminders = reminders.filter { newest[$0.id] == entry.id }
            return entry
        }
    }

    /// A reminder read again: his tap stands until Life's own record has moved past it, since a read begun before it can
    /// land after.
    private static func newer(
        _ read: ThreadWireEntry.Reminder, than held: ThreadWireEntry.Reminder?
    ) -> ThreadWireEntry.Reminder {
        guard let held else { return read }
        let isStale =
            read.revision < held.revision
            || (read.revision == held.revision
                && (read.ring, read.answeredAt ?? .distantPast) < (held.ring, held.answeredAt ?? .distantPast))
        return isStale ? held : read
    }
    private static func keepNewerReminders(of held: ThreadWireEntry, in entry: inout ThreadWireEntry) {
        entry.reminder = entry.reminder.map { newer($0, than: held.reminder) }
        entry.reminders = entry.reminders?.map { read in newer(read, than: held.reminders?.first { $0.id == read.id }) }
    }

    static func isSettled(_ w: ThreadWireEntry) -> Bool {
        w.answeredAt != nil || w.answer != nil || w.error != nil
    }

    static func ownerReaction(_ w: ThreadWireEntry) -> String? { w.reactions.last { $0.by == "owner" }?.with }

    func isTheAsk(_ e: ThreadEntry, _ w: ThreadWireEntry) -> Bool {
        if w.askKey != nil || w.pressId != nil || e.pressId != nil {
            return e.entry == nil && Self.isSameAsk(e, w)
        }
        if e.wakeStart != nil { return false }
        return e.entry == nil && (w.words ?? "") == e.words && (w.files ?? []).map(\.id) == (e.files ?? []).map(\.id)
            && abs(w.at.timeIntervalSince(e.at)) < 60
    }

    /// Targets an exact thread exchange from a tapped notification, revealing it at once if cached.
    public func focusExchange(entryId: Int?, calendar: Calendar = .current) {
        (exchangeReveal, pinnedEntryID) = (entryId.map(ExchangeReveal.entry) ?? .latest, entryId)
        _ = revealEntry(entryId, calendar: calendar)
    }

    /// Merges a cached notification snapshot onto an existing entry without ever losing a more-settled
    /// answer/error, a local `memoryReceipt`, or a newer grounded `progress` step.
    private static func mergeCachedEntry(_ incoming: ThreadWireEntry, over current: ThreadWireEntry) -> ThreadWireEntry
    {
        let currentSettled = current.answeredAt != nil || current.answer != nil || current.error != nil
        let incomingSettled = incoming.answeredAt != nil || incoming.answer != nil || incoming.error != nil
        if currentSettled && !incomingSettled {
            return current
        }
        var merged = incoming
        merged.memoryReceipt = incoming.memoryReceipt ?? current.memoryReceipt
        merged.peerDirect = incoming.peerDirect ?? current.peerDirect
        merged.voiceExchange = incoming.voiceExchange ?? current.voiceExchange
        merged.hostUpdate = incoming.hostUpdate ?? current.hostUpdate
        keepNewerReminders(of: current, in: &merged)
        if !currentSettled && !incomingSettled, let currentProgress = current.progress {
            let incomingAt = incoming.progress?.at ?? .distantPast
            let currentAt = currentProgress.at ?? .distantPast
            if incoming.progress == nil || currentAt > incomingAt {
                merged.progress = currentProgress
            }
        }
        return merged
    }

    /// Synchronously adopts a cached notification snapshot before the network refresh lands,
    /// without regressing richer existing state or dropping `exchangeReveal` before scene activation.
    public func adoptCachedExchange(
        entries incomingEntries: [ThreadWireEntry], matchedEntryId: Int?, calendar: Calendar = .current
    ) {
        restoreIfNeeded()
        let existingByID = Dictionary(uniqueKeysWithValues: wire.map { ($0.id, $0) })
        let merged = incomingEntries.compactMap { entry -> ThreadWireEntry? in
            guard !deletedIDs.contains(entry.id) else { return nil }
            if let current = existingByID[entry.id] {
                return Self.mergeCachedEntry(entry, over: current)
            }
            return entry
        }
        let pendingID: Int? = if case .entry(let id) = exchangeReveal { id } else { nil }
        let targetID: Int? = matchedEntryId ?? pendingID ?? merged.first { $0.follows == nil }?.id
        if let targetID {
            pinnedEntryID = targetID
            exchangeReveal = .entry(targetID)
        }
        if !merged.isEmpty {
            let incomingIDs = Set(merged.map(\.id))
            wire = newestRings(wire.filter { !incomingIDs.contains($0.id) } + merged).sorted { $0.at < $1.at }
            clearEndedStops()
            save()
        }
        _ = revealEntry(targetID, calendar: calendar)
    }

    /// Brings in what a thread notification read (`NotificationService`'s kept exchange) and the thread lacks, without
    /// revealing or scrolling: a push landing while the thread is open, or the app coming forward after one, shows Life's
    /// answer no later than its notification, before the app's own read. An entry already settled here stays as it is
    /// (only a read updates it); one missing or still working takes the kept one.
    public func mergeNotifiedEntries(_ incoming: [ThreadWireEntry]) {
        restoreIfNeeded()
        let existing = Dictionary(uniqueKeysWithValues: wire.map { ($0.id, $0) })
        let taken = incoming.compactMap { entry -> ThreadWireEntry? in
            guard !deletedIDs.contains(entry.id) else { return nil }
            guard let current = existing[entry.id] else { return entry }
            guard !Self.isSettled(current) else { return nil }
            let merged = Self.mergeCachedEntry(entry, over: current)
            return merged == current ? nil : merged
        }
        guard !taken.isEmpty else { return }
        let previousNewest = wire.last?.at ?? .distantPast
        if !isAtBottom, taken.contains(where: { existing[$0.id] == nil && $0.at >= previousNewest }) {
            keepsBottomOnGrowth = false
        }
        let ids = Set(taken.map(\.id))
        wire = newestRings(wire.filter { !ids.contains($0.id) } + taken).sorted { $0.at < $1.at }
        clearEndedStops()
        save()
    }

    /// Merges a targeted single-exchange read without discarding the cache, then reveals and scrolls to it.
    public func adoptFocusedExchange(_ read: ThreadRead, calendar: Calendar = .current) {
        let incoming = read.entries.filter { !deletedIDs.contains($0.id) }
        let pendingID: Int? = if case .entry(let id) = exchangeReveal { id } else { nil }
        let targetID: Int? = read.matchedEntryId ?? pendingID ?? incoming.first { $0.follows == nil }?.id
        if let targetID { pinnedEntryID = targetID }
        if !incoming.isEmpty {
            let incomingIDs: Set<Int> = Set(incoming.map(\.id))
            wire = newestRings(wire.filter { !incomingIDs.contains($0.id) } + incoming).sorted { $0.at < $1.at }
            clearEndedStops()
            save()
        }
        if revealEntry(targetID, calendar: calendar) || pendingID == nil { exchangeReveal = nil }
    }

    /// Resolves any pending exchange reveal after a full conversation read lands.
    public func resolvePendingExchangeReveal(calendar: Calendar = .current) {
        guard let target: ExchangeReveal = exchangeReveal else { return }
        let targetID: Int? = if case .entry(let id) = target { id } else { nil }
        exchangeReveal = nil
        _ = revealEntry(targetID, calendar: calendar, fallbackLatest: true)
    }

    private func revealEntry(_ id: Int?, calendar _: Calendar, fallbackLatest: Bool = false) -> Bool {
        let found: ThreadEntry? =
            id.flatMap { entry(number: $0) ?? movedRow(of: $0) }
            ?? (fallbackLatest ? entries.last : nil)
        guard let found else { return false }
        scroll.go(.entry(found.id))
        return true
    }

    /// The entry whose row now draws the reminder that `ring`, no longer on the thread, was a ring of.
    private func movedRow(of ring: Int) -> ThreadEntry? {
        guard let id = movedRings[ring] else { return nil }
        return entries.last { $0.reminder?.id == id || $0.reminders?.contains { $0.id == id } == true }
    }

}
