import Foundation
import Glance
import LifeWire

extension SpokenAsks {
    /// Life's entries as read: matched by entry ID for updates, local key, or root wake start; reconciled strictly by
    /// explicit `[speechStart, speechEnd]` coverage. Missing coverage never clears newer speech; an older result never
    /// settles a newer wake or active continuation.
    public mutating func received(_ entries: [ThreadWireEntry]) {
        for entry in entries {
            guard let index = matchAskIndex(for: entry) else { continue }
            reconcile(entry, into: &tracked[index])
        }
        rebuildProjected()
    }

    /// Life refused his tap on `wakeStart` because entry `entry` already holds it: binds that tap's tracked entry to
    /// `entry` without clearing newer uncovered speech.
    public mutating func answering(entry: Int, wakeStart: Date, localKey: String? = nil) {
        guard let index = tracked.lastIndex(where: { $0.wakes.contains { Self.isSame($0.start, wakeStart) } }) else {
            return
        }
        let targetPhase = SpokenAskState.Phase.answering(entry: entry, step: nil)
        // The entry is here already (the pendant's ask): the send Life refused gets no id of its own, so it goes.
        if let localKey, tracked[index].entries.contains(where: { $0.entryId == entry }) {
            tracked[index].entries.removeAll { $0.entryId == nil && $0.localKey == localKey }
        }
        if let eIdx = tracked[index].entries.firstIndex(where: {
            $0.entryId == entry || (localKey != nil && $0.localKey == localKey)
                || (localKey == nil && $0.isTapOrVerified && $0.entryId == nil)
        }) {
            tracked[index].entries[eIdx].entryId = entry
            tracked[index].entries[eIdx].sendHeld = nil
            if Self.rank(targetPhase) > Self.rank(tracked[index].entries[eIdx].phase) {
                tracked[index].entries[eIdx].phase = targetPhase
            }
        } else {
            tracked[index].entries.append(
                TrackedEntry(
                    entryId: entry, localKey: localKey, wakeStart: wakeStart, phase: targetPhase, words: nil,
                    coverage: nil, isTapOrVerified: false, sendHeld: nil))
            if let active = tracked[index].active,
                !active.isContinuation && active.preview == nil && tracked[index].wakes.count == 1
                    && active.lastSpeechAt == nil && tracked[index].entries.count == 1
            {
                tracked[index].active = nil
            }
        }
        rebuildProjected()
    }

    /// Direct completion of a local tap or verified ask stream for `localKey` under `wakeStart`: updates only that
    /// exact tracked entry without clearing newer active speech.
    public mutating func delivered(
        entry: Int, localKey: String, wakeStart: Date, answer: String?, error: String?, canContinue: Bool
    ) {
        guard
            let index = tracked.lastIndex(where: {
                $0.entries.contains { $0.localKey == localKey }
                    || $0.wakes.contains { Self.isSame($0.start, wakeStart) }
            }),
            let eIdx = tracked[index].entries.firstIndex(where: { $0.localKey == localKey })
        else { return }
        let next: SpokenAskState.Phase
        if let text = Self.words(answer) {
            next = .answered(entry: entry, firstLine: Self.firstLine(text))
        } else if let err = Self.words(error) {
            next = .entryEnded(entry: entry, line: err, canContinue: canContinue)
        } else {
            next = .answering(entry: entry, step: nil)
        }
        tracked[index].entries[eIdx].entryId = entry
        tracked[index].entries[eIdx].sendHeld = nil
        if Self.rank(next) >= Self.rank(tracked[index].entries[eIdx].phase) {
            tracked[index].entries[eIdx].phase = next
        }
        rebuildProjected()
    }

