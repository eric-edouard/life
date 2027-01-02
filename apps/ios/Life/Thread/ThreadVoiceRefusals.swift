import CaptureTypes
import Glance
import Incidents
import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import ServerAPI
import SwiftUI

extension ThreadView {
    var actions: BlockActions {
        BlockActions(say: { words in
            let screen = cards.threadScreen()
            return thread.ask(words, screen: screen, key: LifeThread.tapKey()) != nil
        })
    }

    /// What the turns' stack is called, to place a question in it.
    static let stack = "threadStack"

    /// What `turn`'s answer takes: its questions, whatever was said since; anything else on the latest turn alone.
    func blockActions(
        of turn: ThreadTimeline.Turn, at index: Int, in timeline: ThreadTimeline, isLatest: Bool,
        keepAboveField: @escaping (CGRect) -> Void
    ) -> BlockActions {
        var actions = isLatest ? self.actions : BlockActions()
        let questions = thread.questions(in: turn.entry)
        if !questions.isEmpty {
            actions.questions = QuestionTurn(
                asked: questions,
                thread: thread,
                hasReplyDirectlyBelow: hasReplyDirectlyBelow(questions: questions, turnAt: index, in: timeline),
                answer: { question, words in
                    thread.answerOpenQuestion(question, in: turn.entry, with: words, screen: cards.threadScreen())
                },
                reopen: { thread.reopenQuestion($0, in: turn.entry) },
                writeOwn: { fillAsk?.answer(turn.entry, $0) },
                keepInView: keepAboveField)
        }
        return actions
    }

    private func hasReplyDirectlyBelow(
        questions: [AskedQuestion], turnAt index: Int, in timeline: ThreadTimeline
    ) -> Bool {
        let workingID: UUID? = questions.last { asked in
            if case .answered = asked.state, case .working = asked.delivery { return true }
            return false
        }.flatMap { asked in
            if case .working(let id) = asked.delivery { return id }
            return nil
        }
        return workingID.map { timeline.hasReplyDirectlyBelow(turnAt: index, workingID: $0) } ?? false
    }

    /// True while the question block directly above this reply turn still has an open question and draws this reply's
    /// working line inline (so `StepsLine` never appears twice on the same screen).
    func suppressesWorkingLine(
        for turn: ThreadTimeline.Turn, at index: Int, in timeline: ThreadTimeline
    ) -> Bool {
        guard turn.entry.phase == .sending,
            let above = timeline.questionTurnAbove(replyAt: index)
        else { return false }
        let questions = thread.questions(in: above.entry)
        guard questions.contains(where: { $0.state == .open }) else { return false }
        return questions.contains { asked in
            if case .answered = asked.state, case .working(let id) = asked.delivery {
                return id == turn.entry.id
            }
            return false
        }
    }

    /// Under the last row, room for "2 new messages" while it stands there. It goes once he has gone up to those words, or
    /// sends: the end is then out of sight or moves anyway, so nothing he reads does.
    var footRoom: CGFloat {
        let gutter = catalog.number("thread.gutter")
        return thread.unreadAbove == nil ? gutter : max(gutter, Metrics.disc + Metrics.Spacing.xs + Metrics.Spacing.s)
    }

    /// Scrolls up only as far as a question's end needs to clear the field, and never past its start.
    func keepAboveField(_ question: CGRect, place: ThreadPlace, position: Binding<ScrollPosition>) {
        place.question = question
        let inset = catalog.number("thread.gutter")
        let (top, bottom) = (question.minY + inset, question.maxY + inset + Metrics.Spacing.s)
        let by = min(bottom - place.top - place.viewportHeight, top - place.top)
        guard place.viewportHeight > 0, by > 0 else { return }
        let target = place.top + by
        place.isPlacedByHim = false
        Motion.animate { position.wrappedValue.scrollTo(y: target) }
    }

