import Foundation
import Glance
import LifeCache
import LifeReadState
import LifeTransport
import LifeWire
import Observation
import Wire

extension LifeThread {

    /// Submit words or files and preserve the screen for retries.
    @discardableResult public func ask(
        _ text: String, files: [ThreadFile] = [], screen: MainSessionScreen, tap: Bool = false,
        input: MainSessionRequest.Input? = nil, matter: String? = nil, about: ThreadWireEntry.About? = nil,
        continues: Int? = nil, wakeStart: Date? = nil, speechStart: Date? = nil, byTap: Bool = false,
        closed: Bool = false,
        isPartlyUnconfirmed: Bool = false,
        at: Date? = nil, key: String? = nil, tapped: ThreadNotification.TappedAnswer? = nil
    ) -> UUID? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !files.isEmpty else { return nil }
        let answered = QuestionReply.parse(key)?.entry
        let entry = ThreadEntry(
            id: UUID(), at: at ?? now(), timeZone: TimeZone.current.identifier, words: text,
            files: files.isEmpty ? nil : files,
            key: key ?? UUID().uuidString, phase: .sending, tap: tap ? true : nil,
            input: wakeStart == nil && !tap ? input : nil, matter: matter, continues: continues,
            wakeStart: wakeStart, speechStart: speechStart, byTap: byTap ? true : nil, closed: closed ? true : nil,
            isPartlyUnconfirmed: isPartlyUnconfirmed ? true : nil, screen: screen, about: about,
            answersQuestionsOf: answered, tapped: tapped)
        promptSuggestion = nil
        if wakeStart == nil { askedKey = entry.key }
        pending.append(entry)
        // A follow-up sent late took no longer to answer.
        traces[entry.key] = AskTrace(began: wakeStart == nil ? now() : entry.at)
        if wakeStart == nil { asksSent += 1 }
        // An answer to a question stays where he reads it: hold position without scrolling.
        if answered == nil { scroll.go(.sent(entry.id)) } else { scroll.go(.hold) }
        save()
        // Speech past the sent words keeps the ask listening, so its state alone can't say he sent it.
        if wakeStart != nil { onSpokenWakeSettled?() }
        let pairing = currentPairing
        delivery = Task { await deliver(entry.id, screen: screen, in: pairing) }
        return entry.id
    }

    private func isCurrentAttempt(_ id: UUID, marker: LiveAnswer, attempt: Int, in pairing: (Int, Int)) -> Bool {
        canReconnect && pairing == currentPairing && live[id] === marker && marker.attempt == attempt
    }

    // Rejoin the same ask. A newer attempt or a settled row invalidates this backoff.
    private func reconnect(_ id: UUID, screen: MainSessionScreen, in pairing: (Int, Int), delay: Int) {
        guard let marker = live[id] else { return }
        marker.connection = .reconnecting
        if let key = pending.first(where: { $0.id == id })?.key { traces[key]?.reconnected() }
        Task { [weak self, attempt = marker.attempt] in
            try? await Task.sleep(for: .seconds(delay))
            guard let self, isCurrentAttempt(id, marker: marker, attempt: attempt, in: pairing) else { return }
            await refreshConversation?()
            guard isCurrentAttempt(id, marker: marker, attempt: attempt, in: pairing) else { return }
            await deliver(id, screen: screen, in: pairing, delay: min(delay + delay, Self.retryLimitSeconds))
        }
    }

    func deliver(
        _ id: UUID, screen: MainSessionScreen, in pairing: (Int, Int), delay: Int = 1,
        press: MainSessionRequest.Press? = nil
    ) async {
        if pairing == currentPairing, let ask = pending.first(where: { $0.id == id }), ask.phase == .sending,
            !flying.contains(id), isHeldByStop(ask)
        {
            update(id) { $0.phase = .waiting }
            save()
        }
        guard pairing == currentPairing, !isStopping(id), let e = pending.first(where: { $0.id == id }),
            e.pressId == press?.id, e.phase == .sending || e.phase == .waiting, !isHeldByStop(e),
            flying.insert(id).inserted
        else {
            // An attempt already on its way ends the wait itself.
            if !flying.contains(id) { endTappedWaits(id) }
            return
        }
        var holdsFlight = true
        defer {
            if holdsFlight { flying.remove(id) }
            // Asked again meanwhile, that attempt ends the wait.
            if !flying.contains(id) { endTappedWaits(id) }
        }
        update(id) { $0.phase = .sending }
        if traces[e.key] == nil { traces[e.key] = AskTrace(began: now(), isRestored: true) }
        traces[e.key]?.tried()
        let answer: LiveAnswer = live[id] ?? LiveAnswer()
        if live[id] == nil { live[id] = answer }
        answer.attempt += 1
        if answer.connection != nil { answer.connection = .reconnecting }
        let (lines, feed) = AsyncStream.makeStream(of: Data.self)
        // Each attempt replays this key's ordered lines from zero. Rejoin at the last drawn line.
        let drawing = Task {
            var position: Int = 0
            for await data in lines {
                guard pairing == currentPairing, live[id] === answer else { break }
                guard let line = MainSessionLine(data) else { continue }
                if case .status(.received) = line { await confirmTapped(id) }
                // Cold replay can send just the identity and the saved answer, without the original prefix.
                if case .thinking(let entry?) = line { update(id) { $0.entry = entry } }
                position += 1
                if answer.connection != nil, position >= answer.lineCount { answer.connection = nil }
                guard position > answer.lineCount else { continue }
                answer.lineCount = position
                traces[e.key]?.saw(line, at: now())
                apply(line, to: answer, id: id)
                if answer.hasStreamedContent { answerBegan(answer, id: id) }
            }
        }
        // His screen when he wrote them: the setup interview's words stay the interview's, whatever screen sends them.
        let sent = press == nil ? changes : []
        let hadMaybeLeft = e.mayHaveGone == true
        update(id) { $0.mayHaveGone = true }
        save()
        let outcome: Result<MainSessionResult, MCPError>
        do {
            let text = try await api.askLife(
                press.map { MainSessionRequest.press($0, screen: screen) }
                    ?? .ask(
                        e.words, files: e.files ?? [], screen: e.screen ?? screen, tap: e.tap == true,
                        input: e.input, wroteAt: e.at,
                        phoneChanges: sent, matter: e.matter, continues: e.continues, wakeStart: e.wakeStart,
                        speechStart: e.speechStart, byTap: e.byTap == true, closed: e.closed == true,
                        isPartlyUnconfirmed: e.isPartlyUnconfirmed == true,
                        fromNotification: e.isFromNotification),
                answerKey: e.key
            ) { feed.yield($0) }
            outcome = .success(MainSessionResult(text))
        } catch {
            outcome = .failure(.of(error))
        }
        feed.finish()
        await drawing.value
        // Another Life paired while this ask ran: apply zero acts, mutate nothing, and never overwrite the new cache.
        guard pairing == currentPairing, live[id] === answer else { return }
        if press != nil {
            guard case .success(.reply) = outcome else {
                live[id] = nil
                endTrace(e.key, .failed)
                flying.remove(id)
                holdsFlight = false
                await refreshConversation?()
                return
            }
        }
        let isStopped = owedStops[id]?.isConfirmed == true
        let mayHaveLeft = hadMaybeLeft || answer.lineCount > 0
        var closedTap: ThreadNotification.TappedAnswer?
        switch outcome {
        case let .success(.reply(number, replyEntry, text, refs, reaction, acts)):
            // One with no words of its own was answered on another message of his.
            if !text.isEmpty || replyEntry != nil { update(id) { $0.replyEntry = text.isEmpty ? replyEntry : nil } }
            if !text.isEmpty { answerBegan(answer, id: id) }
            if pending.first(where: { $0.id == id })?.replyEntry == nil {
                latestLandedAnswer = id
                completedReply()
            }
            // Life has the changes this ask carried; one noted while it ran goes with the next.
            changes.removeAll(where: sent.contains)
            update(id) { item in
                (item.phase, item.entry, item.answer, item.refs, item.memoryReceipt) = (
                    .answered, number, text, refs, MemoryReceipt(acts: acts)
                )
                item.answeredAt = now()
                item.lifeReaction = reaction ?? item.lifeReaction
                item.mayHaveGone = nil
            }
            if acts.contains(.liveVoice) {
                onLiveVoiceAct?(number)
            }
            if press != nil || refs.contains(where: { $0.hasPrefix("dec_") }) || text.contains("life:dec_") {
                Task { [weak self] in await self?.refreshConversation?() }
            }
            if let wake = e.wakeStart {
                heyLife.delivered(
                    entry: number, localKey: e.key, wakeStart: wake, answer: text, error: nil, canContinue: false)
            }
        case .success(.working), .failure(.cancelled), .failure(.unreachable), .failure(.timedOut),
            .failure(.streamDropped), .success(.error(_, _, .agentServiceUnreachable, _)):
            if isStopped {
                update(id) { $0.phase = .stopped }
            } else if !isStopping(id) {
                reconnect(id, screen: screen, in: pairing, delay: delay)
            }
        case .failure(.offline) where !isStopped && mayHaveLeft:
            // Already received or cut on an earlier try. The network observer resumes this row with its original key.
            answer.connection = .offline
        case .failure(.offline):
            update(id) {
                $0.phase = isStopping(id) ? .stopped : .waiting
                $0.mayHaveGone = mayHaveLeft ? true : nil
            }
        case .success(.error(_, let number?, .wakeAlreadyAsked, _)) where e.wakeStart != nil && isStopping(id):
            // His Stop has that wake too: his words stay here, stopped, in place of its entry's own row.
            update(id) { ($0.phase, $0.entry, $0.mayHaveGone) = (.stopped, number, nil) }
        case .success(.error(_, let number?, .wakeAlreadyAsked, _)) where e.wakeStart != nil:
            // Life already has this wake (its spoken ask, or an earlier tap): that entry's own row shows it, and his
            // ask follows that entry on every surface.
            pending.removeAll { $0.id == id }
            if let wake = e.wakeStart { heyLife.answering(entry: number, wakeStart: wake, localKey: e.key) }
        case .success(.error(let what, let number?, .wakeDismissed, _)) where e.wakeStart != nil:
            // Fast wake intent screening dismissed this ask quietly (spoken cancel or no request): drop the local
            // pending bubble (avoiding flashing his words or an error haptic) and surface the calm outcome on the ask.
            pending.removeAll { $0.id == id }
            if let wake = e.wakeStart {
                heyLife.delivered(
                    entry: number, localKey: e.key, wakeStart: wake, answer: nil, error: what, canContinue: false)
            }
            Task { [weak self] in await self?.refreshConversation?() }
        case .success(.error(_, _, .questionClosed, _)) where e.isFromNotification:
            // The one refusal that drops the ask: kept, the chat would show the question answered by words Life never
            // took.
            closedTap = e.tapped
            endTrace(e.key, .failed, reason: .code(.questionClosed))
            pending.removeAll { $0.id == id }
        case .success(.error(let what, let number, let code, let action)):
            update(id) {
                ($0.phase, $0.why, $0.code, $0.entry, $0.failureAction) = (
                    isStopped || what == Self.serverStoppedMessage ? .stopped : .failed, what, code, number, action
                )
                $0.isRefused = number == nil ? true : nil
                $0.mayHaveGone = nil
            }
        case .failure where isStopping(id) && mayHaveLeft && !isStopped:
            // An earlier try may be with Life: only its answer to the Stop ends this.
            break
        case .failure(let failure):
            // Refused arguments: the phone's own words, never Life's technical why.
            let why =
                if case .invalidArguments = failure {
                    "Life couldn’t accept this message. Check the text and attachments, then try again."
                } else { failure.reason }
            update(id) {
                ($0.phase, $0.why, $0.code, $0.failureAction) = (.failed, why, nil, nil)
                $0.mayHaveGone = mayHaveLeft ? true : nil
            }
        }
        if pending.first(where: { $0.id == id })?.phase == .failed { asksFailed += 1 }
        if !pending.contains(where: { $0.id == id && $0.phase == .sending }) {
            live[id] = nil
            owedStops[id] = nil
        }
        endTrace(ofDelivered: id, outcome)
        save()
        if let closedTap {
            await sayOfTappedAnswer?(closedTap, .closed)
        } else if !isStopped, let tap = tapsAsked[id] ?? e.tapped,
            case .success(.error(_, _, let code, _)) = outcome, code != .agentServiceUnreachable
        {
            tapsAsked[id] = nil
            update(id) { $0.tapped = nil }
            save()
            // He can ask again while the notification is replaced.
            flying.remove(id)
            holdsFlight = false
            await sayOfTappedAnswer?(tap, .failed)
        } else if Self.isHeld(outcome) {
            await confirmTapped(id)
        }
    }

    /// Ends the trace of an ask its call settled; one still sending or waiting goes on.
    func endTrace(ofDelivered id: UUID, _ result: Result<MainSessionResult, MCPError>) {
        guard let ask = pending.first(where: { $0.id == id }) else { return }
        switch ask.phase {
        case .answered:
            isLiveCompacting = false
            endTrace(ask.key, ask.replyEntry == nil ? .replied : .steered)
        case .stopped:
            isLiveCompacting = false
            endTrace(ask.key, .stopped)
        case .failed:
            isLiveCompacting = false
            switch result {
            case .failure(let error): endTrace(ask.key, .failed, reason: .call(error))
            case .success(.error(_, _, let code, _)): endTrace(ask.key, .failed, reason: .code(code))
            case .success: endTrace(ask.key, .failed)
            }
        case .sending, .waiting: break
        }
    }

    /// The one place an ask's trace ends: it leaves the book first, so a key is told once.
    func endTrace(_ key: String, _ outcome: AskTrace.Outcome, reason: AskTrace.Reason? = nil) {
        guard let trace = traces.removeValue(forKey: key) else { return }
        traceAsk(trace.fields(key: key, outcome, reason: reason, at: now()))
    }

    /// Whether the "Hey Life" ask he was following just got its answer. One he sent from this phone is counted by its

    func answerBegan(_ answer: LiveAnswer, id: UUID) {
        guard !answer.hasBegun else { return }
        answer.hasBegun = true
        answersBegun += 1
    }

    private func apply(_ line: MainSessionLine, to answer: LiveAnswer, id: UUID) {
        if !isAtBottom { keepsBottomOnGrowth = false }
        switch line {
        case .status(let stage):
            if answer.progress == .sending || answer.progress == .received { answer.progress = stage }
        case .thinking: (answer.progress, answer.step) = (.thinking, nil)
        case .compacting(let active):
            isLiveCompacting = active
        case .step(let verb, let what):
            // A new tool step clears any unfinished visual-loading slot and starts a fresh answer generation
            // (matching the server's reset of final answer parts when a new tool runs).
            if answer.parts.last?.isVisualLoading == true { answer.parts.removeLast() }
            answer.currentGenerationStart = answer.parts.count
            (answer.progress, answer.step, answer.isPastStep) = (
                .thinking, .init(verb: verb, what: what), true
            )
        case .words(let text):
            guard !text.isEmpty else { return }
            let isWhitespaceOnly = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            // Preserve a pending visual-loading slot across whitespace-only chunks (e.g., blank line between
            // `life:visual:loading` and the opening fence); non-whitespace words mean server validation emitted
            // plain fallback instead of a block, so remove the pending slot and start a fresh `.words` part
            // rather than splicing into the prior `.words` part (which would re-fade settled intro words).
            var droppedVisualLoading = false
            if answer.parts.last?.isVisualLoading == true {
                if isWhitespaceOnly { return }
                answer.parts.removeLast()
                droppedVisualLoading = true
            }
            let startsRun: Bool = (answer.isPastStep && answer.words.last?.isEmpty == false) || droppedVisualLoading
            if answer.words.isEmpty || startsRun { answer.words.append("") }
            (answer.isPastStep, answer.step) = (false, nil)
            answer.words[answer.words.count - 1] += text
            if !startsRun, case .words(let existing) = answer.parts.last {
                answer.parts[answer.parts.count - 1] = .words(existing + text)
            } else if !isWhitespaceOnly {
                answer.parts.append(.words(text))
            }
        case .blockLoading(let type):
            if type == "visual", answer.parts.last?.isVisualLoading != true {
                answer.step = nil
                answer.parts.append(.visualLoading(""))
            }
        case .blockDelta(let type, let html):
            guard type == "visual", !html.isEmpty else { return }
            answer.step = nil
            if case .visualLoading(let existing) = answer.parts.last {
                if existing.utf8.count + html.utf8.count <= 64_000 {
                    answer.parts[answer.parts.count - 1] = .visualLoading(existing + html)
                }
            } else if html.utf8.count <= 64_000 {
                answer.parts.append(.visualLoading(html))
            }
        case .block(let block):
            answer.words.append("")
            if let block {
                if case .visual = block, let idx = answer.parts.lastIndex(where: \.isVisualLoading) {
                    answer.parts[idx] = .block(block)
                } else {
                    if answer.parts.last?.isVisualLoading == true { answer.parts.removeLast() }
                    answer.parts.append(.block(block))
                }
            } else if answer.parts.last?.isVisualLoading == true {
                answer.parts.removeLast()
            }
        case .reaction(let emoji): update(id) { $0.lifeReaction = emoji }
        // One check per card: a replayed line keeps the row where it is.
        case .faceID(let ref, let cardVersion) where answer.faceID?.ref != ref:
            answer.faceID = InlineFaceID(ref: ref, cardVersion: cardVersion)
        case .faceID: break
        }
    }

}