    /// The phone knows this wake's ask will get no answer now (`wakeStart`), or, without one, the newest ask's active
    /// speech interval. Never overrides an already-entered host entry.
    public mutating func ended(_ end: HeyLifeEnd, wakeStart: Date? = nil) {
        let index =
            wakeStart.map { start in tracked.lastIndex { $0.wakes.contains { Self.isSame($0.start, start) } } }
            ?? tracked.indices.last
        guard let index, var active = tracked[index].active,
            active.kind == .listening || active.kind == .transcribing,
            // A delay never takes back words that wait for his tap.
            active.checkWait != .needsSend || end.isFinal
        else { return }
        active.kind = .ended(end)
        active.level = nil
        active.activeSpeechEnd = nil
        tracked[index].active = active
        if end.isFinal { tracked[index].windowClosed = true }
        rebuildProjected()
    }

    /// His tap sent the active woken utterance of `ask` as `words`: records its owning wake key and exact preview audio
    /// bounds `[start, end]` as submitted without stopping follow-up hearing within `joinsUntil`. Retains any speech
    /// already heard after `end` (or a later joined wake) as the next active interval. Returns the submitted wake key
    /// and bounds, or nil when not sendable.
    @discardableResult
    public mutating func sent(
        ask: UUID, words: String, localKey: String? = nil
    ) -> (wakeStart: Date, start: Date, end: Date)? {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty,
            let index = tracked.firstIndex(where: { $0.id == ask }),
            let active = tracked[index].active, !active.isContinuation,
            let activeWake = active.wakeStart,
            active.kind == .listening || active.kind == .transcribing,
            !tracked[index].entries.contains(where: {
                $0.isTapOrVerified && $0.wakeStart.map { Self.isSame($0, activeWake) } == true
            }),
            let preview = active.preview
        else { return nil }
        let coverage = SpeechInterval(start: preview.audioStart, end: preview.audioEnd)
        tracked[index].entries.append(
            TrackedEntry(
                entryId: nil, localKey: localKey, wakeStart: activeWake, phase: .transcribing, words: words,
                coverage: coverage, isTapOrVerified: true, sendHeld: nil))
        tracked[index].lastWords = words
        tracked[index].noteSent(through: coverage.end)
        let uncoveredWake = tracked[index].wakes.first {
            $0.start > coverage.end.addingTimeInterval(Self.matchTolerance)
        }
        // Words that waited for his tap are all he sends: nothing else of that speech is still on its way.
        let hasLaterSpeech =
            (active.checkWait != .needsSend
                && (active.lastSpeechAt ?? .distantPast) > coverage.end.addingTimeInterval(Self.matchTolerance))
            || uncoveredWake != nil
        if hasLaterSpeech {
            var next = active
            next.preview = nil
            next.activeSpeechEnd = nil
            next.checkWait = nil
            next.wakeStart = uncoveredWake?.start
            next.startedAt = max(active.startedAt, uncoveredWake?.start ?? coverage.end)
            next.uncoveredAfter = coverage.end
            next.isContinuation = uncoveredWake == nil
            next.needsPreviewRehear = true
            tracked[index].active = next
        } else {
            tracked[index].active = nil
        }
        rebuildProjected()
        return (activeWake, coverage.start, coverage.end)
    }