    /// A quiet line naming a day.
    private func mark(_ mark: ThreadTimeline.Mark) -> some View {
        let words =
            switch mark {
            case .day(let at, let zone): dayName(at, zone: zone)
            }
        return Text(words).font(.threadCaption).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity).accessibilityAddTraits(.isHeader)
    }

    /// Today and yesterday by name, else the weekday and date.
    private func dayName(_ date: Date, zone: String?) -> String {
        let day = calendar.dayOf(date, zone: zone)
        let now = life.now()
        if day == calendar.dayOf(now) { return String(localized: "Today") }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), day == calendar.dayOf(yesterday) {
            return String(localized: "Yesterday")
        }
        return date.formatted(
            Date.FormatStyle(calendar: calendar, timeZone: calendar.atZone(zone).timeZone).weekday(.wide).day().month())
    }

    @ViewBuilder func line(
        _ line: ThreadTimeline.Line, at index: Int, of timeline: ThreadTimeline, latestVisibleEntryID: UUID?,
        isLastOwnerBubble: Bool = false,
        onUnreadAnswerStart: ((CGFloat) -> Void)? = nil,
        previousHadResponse: Bool = true,
        standaloneVolume: [String: ThreadRequestVolume.Entry] = [:],
        confirmedVoiceTurns: Set<OwnerVoiceTurnKey>
    ) -> some View {
        switch line {
        case .turn(let turn, let day, let isDayApart, _):
            let topGap: CGFloat =
                if day == nil && !previousHadResponse && turn.hasQuestion {
                    // Consecutive owner bubbles (sent while interrupting the AI) sit snugly together.
                    Metrics.Spacing.s
                } else {
                    catalog.number("thread.turnGap")
                }
            VStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {
                if let day { mark(day).padding(.top, isDayApart ? Metrics.Spacing.s : Metrics.Spacing.zero) }
                let isLatest = turn.id == timeline.latest
                let isNew = turn.id == sentBubbleID
                let isLatestAsk = turn.entry.id == latestVisibleEntryID
                let isAcceptedVoice = turn.entry.spoken != nil || turn.entry.wakeStart != nil
                let questions = thread.questions(in: turn.entry)
                let replyDirectlyBelow = hasReplyDirectlyBelow(questions: questions, turnAt: index, in: timeline)
                let suppressesWorking = suppressesWorkingLine(for: turn, at: index, in: timeline)
                let hasResponse = hasVisibleResponse(turn.entry, suppressesWorkingLine: suppressesWorking)
                UnchangedTurn(
                    turn: turn, isLatest: isLatest, isLatestAsk: isLatestAsk, isNew: isNew,
                    isLastOwnerBubble: isLastOwnerBubble,
                    tracksUnreadAnswerStart: onUnreadAnswerStart != nil,
                    hasResponse: hasResponse,
                    isVoiceConfirmed: isVoiceConfirmed(for: turn.entry, confirmedVoiceTurns: confirmedVoiceTurns),
                    canStop: isAcceptedVoice && thread.canStop(entryID: turn.entry.id),
                    isStopping: thread.isStopping(turn.entry.id),
                    questions: questions, hasReplyDirectlyBelow: replyDirectlyBelow,
                    suppressesWorkingLine: suppressesWorking,
                    gap: catalog.number("thread.speakerGap"), today: calendar.startOfDay(for: life.now())
                ) {
                    turnView(
                        turn, at: index, in: timeline, isLatest: isLatest, isLatestAsk: isLatestAsk,
                        isNew: isNew, isLastOwnerBubble: isLastOwnerBubble,
                        onUnreadAnswerStart: onUnreadAnswerStart,
                        suppressesWorkingLine: suppressesWorking, hasResponse: hasResponse)
                }
                .equatable()
                .environment(\.draftDestinations, turn.draftDestinations)
            }
            .padding(.top, max(0, topGap - catalog.number("thread.itemGap")))
        case .request(let ask, let day, let isDayApart, let isIndependent):
            let volume = standaloneVolume[ask.ref] ?? standaloneVolume[cards.latestRef(from: ask.ref)]
            let isCompactSibling = day == nil && volume?.header == .omitted
            let topPad =
                isCompactSibling
                ? Metrics.Spacing.zero
                : max(0, catalog.number("thread.turnGap") - catalog.number("thread.itemGap"))
            VStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {
                if let day { mark(day).padding(.top, isDayApart ? Metrics.Spacing.s : Metrics.Spacing.zero) }
                ThreadRequestView(ask: ask, isIndependent: isIndependent, volume: volume)
            }
            .padding(.top, topPad)
        case .spokenWake:
            // All live pendant listening and ended/error notices live inside the composer, never as fake chat bubbles.
            EmptyView()
        }
    }

    var holdsPendantHere: Bool {
        PhoneServices.permissions.contains(.bluetooth)
            && capture.hasKnownPendant
            && !onboarding.pendantPlace.isElsewhere
    }

    struct VisualMeasure: Equatable {
        let answers: Int
        let width: CGFloat
        let textSize: DynamicTypeSize
        let isActive: Bool
    }

    func visualMeasure(columnWidth: CGFloat) -> VisualMeasure {
        // The task only needs a count. Materialize the answers and their rich blocks after
        // the column settles, not for each layout of the composer.
        let count = (thread.entries + thread.lateReplies).count { $0.answer != nil }
        return VisualMeasure(
            answers: count, width: columnWidth, textSize: dynamicTypeSize, isActive: scenePhase == .active)
    }

    private var answeredEntries: [ThreadEntry] {
        (thread.entries + thread.lateReplies).filter { $0.answer != nil }.sorted { $0.at < $1.at }
    }

    /// Every loaded answer's visuals, newest first: the ones he scrolls to next.
    private var answeredVisuals: [LifeBlock.Visual] {
        answeredEntries.reversed().flatMap { entry in
            thread.parts(of: entry).compactMap { part in
                if case .block(.visual(let visual)) = part { return visual }
                return nil
            }
        }
    }

    func lineHasVisibleResponse(_ line: ThreadTimeline.Line, at index: Int, in timeline: ThreadTimeline) -> Bool {
        guard case .turn(let turn, _, _, _) = line else { return true }
        if turn.isLateReply { return true }
        return hasVisibleResponse(
            turn.entry, suppressesWorkingLine: suppressesWorkingLine(for: turn, at: index, in: timeline))
    }

    /// Avoids inserting an empty `EntryView` inside `VStack(spacing: speakerGap)` when consecutive owner bubbles
    /// arrive before Life answers (which stacked a phantom `speakerGap` on top of `turnGap`).
    /// Never reads `live.words`/`.parts`/`.stage` here so streaming tokens redraw only the active `EntryView`,
    /// never `ThreadView.body`.
    private func hasVisibleResponse(_ entry: ThreadEntry, suppressesWorkingLine: Bool = false) -> Bool {
        if let live = thread.live[entry.id], live.isShown || thread.activityID == entry.id { return true }
        if entry.answer != nil, !thread.parts(of: entry).isEmpty { return true }
        if entry.phase == .failed || entry.phase == .stopped { return true }
        if thread.activityID == entry.id { return !suppressesWorkingLine }
        if saysStopping(entry) { return true }
        if let receipt = entry.memoryReceipt, !receipt.isEmpty { return true }
        if (entry.handed ?? []).contains(where: { $0.presentation != nil }) { return true }
        return false
    }

    /// A typed ask he stopped says so in Life's line; a spoken one beside its Stop.
    func saysStopping(_ entry: ThreadEntry) -> Bool {
        thread.isStopping(entry.id) && entry.spoken == nil && entry.wakeStart == nil
    }

    private func refusedVoiceTurns(confirmedVoiceTurns: Set<OwnerVoiceTurnKey>) -> [OwnerVoiceTurnInput] {
        let pairing = sync.pairedServerID
        return thread.entries.compactMap { entry in
            guard let turn = entry.spoken?.turn,
                OwnerVoiceRecovery.canConfirmSpokenRefusal(
                    isFailed: entry.phase == .failed,
                    hasAnswer: entry.answer != nil,
                    jobId: turn.jobId,
                    turnIndex: turn.turnIndex,
                    isHostSupported: sync.client != nil,
                    failure: entry.failure
                )
            else { return nil }
            if let pairing,
                confirmedVoiceTurns.contains(
                    OwnerVoiceTurnKey(pairing: pairing, jobId: turn.jobId, turnIndex: turn.turnIndex))
            {
                return nil
            }
            return OwnerVoiceTurnInput(jobId: turn.jobId, turnIndex: turn.turnIndex)
        }
    }

    func voiceCandidateBatchID(confirmedVoiceTurns: Set<OwnerVoiceTurnKey>) -> String {
        let turns = refusedVoiceTurns(confirmedVoiceTurns: confirmedVoiceTurns)
            .map { "\($0.jobId)#\($0.turnIndex)" }.joined(separator: ",")
        let isOnline = sync.path.network != .none && !life.isOutOfReach
        let isVoiceHealthy = !sync.pull.hasFailed
        return "\(sync.pairedServerID ?? ""):\(isOnline):\(isVoiceHealthy):\(scenePhase == .active):\(turns)"
    }

    func resolveRefusedVoiceCandidates(
        voiceCandidates: OwnerVoiceCandidateBatcher, confirmedVoiceTurns: Set<OwnerVoiceTurnKey>
    ) {
        let turns = refusedVoiceTurns(confirmedVoiceTurns: confirmedVoiceTurns)
        guard sync.path.network != .none,
            !life.isOutOfReach,
            let pairing = sync.pairedServerID,
            let client = sync.client,
            !turns.isEmpty
        else { return }
        voiceCandidates.resolve(pairing: pairing, turns: turns) { turns in
            guard OwnerVoiceRecovery.canLookForClips(try await client.readOwnerVoice()) else { return .init() }
            return try await client.ownerVoiceExactCandidates(turns: turns)
        }
    }

    func candidate(for entry: ThreadEntry, voiceCandidates: OwnerVoiceCandidateBatcher) -> OwnerVoiceCandidate? {
        guard let pairing = sync.pairedServerID, let turn = entry.spoken?.turn else { return nil }
        return voiceCandidates.candidate(pairing: pairing, jobId: turn.jobId, turnIndex: turn.turnIndex)
    }

    func isVoiceConfirmed(for entry: ThreadEntry, confirmedVoiceTurns: Set<OwnerVoiceTurnKey>) -> Bool {
        guard let pairing = sync.pairedServerID, let turn = entry.spoken?.turn else { return false }
        return confirmedVoiceTurns.contains(
            OwnerVoiceTurnKey(pairing: pairing, jobId: turn.jobId, turnIndex: turn.turnIndex))
    }

    func finishVoiceConfirm(
        for entry: ThreadEntry, outcome: OwnerVoiceRecovery.ConfirmState,
        voiceCandidates: OwnerVoiceCandidateBatcher,
        confirmedVoiceTurns: Binding<Set<OwnerVoiceTurnKey>>
    ) {
        guard let pairing = sync.pairedServerID, let turn = entry.spoken?.turn else { return }
        if outcome == .added {
            confirmedVoiceTurns.wrappedValue.insert(
                OwnerVoiceTurnKey(pairing: pairing, jobId: turn.jobId, turnIndex: turn.turnIndex))
        }
        voiceCandidates.invalidate(pairing: pairing, jobId: turn.jobId, turnIndex: turn.turnIndex)
    }

    /// Nothing said yet: the setup interview's question on a first run, else a calm mark.

    func waitForRingEnd() async {
        guard let next = thread.nextRedraw(calendar: calendar) else { return }
        // Just past it, so the ring reads as over.
        do { try await Task.sleep(for: .seconds(next.timeIntervalSince(life.now()) + 0.5)) } catch { return }
        thread.drawAgain()
    }

    func measureVisuals(columnWidth: CGFloat) async {
        guard columnWidth > 0, scenePhase == .active else { return }
        // A fold passes through many widths; only the one it settles on is measured.
        let settles: Duration = .milliseconds(250)
        do { try await Task.sleep(for: settles) } catch { return }
        await RichVisualHeights.measure(
            answeredVisuals, width: columnWidth, dynamicTypeSize: dynamicTypeSize)
    }

    struct UnreadChange: Equatable {
        let unread: ThreadTimeline.Unread?
        let lifeLastSpokeAt: Date?
        let isWhole: Bool
    }

    struct UnreadGap: Equatable {
        let cursor: LifeThread.HistoryCursor?
        let isOpen: Bool
    }

    struct UnreadInView: Equatable {
        let line: UUID?
        let isInFront: Bool
        let isWhole: Bool
    }

    /// Whether the thread itself is what he sees.
    var isInFront: Bool { scenePhase == .active && isTopLayer }

    /// Says where the unread words start: above or below him, for the pill, or on the screen, where he reads them.
    func followUnread(
        _ unread: ThreadTimeline.Unread?, firstDrawn: Int,
        place: ThreadPlace, unreadOnScreen: Binding<UUID?>
    ) {
        let isAbove = unread.map { $0.index < firstDrawn || place.isAbove($0.first) == true } ?? false
        let above = isAbove ? unread : nil
        if thread.unreadAbove != above { thread.unreadAbove = above }
        let seen = unread.flatMap { place.isOnScreen($0.first) ? $0.first : nil }
        if unreadOnScreen.wrappedValue != seen { unreadOnScreen.wrappedValue = seen }
        let below = isAbove || seen != nil ? nil : unread
        if thread.unreadBelow != below { thread.unreadBelow = below }
    }

    /// A scroll passing by, or a layout still settling, is no reading.
    private static let readingPause: Duration = .milliseconds(600)

    func readAfterPause(through at: Date) async {
        do { try await Task.sleep(for: Self.readingPause) } catch { return }
        thread.hasRead(through: at)
    }

    func scrollToSentBottom(
        _ id: UUID, token: UUID, place: ThreadPlace, sentLaunch: SentBubbleLaunch, position: Binding<ScrollPosition>
    ) {
        Task { @MainActor in
            await Task.yield()
            guard thread.scroll.jump?.token == token else { return }
            if let scroll = place.scroll {
                if scroll.isDecelerating {
                    scroll.setContentOffset(scroll.contentOffset, animated: false)
                }
                let visible = max(
                    0, scroll.bounds.height - scroll.adjustedContentInset.top - scroll.adjustedContentInset.bottom)
                let target = max(0, scroll.contentSize.height - visible)
                // It comes to rest `sentEndInset` under the top: what the scroll does not travel, the bubble does.
                let scrolled = target - (scroll.contentOffset.y + scroll.adjustedContentInset.top)
                sentLaunch.go(id, from: visible - sentEndInset - scrolled)
                Motion.animate(Motion.standard) { position.wrappedValue.scrollTo(y: target) }
            } else {
                Motion.animate(Motion.standard) { position.wrappedValue.scrollTo(edge: .bottom) }
            }
            thread.scroll.clear(token)
        }
    }

    func jumpToEntry(
        _ id: UUID, anchor: UnitPoint, token: UUID,
        scrollState: Binding<ThreadScrollState>, position: Binding<ScrollPosition>
    ) {
        let revealDelay: Duration = .milliseconds(80)
        Task {
            // A row that just entered the tree needs a beat before a scroll can land on it.
            do {
                try await Task.sleep(for: revealDelay)
            } catch {
                return
            }
            // He sent something, went elsewhere or scrolled meanwhile.
            guard thread.scroll.jump?.token == token else { return }
            // Only now does he leave where he was: the turns drawn for this jump moved nothing on the screen.
            scrollState.wrappedValue.applyJump(.entry(id))
            thread.keepsBottomOnGrowth = scrollState.wrappedValue.anchorsBottomOnSizeChanges
            Motion.animate(Motion.standard) { position.wrappedValue.scrollTo(id: id, anchor: anchor) }
            thread.scroll.clear(token)
        }
    }
}