    /// The paired computer verified `words` as his at `speechEnd` with exact submitted audio bounds `[audioStart, audioEnd]`:
    /// allowed even before live preview words arrive, only once per active wake on the matching active speech end. Keeps
    /// hearing armed through `joinsUntil` for any follow-up speech or later joined wake.
    @discardableResult
    public mutating func sentVerified(
        ask: UUID, words: String, speechEnd: Date, audioStart: Date? = nil, audioEnd: Date? = nil,
        localKey: String? = nil
    ) -> Bool {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty,
            let index = tracked.firstIndex(where: { $0.id == ask }),
            let active = tracked[index].active, !active.isContinuation,
            let activeWake = active.wakeStart,
            active.kind == .transcribing,
            active.activeSpeechEnd == speechEnd,
            !tracked[index].entries.contains(where: {
                $0.isTapOrVerified && $0.wakeStart.map { Self.isSame($0, activeWake) } == true
            })
        else { return false }
        let start = audioStart ?? activeWake
        let end = max(start, audioEnd ?? speechEnd)
        tracked[index].entries.append(
            TrackedEntry(
                entryId: nil, localKey: localKey, wakeStart: activeWake, phase: .transcribing, words: words,
                coverage: SpeechInterval(start: start, end: end), isTapOrVerified: true, sendHeld: nil))
        tracked[index].lastWords = words
        tracked[index].noteSent(through: end)
        let uncoveredWake = tracked[index].wakes.first {
            $0.start > end.addingTimeInterval(Self.matchTolerance)
        }
        let hasLaterSpeech =
            (active.lastSpeechAt ?? .distantPast) > end.addingTimeInterval(Self.matchTolerance)
            || uncoveredWake != nil
        if hasLaterSpeech {
            var next = active
            next.preview = nil
            next.activeSpeechEnd = nil
            next.checkWait = nil
            next.wakeStart = uncoveredWake?.start
            next.startedAt = max(active.startedAt, uncoveredWake?.start ?? end)
            next.uncoveredAfter = end
            next.isContinuation = uncoveredWake == nil
            next.needsPreviewRehear = true
            tracked[index].active = next
        } else {
            tracked[index].active = nil
        }
        rebuildProjected()
        return true
    }

    /// Owner-verified follow-up speech for an active continuation interval (`isContinuation == true`, no second wake
    /// phrase): clears `.transcribing` and records speech coverage so the batch path doesn't double-send it.
    public mutating func sentVerifiedContinuation(
        ask: UUID, words: String, speechEnd: Date, audioStart: Date, audioEnd: Date, localKey: String? = nil
    ) -> Bool {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty,
            let index = tracked.firstIndex(where: { $0.id == ask }),
            let active = tracked[index].active, active.isContinuation,
            active.kind == .transcribing,
            active.activeSpeechEnd == speechEnd
        else { return false }
        let end = max(audioStart, audioEnd)
        tracked[index].entries.append(
            TrackedEntry(
                entryId: nil, localKey: localKey, wakeStart: nil, phase: .transcribing, words: words,
                coverage: SpeechInterval(start: audioStart, end: end), isTapOrVerified: true, sendHeld: nil))
        tracked[index].lastWords = words
        tracked[index].noteSent(through: end)
        tracked[index].active = nil
        rebuildProjected()
        return true
    }

    /// What his question row says while the words his tap/verified send submitted for `wakeStart` are not on their way
    /// (`held`; nil while sending). Updates only that exact local submission, never clearing newer active speech.
    public mutating func sendHeld(_ held: String?, wakeStart: Date, localKey: String? = nil) {
        guard
            let index = tracked.firstIndex(where: { ask in
                ask.wakes.contains { Self.isSame($0.start, wakeStart) }
            }),
            let eIdx = tracked[index].entries.firstIndex(where: { entry in
                entry.isTapOrVerified && entry.entryId == nil
                    && (localKey == nil || entry.localKey == localKey)
            })
        else { return }
        tracked[index].entries[eIdx].sendHeld = held
        rebuildProjected()
    }

    private func matchAskIndex(for entry: ThreadWireEntry) -> Int? {
        if let idx = tracked.firstIndex(where: { $0.entries.contains { $0.entryId == entry.id } }) {
            return idx
        }
        if let key = entry.askKey,
            let idx = tracked.firstIndex(where: { $0.entries.contains { $0.localKey == key } })
        {
            return idx
        }
        if let start = entry.wakeStart,
            let idx = tracked.firstIndex(where: { $0.wakes.contains { Self.isSame($0.start, start) } })
        {
            return idx
        }
        return nil
    }

    private func reconcile(_ entry: ThreadWireEntry, into ask: inout TrackedAsk) {
        let nextPhase = Self.phase(of: entry)
        let incomingCoverage: SpeechInterval? =
            if let start = entry.speechStart, let end = entry.speechEnd, end >= start {
                SpeechInterval(start: start, end: end)
            } else {
                nil
            }
        let entryWords = Self.words(entry.words)

        let matchedIndex: Int? =
            ask.entries.firstIndex(where: { $0.entryId == entry.id })
            ?? (entry.askKey.flatMap { key in ask.entries.firstIndex(where: { $0.localKey == key }) })
            ?? (incomingCoverage.flatMap { coverage in
                ask.entries.firstIndex { existing in
                    existing.entryId == nil && existing.isTapOrVerified
                        && (entry.askKey == nil || existing.localKey == nil || existing.localKey == entry.askKey)
                        && existing.coverage.map { local in
                            coverage.start <= local.end.addingTimeInterval(Self.matchTolerance)
                                && coverage.end >= local.start.addingTimeInterval(-Self.matchTolerance)
                        } == true
                }
            })

        if let eIdx = matchedIndex {
            ask.entries[eIdx].entryId = entry.id
            ask.entries[eIdx].sendHeld = nil
            if let entryWords { ask.entries[eIdx].words = entryWords }
            if let incomingCoverage { ask.entries[eIdx].coverage = incomingCoverage }
            if Self.rank(nextPhase) >= Self.rank(ask.entries[eIdx].phase) {
                ask.entries[eIdx].phase = nextPhase
            }
        } else {
            ask.entries.append(
                TrackedEntry(
                    entryId: entry.id, localKey: entry.askKey, wakeStart: entry.wakeStart, phase: nextPhase,
                    words: entryWords, coverage: incomingCoverage, isTapOrVerified: false, sendHeld: nil))
        }

        guard var active = ask.active else { return }

        // A server-recorded quiet entry for a wake already ended locally as `.spokenCancelled` replaces the local notice
        // cleanly without double-surfacing (even when the server entry carries no audio coverage).
        if case .ended(.spokenCancelled) = active.kind, case .entryEnded = nextPhase {
            ask.active = nil
            return
        }

        if case .entryEnded = nextPhase, ask.settleOnEndedEntry() { return }

        // Life started the request these words wait to be sent for: they go with it, whatever it says it covers.
        if active.checkWait == .needsSend, !active.isContinuation, Self.rank(nextPhase) > 0,
            let activeWake = active.wakeStart, entry.wakeStart.map({ Self.isSame($0, activeWake) }) == true,
            !ask.entries.contains(where: { $0.entryId == entry.id && $0.isRefusal }),
            !ask.wakes.contains(where: {
                $0.start > max(activeWake, ask.maxCoveredEnd ?? activeWake).addingTimeInterval(Self.matchTolerance)
            })
        {
            ask.active = nil
            return
        }

        guard let coverage = incomingCoverage else {
            // Missing coverage cannot clear newer speech, ranged preview snapshots, continuations, or extra wakes.
            let isBareInitialWake =
                !active.isContinuation && active.preview == nil && ask.wakes.count == 1
                && active.lastSpeechAt == nil && ask.entries.count == 1
            if isBareInitialWake {
                ask.active = nil
            }
            return
        }

        let tolerance = Self.matchTolerance
        let coveredEnd = ask.maxCoveredEnd ?? coverage.end
        let uncoveredWake = ask.wakes.first { $0.start > coveredEnd.addingTimeInterval(tolerance) }
        // If active speech started strictly after the covered end, retain it untouched.
        if active.startedAt > coveredEnd.addingTimeInterval(tolerance) {
            return
        }

        // Use actual speech evidence (loudness, speech end, uncovered wake, or words transcribed strictly after
        // `coveredEnd`), never trailing silence folded into a straddling preview snapshot's `audioEnd`.
        let speechEvidenceEnd = max(
            active.lastSpeechAt ?? .distantPast,
            active.activeSpeechEnd ?? .distantPast)
        let hasPostCoveragePreview =
            active.preview.map {
                $0.audioStart >= coveredEnd.addingTimeInterval(-tolerance)
                    && $0.audioEnd > coveredEnd.addingTimeInterval(tolerance)
            } ?? false
        let hasUncoveredTail =
            speechEvidenceEnd > coveredEnd.addingTimeInterval(tolerance)
            || hasPostCoveragePreview
            || uncoveredWake != nil

        if !hasUncoveredTail {
            ask.active = nil
            return
        }

        // Partial coverage: retain strictly newer preview words, or clear straddling preview and request re-hear.
        if let preview = active.preview {
            if preview.audioStart >= coveredEnd.addingTimeInterval(-tolerance) {
                // Strictly after covered interval: retain tentative words in place.
            } else if preview.audioEnd > coveredEnd.addingTimeInterval(tolerance) {
                // Straddling snapshot: drop duplicated prefix and re-hear only uncovered audio.
                active.preview = nil
                active.needsPreviewRehear = true
            } else {
                active.preview = nil
            }
        }
        active.wakeStart = uncoveredWake?.start
        active.startedAt = max(active.startedAt, uncoveredWake?.start ?? coveredEnd)
        active.uncoveredAfter = max(active.uncoveredAfter ?? .distantPast, coveredEnd)
        active.isContinuation = uncoveredWake == nil
        if let speechEnd = active.activeSpeechEnd, speechEnd <= coveredEnd.addingTimeInterval(tolerance) {
            active.activeSpeechEnd = nil
            active.checkWait = nil
        }
        // What is left has no words his tap can send: its recording is waited for again.
        if active.checkWait == .needsSend, active.preview == nil || active.isContinuation {
            active.checkWait = .recording
        }
        ask.active = active
    }

    /// How far along a phase is: before any entry, under way, then the entry's outcome.
    static func rank(_ phase: SpokenAskState.Phase) -> Int {
        switch phase {
        case .listening, .transcribing, .ended: 0
        case .answering: 1
        case .answered, .entryEnded: 2
        }
    }

    static func entryID(of phase: SpokenAskState.Phase) -> Int? {
        switch phase {
        case .answering(let id, _), .answered(let id, _), .entryEnded(let id, _, _): id
        case .listening, .transcribing, .ended: nil
        }
    }

    static func isSame(_ a: Date, _ b: Date) -> Bool { SpokenAskState.Wake.isSame(a, b) }

    /// What an entry says of its ask: answered, ended with its own line, or still under way with its latest step.
    static func phase(of entry: ThreadWireEntry) -> SpokenAskState.Phase {
        if let answer = words(entry.answer) {
            return .answered(entry: entry.id, firstLine: firstLine(answer))
        }
        if let error = words(entry.error) {
            return .entryEnded(entry: entry.id, line: error, canContinue: entry.canContinue == true)
        }
        let step = [entry.progress?.verb, entry.progress?.what].compactMap(words).joined(separator: " ")
        return .answering(entry: entry.id, step: words(step))
    }

    /// An answer's first line as he reads it, without Markdown's marks or a link's address, never code or a table: his
    /// computer sends the same (`firstLineOf`, `live-activities.ts`).
    static func firstLine(_ answer: String) -> String? {
        let parsed: AttributedString
        do { parsed = try AttributedString(markdown: answer) } catch {
            return words(answer.split(whereSeparator: \.isNewline).first.map(String.init))
        }
        for (block, range) in parsed.runs[\.presentationIntent] where block.map(isProse) ?? true {
            var line = ""
            for run in parsed[range].runs {
                if let mark = run.inlinePresentationIntent, !mark.isDisjoint(with: [.softBreak, .lineBreak]) { break }
                line += String(parsed[run.range].characters)
            }
            // A picture without a description is only this mark.
            if let said = words(line.replacing("\u{FFFC}", with: "")) { return said }
        }
        return nil
    }

    private static func isProse(_ block: PresentationIntent) -> Bool {
        block.components.allSatisfy { component in
            switch component.kind {
            case .codeBlock, .table, .tableHeaderRow, .tableRow, .tableCell, .thematicBreak: false
            default: true
            }
        }
    }

    /// The words, trimmed; nil when there are none.
    static func words(_ text: String?) -> String? {
        let words = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return words.isEmpty ? nil : words
    }
}
