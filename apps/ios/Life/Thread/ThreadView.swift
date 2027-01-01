import CaptureTypes
import Glance
import Incidents
import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import ServerAPI
import SwiftUI

/// The Life tab's conversation: one continuous, bottom-anchored chat of the turns `ThreadTimeline` works out, older
/// history read as he scrolls up (`LifeThread.loadEarlier`). An agent's question or draft is a row at
/// its own time until he answers it; everything else that is open is on its own page.
struct ThreadView: View, Equatable {
    // The interview binding is an output to the same root for this pairing. Its value
    // doesn't draw the thread. Its observed model and environment still update directly.
    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.thread === rhs.thread && lhs.topRoom == rhs.topRoom
    }

    let thread: LifeThread
    @Binding var isInterviewShown: Bool
    /// Kept clear under the session pill: a sent bubble pinned at the top rests this far below it.
    var topRoom: CGFloat = 0
    @State private var position = ScrollPosition(idType: UUID.self)
    @State private var scrollState = ThreadScrollState()
    @State private var isAnchoringViewportShrink = false
    @State private var place = ThreadPlace()
    nonisolated private static let space = "thread"
    private var sentBubbleID: UUID? {
        guard case .sent(let id) = thread.scroll.jump?.target else { return nil }
        return id
    }
    @State private var sentLaunch = SentBubbleLaunch()
    @State private var answerRoom = AnswerRoomViewport()
    @ScaledMetric(relativeTo: .body) private var sentEndInset = Metrics.sentEndInset
    /// The thread's height with what lies under its bars, which the composer's size never changes.
    @State private var fullHeight: CGFloat = 0
    /// The oldest turn drawn. The thread opens on its newest turns and draws earlier ones as he scrolls up, all of them for
    /// real: a `LazyVStack` guesses the height of rows it never drew, and one long answer after a launch moved that
    /// guessed bottom past every drawn row, so the chat was empty until he scrolled.
    @State private var firstDrawnTurn: UUID?
    private static let drawnTurns = 8
    private static let stepDecelerating = 2
    private static let stepIdle = 4
    private static let prewarmTurns = 6
    private static let screensReady = 5
    /// While decelerating, let the 5-screen idle buffer absorb rapid flings at 120 FPS and only prepend mid-fling
    /// if the user actually nears the top edge of drawn content.
    private static let screensMoving = 1
    /// The column an answer fills, which its visuals are measured at.
    @State private var columnWidth: CGFloat = 0
    /// Single batched candidate resolver for every voice-refused spoken entry in this thread.
    @State private var voiceCandidates = OwnerVoiceCandidateBatcher()
    /// Refused turns confirmed in this view so the success line stays visible after cache invalidation.
    @State private var confirmedVoiceTurns: Set<OwnerVoiceTurnKey> = []
    @Environment(\.designCatalog) private var catalog
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.readingWidth) private var readingWidth
    @Environment(\.calendar) private var calendar
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isTopLayer) private var isTopLayer
    /// Since when he sees the thread, and the unread line whose start is on the screen.
    @State private var inFrontSince: Date?
    @State private var unreadOnScreen: UUID?
    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(SyncStore.self) private var sync
    @Environment(CaptureStore.self) private var capture
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.fillAsk) private var fillAsk

    /// A quick answer is sent as his words.
    private var actions: BlockActions {
        BlockActions(say: { words in
            let screen = cards.threadScreen()
            return thread.ask(words, screen: screen, key: LifeThread.tapKey()) != nil
        })
    }

    /// What the turns' stack is called, to place a question in it.
    static let stack = "threadStack"

    /// What `turn`'s answer takes: its questions, whatever was said since; anything else on the latest turn alone.
    private func blockActions(
        of turn: ThreadTimeline.Turn, at index: Int, in timeline: ThreadTimeline, isLatest: Bool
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
    private func suppressesWorkingLine(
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
    private var footRoom: CGFloat {
        let gutter = catalog.number("thread.gutter")
        return thread.unreadAbove == nil ? gutter : max(gutter, Metrics.disc + Metrics.Spacing.xs + Metrics.Spacing.s)
    }

    /// Scrolls up only as far as a question's end needs to clear the field, and never past its start.
    private func keepAboveField(_ question: CGRect) {
        place.question = question
        let inset = catalog.number("thread.gutter")
        let (top, bottom) = (question.minY + inset, question.maxY + inset + Metrics.Spacing.s)
        let by = min(bottom - place.top - place.viewportHeight, top - place.top)
        guard place.viewportHeight > 0, by > 0 else { return }
        let target = place.top + by
        place.isPlacedByHim = false
        Motion.animate { position.scrollTo(y: target) }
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

    @ViewBuilder private func line(
        _ line: ThreadTimeline.Line, at index: Int, of timeline: ThreadTimeline, latestVisibleEntryID: UUID?,
        isLastOwnerBubble: Bool = false,
        onUnreadAnswerStart: ((CGFloat) -> Void)? = nil,
        previousHadResponse: Bool = true,
        standaloneVolume: [String: ThreadRequestVolume.Entry] = [:]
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
                    isVoiceConfirmed: isVoiceConfirmed(for: turn.entry),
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

    private var holdsPendantHere: Bool {
        PhoneServices.permissions.contains(.bluetooth)
            && capture.hasKnownPendant
            && !onboarding.pendantPlace.isElsewhere
    }

    private var pressHeader: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Glyph(.pendant, size: 15)
            Text(PressCopy.pressed)
        }
        .font(.threadCaption)
        .foregroundStyle(Palette.muted)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityElement(children: .combine)
    }

    /// His ask's bubble (none on a late reply or a tapped quick edit), then what Life does and says. Its
    /// questions can be answered on any turn (`blockActions(of:isLatest:)`).
    private func turnView(
        _ turn: ThreadTimeline.Turn, at index: Int, in timeline: ThreadTimeline, isLatest: Bool, isLatestAsk: Bool,
        isNew: Bool, isLastOwnerBubble: Bool, onUnreadAnswerStart: ((CGFloat) -> Void)?,
        suppressesWorkingLine: Bool, hasResponse: Bool
    ) -> some View {
        let entry = turn.entry
        let actions = blockActions(of: turn, at: index, in: timeline, isLatest: isLatest)
        let isPress = entry.pressId != nil && !turn.isLateReply
        let isPausedPress = entry.isPendantPaused == true && !turn.isLateReply
        let showsPendingPausedSentence =
            isPausedPress && entry.answer == nil && entry.phase != .failed && entry.phase != .stopped
        return VStack(alignment: .leading, spacing: catalog.number("thread.speakerGap")) {
            if turn.hasQuestion {
                let isAcceptedVoice = entry.spoken != nil || entry.wakeStart != nil || entry.pressId != nil
                let questionWords = entry.voiceExchange?.heard ?? entry.words
                VStack(alignment: .trailing, spacing: 0) {
                    if isPress { pressHeader.padding(.bottom, Metrics.Spacing.s) }
                    ThreadTurnQuestion(
                        words: entry.about?.own(questionWords) ?? questionWords, about: entry.about,
                        spoken: entry.spoken,
                        isFromPendant: isAcceptedVoice && !isPress,
                        files: entry.files ?? [],
                        answers: thread.questionAnswered(by: entry).map { AnswerPart.plainText(of: [.markdown($0)]) },
                        state: entry.phase == .waiting
                            ? .waiting : entry.phase == .failed && entry.canAskAgain ? .failed : .sent,
                        reaction: entry.lifeReaction.flatMap(Reaction.init(rawValue:)),
                        isStopping: isAcceptedVoice && thread.isStopping(entry.id),
                        stop: isAcceptedVoice && thread.canStop(entryID: entry.id)
                            ? { Task { await thread.stop(entry.id) } } : nil,
                        dropWaiting: { withAnimation(Motion.standard) { thread.drop(waiting: entry.id) } }
                    ) { thread.askAgain(entry.id, screen: cards.threadScreen()) }
                    .stands(as: "his words: \(questionWords)")
                    .modifier(SentBubbleArrival(turn: turn.id, isNew: isNew, launch: sentLaunch))
                    if isLastOwnerBubble {
                        SentBubbleEndAnchor(
                            hasReplyHeader: entry.about != nil, hasPressLine: isPress,
                            isWaiting: entry.phase == .waiting)
                    }
                }
            } else if isPress {
                pressHeader
            }
            if isPress, !isPausedPress, entry.phase == .sending, !hasResponse {
                // A press Life has not taken yet: its first word is Life's own.
                StepsLine(verb: PressCopy.processing).appears(Motion.fade)
            }
            if !turn.rings.isEmpty {
                RingsTogether(rings: turn.rings, thread: thread)
            } else if turn.isLateReply {
                LateReplyView(late: entry, origin: turn.origin, actions: actions) {
                    thread.scroll.go(.entry($0))
                }
            } else if hasResponse, !showsPendingPausedSentence {
                // A late report on another task must not hide Continue on his last ask.
                EntryView(
                    life: life,
                    entry: entry,
                    thread: thread,
                    isLatestAsk: isLatestAsk,
                    isLatest: isLatest,
                    actions: actions,
                    suppressesWorkingLine: suppressesWorkingLine,
                    isStopping: saysStopping(entry),
                    voiceCandidate: candidate(for: entry),
                    isVoiceConfirmed: isVoiceConfirmed(for: entry),
                    onVoiceConfirmFinished: { outcome in
                        finishVoiceConfirm(for: entry, outcome: outcome)
                    }
                )
                .background {
                    if let onUnreadAnswerStart, turn.hasQuestion {
                        Color.clear.onGeometryChange(for: CGFloat.self) {
                            $0.frame(in: .named(Self.space)).minY
                        } action: {
                            onUnreadAnswerStart($0)
                        }
                    }
                }
            } else if showsPendingPausedSentence {
                Text(PressCopy.pausedSentence)
                    .font(.body)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if isPausedPress, holdsPendantHere {
                PausedPressResumeControl(capture: capture)
            }
        }
    }

    /// What decides the heights still to measure: the answers loaded, the column and the text size.
    private struct VisualMeasure: Equatable {
        let answers: Int
        let width: CGFloat
        let textSize: DynamicTypeSize
        let isActive: Bool
    }

    private var visualMeasure: VisualMeasure {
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

    private func lineHasVisibleResponse(_ line: ThreadTimeline.Line, at index: Int, in timeline: ThreadTimeline) -> Bool
    {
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
    private func saysStopping(_ entry: ThreadEntry) -> Bool {
        thread.isStopping(entry.id) && entry.spoken == nil && entry.wakeStart == nil
    }

    private var refusedVoiceTurns: [OwnerVoiceTurnInput] {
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

    private var voiceCandidateBatchID: String {
        let turns = refusedVoiceTurns.map { "\($0.jobId)#\($0.turnIndex)" }.joined(separator: ",")
        let isOnline = sync.path.network != .none && !life.isOutOfReach
        let isVoiceHealthy = !sync.pull.hasFailed
        return "\(sync.pairedServerID ?? ""):\(isOnline):\(isVoiceHealthy):\(scenePhase == .active):\(turns)"
    }

    private func resolveRefusedVoiceCandidates() {
        guard sync.path.network != .none,
            !life.isOutOfReach,
            let pairing = sync.pairedServerID,
            let client = sync.client,
            !refusedVoiceTurns.isEmpty
        else { return }
        voiceCandidates.resolve(pairing: pairing, turns: refusedVoiceTurns) { turns in
            try await client.ownerVoiceExactCandidates(turns: turns)
        }
    }

    private func candidate(for entry: ThreadEntry) -> OwnerVoiceCandidate? {
        guard let pairing = sync.pairedServerID, let turn = entry.spoken?.turn else { return nil }
        return voiceCandidates.candidate(pairing: pairing, jobId: turn.jobId, turnIndex: turn.turnIndex)
    }

    private func isVoiceConfirmed(for entry: ThreadEntry) -> Bool {
        guard let pairing = sync.pairedServerID, let turn = entry.spoken?.turn else { return false }
        return confirmedVoiceTurns.contains(
            OwnerVoiceTurnKey(pairing: pairing, jobId: turn.jobId, turnIndex: turn.turnIndex))
    }

    private func finishVoiceConfirm(for entry: ThreadEntry, outcome: OwnerVoiceRecovery.ConfirmState) {
        guard let pairing = sync.pairedServerID, let turn = entry.spoken?.turn else { return }
        if outcome == .added {
            confirmedVoiceTurns.insert(
                OwnerVoiceTurnKey(pairing: pairing, jobId: turn.jobId, turnIndex: turn.turnIndex))
        }
        voiceCandidates.invalidate(pairing: pairing, jobId: turn.jobId, turnIndex: turn.turnIndex)
    }

    /// Nothing said yet: the setup interview's question on a first run, else a calm mark.
    @ViewBuilder private var empty: some View {
        if cards.read.value == nil {
            // Not read yet: whether anything was said is unknown (`pageLoading` stands over it).
            switch cards.read.phase {
            case .failed(let why): PageLoadNotice.failed(why) { Task { await life.refreshItems() } }
            // This read alone got no answer; with all of Life out of reach the app's toast says it.
            case .unreachable where !life.isOutOfReach:
                PageLoadNotice.unreachable { Task { await life.refreshItems() } }
            default: EmptyView()
            }
        } else if life.isOutOfReach || settings.value == nil {
            Glyph(.life, size: Metrics.tapTarget).foregroundStyle(Palette.muted)
        } else if asksInterview(isThreadEmpty: true) {
            interview
        } else if !isFirstConversationAvailable {
            VStack(spacing: Metrics.Spacing.m) {
                Glyph(.life, size: Metrics.tapTarget).foregroundStyle(Palette.muted)
                Text("Set up AI in Settings to ask Life questions.")
                    .font(.threadCaption).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                QuietChip(title: "Set up AI") { door?.openSettings(.area(.aiUsage), zoom: .system) }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.xl)
            .appears(Motion.fade)
        } else {
            VStack(spacing: Metrics.Spacing.m) {
                Glyph(.life, size: Metrics.tapTarget).foregroundStyle(Palette.muted)
                Text("Ask Life anything").font(.threadCaption).foregroundStyle(Palette.muted)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.xl)
            .accessibilityElement(children: .combine)
            .appears(Motion.fade)
        }
    }

    private var isFirstConversationAvailable: Bool {
        MainSessionPillPresentation.canStartFirstConversation(
            status: thread.mainSession, settings: settings.value, isOutOfReach: life.isOutOfReach)
    }

    private func asksInterview(isThreadEmpty: Bool) -> Bool {
        onboarding.record.asksInterview(
            isThreadEmpty: isThreadEmpty, isAskedFor: (door?.interviewAsks ?? 0) > 0,
            canAnswer: isFirstConversationAvailable)
    }

    private var interview: some View {
        let step = OnboardingStep.setupInterview
        return VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            MarkdownView(text: step.why + " **" + step.question + "**", isAnswer: true)
                .fixedSize(horizontal: false, vertical: true)
                .onScrollVisibilityChange(threshold: 0.5) { isInterviewShown = $0 }
                .onDisappear { isInterviewShown = false }
            AnswerPills(
                answers: [.init(UICopy.later)], hasLater: false, isOneRow: true, identify: AID.onboarding,
                say: { _ in
                    isInterviewShown = false
                    door?.interviewAsks = 0
                    onboarding.answer(step, isLeft: true)
                })
        }
        .appears(Motion.arrives)
    }

    private struct ScrollMetrics: Equatable {
        let isAtBottom: Bool
        let screensAbove: Int
        let visibleHeight: CGFloat
        let viewportHeight: CGFloat
        let isScrolledFarUp: Bool
        let isUnreadAbove: Bool?
        let isUnreadOnScreen: Bool
        let hidesFloatingPills: Bool
    }

    /// Draws earlier turns before he meets the oldest one drawn: at rest, and in a fling that nears it first; never under
    /// his finger or during a jump, nor after one until he scrolls: SwiftUI sets the offset itself until then, so what is
    /// drawn above would push the turn it took him to off the screen. Those already read come first, even while a page
    /// is on its way, then a page from his computer.
    private func showEarlierIfNeeded(_ lines: [ThreadTimeline.Line], before first: Int) {
        guard place.viewportHeight > 0, place.phase == .idle || place.phase == .decelerating,
            scrollState.anchorsBottomOnSizeChanges || place.isPlacedByHim || position.isPositionedByUser
        else { return }
        guard place.screensAbove < (place.phase == .idle ? Self.screensReady : Self.screensMoving) else { return }
        if first > 0 {
            let step = place.phase == .decelerating ? Self.stepDecelerating : Self.stepIdle
            firstDrawnTurn = lines[max(0, first - step)].turnID
        }
        if first <= Self.stepIdle, scrollState.hasUserScrolled, thread.hasEarlier, !thread.isLoadingEarlier {
            Task { await thread.loadEarlier() }
        }
    }

    private var threadRows: [RequestThreadItem] {
        cards.threadRows { life.isDraftDiscarded($0.ref, cardVersion: $0.cardVersion, options: $0.options) }
    }

    private var maxColumnWidth: CGFloat {
        readingWidth.isFinite ? max(0, readingWidth - Metrics.Spacing.l * 2) : .infinity
    }

    private var requestSpace: ThreadRequestSpace {
        let restingHeight = fullHeight > 0 ? max(240, fullHeight - 180) : ThreadRequestSpace.standard.availableHeight
        let width = columnWidth > 0 ? columnWidth : ThreadRequestSpace.standard.columnWidth
        return ThreadRequestSpace(
            availableHeight: restingHeight,
            columnWidth: width,
            textScale: dynamicTypeSize.threadRequestTextScale
        )
    }

    var body: some View {
        let rows = threadRows
        let dismissedIndependent = cards.dismissedIndependentRefs(among: rows)
        let timeline = thread.timeline(
            calendar: calendar, hiding: [], requests: rows, dismissedIndependent: dismissedIndependent,
            replacedHere: cards.replacedHere(by: rows))
        let space = requestSpace
        let hasStandaloneRequests = timeline.lines.contains {
            if case .request = $0 { return true }
            return false
        }
        let standaloneVolume: [String: ThreadRequestVolume.Entry] =
            hasStandaloneRequests
            ? ThreadRequestVolume.standalonePlan(
                for: timeline.lines,
                latestRef: cards.latestRef(from:),
                ask: cards.ask,
                isWithdrawn: cards.isWithdrawn,
                isQueued: cards.isQueued,
                isDiscarded: { life.isDraftDiscarded($0.ref, cardVersion: $0.cardVersion, options: $0.options) },
                space: space
            )
            : [:]
        let latestVisibleEntryID = thread.entries.last?.id
        let lines = timeline.lines
        let first = timeline.firstDrawn(from: firstDrawnTurn, count: Self.drawnTurns) { place.isDrawn($0) }
        let lastOwnerBubbleID: UUID? = lines[first...].last {
            if case .turn(let turn, _, _, _) = $0 { return turn.hasQuestion }
            return false
        }?.turnID
        let unread = thread.readThrough.flatMap(timeline.unread(after:))
        let lifeLastSpokeAt = timeline.lifeLastSpokeAt
        return ScrollView {
            AnswerRoomContainer(viewport: answerRoom, sentEndInset: sentEndInset) {
                VStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {
                    if thread.hasEarlier {
                        ZStack {
                            Color.clear.frame(height: Metrics.tapTarget)
                            if thread.isLoadingEarlier { Spinner(size: .small) }
                        }
                    }
                    if timeline.lines.isEmpty { empty }
                    ForEach(Array(lines.enumerated())[first...], id: \.element.turnID) { index, item in
                        let prevHasResponse =
                            index > 0
                            ? lineHasVisibleResponse(timeline.lines[index - 1], at: index - 1, in: timeline) : true
                        line(
                            item, at: index, of: timeline, latestVisibleEntryID: latestVisibleEntryID,
                            isLastOwnerBubble: item.turnID == lastOwnerBubbleID,
                            onUnreadAnswerStart: item.turnID == unread?.first
                                ? { y in
                                    place.answerStartsAt(item.turnID, y: y)
                                    followUnread(unread, firstDrawn: first)
                                } : nil,
                            previousHadResponse: prevHasResponse,
                            standaloneVolume: standaloneVolume
                        )
                        .id(item.turnID)
                        .onGeometryChange(for: CGRect.self) {
                            $0.frame(in: .named(Self.space))
                        } action: { frame in
                            place.placed(item.turnID, at: frame)
                            if item.turnID == unread?.first { followUnread(unread, firstDrawn: first) }
                            if case .request = item {
                                let hidePills = place.hasOpenCardAnswersInBottomStrip()
                                if thread.hidesFloatingPills != hidePills { thread.hidesFloatingPills = hidePills }
                                return
                            }
                            // Never a request's row: turns coming in above can land under it too.
                            guard case .turn = item else { return }
                            place.laidOut(
                                item.turnID, at: frame,
                                holds: !scrollState.anchorsBottomOnSizeChanges && place.phase != .animating)
                        }
                    }
                    if !thread.queuedAsks.isEmpty {
                        ForEach(thread.queuedAsks) { queued in
                            QueuedAskRow(
                                queued: queued,
                                sendNow: {
                                    Motion.animate(Motion.turn) { thread.sendQueuedAskNow(queued.id) }
                                },
                                edit: {
                                    guard let item = thread.takeQueuedAskForEdit(queued.id) else { return }
                                    fillAsk?(item.words)
                                },
                                cancel: {
                                    Motion.animate(Motion.standard) { thread.cancelQueuedAsk(queued.id) }
                                }
                            )
                            .transition(
                                .asymmetric(
                                    insertion: .modifier(
                                        active: BubbleTravel(way: .fromField, isThere: false),
                                        identity: BubbleTravel(way: .fromField, isThere: true)
                                    ).combined(with: .opacity),
                                    removal: .opacity
                                ))
                        }
                    }
                    if !lines.isEmpty, asksInterview(isThreadEmpty: false) { interview }
                    Notices()
                }
                .scrollTargetLayout()
                .coordinateSpace(name: Self.stack)
                .frame(maxWidth: maxColumnWidth, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) {
                    $0.size.width
                } action: {
                    if columnWidth != $0 {
                        columnWidth = $0
                        fullHeight = 0
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.top, catalog.number("thread.gutter"))
                .padding(.bottom, footRoom)
            }
            .coordinateSpace(.named(Self.space))
            .background {
                EnclosingScrollView(dismissesKeyboardOnDrag: true) { [place] scroll in
                    place.scroll = scroll
                    // Bottom-anchored chat: never let UIKit's tab-reselect or status-bar scroll-to-top jump upward.
                    scroll?.scrollsToTop = false
                }
            }
            .contentShape(.rect)
            // A tap beside the turns puts the keyboard away (the field's focus follows).
            .onTapGesture {
                UIApplication.shared.sendAction(
                    #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
        }
        // The scroll's own safe area: a jump to a turn, the pinned turn's height and the held place all count it already.
        .safeAreaPadding(.top, topRoom)
        // Margins, not padding: a scroll to a turn centers it across too, and uneven padding would shift the thread sideways.
        .contentMargins(.leading, catalog.number("thread.gutter"), for: .scrollContent)
        .contentMargins(
            .trailing, hasTrailingSideBar ? Metrics.Spacing.xs : catalog.number("thread.gutter"), for: .scrollContent
        )
        .environment(\.threadRequestSpace, space)
        .pageLoading(timeline.lines.isEmpty && cards.read.isAwaitingFirstValue && !life.isOutOfReach)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .scrollBounceBehavior(.always, axes: .vertical)
        .scrollDismissesKeyboard(.never)
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .alignment)
        // Single scroll owner (`docs/design/thread-scroll-acceptance.md` #1–#14): only `.bottom` anchors on size
        // changes (keyboard open, composer expansion). `.reading` keeps top anchoring so streaming, rich visual
        // rendering, or keyboard focus while scrolled up never jumps; keyboard resize uses `isAnchoringViewportShrink`
        // so `.defaultScrollAnchor(.bottom)` runs during the animation, and composer growth is followed in
        // `onScrollGeometryChange`.
        // A message being sent is no size change to follow: `scrollToSentBottom` takes him there.
        .defaultScrollAnchor(
            sentBubbleID == nil && (scrollState.anchorsBottomOnSizeChanges || isAnchoringViewportShrink)
                ? .bottom : .top,
            for: .sizeChanges
        )
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            if !scrollState.anchorsBottomOnSizeChanges,
                scrollState.isAtBottom || (!scrollState.hasUserScrolled && answerRoom.hasRoom)
            {
                isAnchoringViewportShrink = true
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
            if isAnchoringViewportShrink {
                place.scrollToBottom(animated: true)
                isAnchoringViewportShrink = false
            } else if place.phase == .idle, let scroll = place.scroll {
                // Until something places it, SwiftUI holds the thread to the bottom it opened on, whatever the anchor
                // says: what he sends next would be at its end in one frame. Placed where it is, it scrolls there.
                position.scrollTo(y: scroll.contentOffset.y + scroll.adjustedContentInset.top)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            if isAnchoringViewportShrink { isAnchoringViewportShrink = false }
        }
        .onChange(of: scrollState.anchorsBottomOnSizeChanges, initial: true) { _, anchors in
            if thread.keepsBottomOnGrowth != anchors { thread.keepsBottomOnGrowth = anchors }
        }
        .onChange(of: thread.isWorking) { _, isWorking in
            if !isWorking { thread.drainNextQueuedAskIfIdle() }
        }
        .onGeometryChange(for: CGFloat.self) {
            $0.size.height + $0.safeAreaInsets.top + $0.safeAreaInsets.bottom
        } action: { next in
            // Resting screen height only grows or changes on width/rotation changes — never shrink `fullHeight`
            // while the keyboard reduces the viewport, or `ThreadView.body` rebuilds 4x+ during interactive drag.
            if next > fullHeight {
                fullHeight = next
            }
        }
        .onScrollGeometryChange(for: ScrollMetrics.self) { geometry in
            let top = geometry.contentOffset.y + geometry.contentInsets.top
            // `containerSize` is already inset by `contentInsets` (safe area + top/bottom bars).
            let visibleHeight = max(0, geometry.containerSize.height)
            let distanceFromBottom =
                geometry.contentSize.height - (geometry.visibleRect.maxY - geometry.contentInsets.bottom)
            let atBottom = distanceFromBottom <= Metrics.tapTarget
            place.reads(at: top)
            let above = visibleHeight > 0 ? Int(top / visibleHeight) : 0
            let isUnreadAbove = unread.flatMap { place.isAbove($0.first) }
            // Hysteresis prevents transient `↓` flicker near the 1-screen boundary or during keyboard/prepend shifts.
            let wasFarUp = thread.showsScrollToBottom
            let scrolledFarUp =
                visibleHeight > 0
                && !atBottom
                && (wasFarUp
                    ? (thread.isLoadingEarlier || distanceFromBottom > visibleHeight * 0.75)
                    : distanceFromBottom > visibleHeight)
            // As the composer grows, `containerSize` shrinks a pass before `contentInsets` make room. Until they do, the
            // pinned turn keeps its height, or the scroll view is too short for a moment and lets it drop.
            let insetHeight = fullHeight - geometry.contentInsets.top - geometry.contentInsets.bottom
            let resolvedViewportHeight = max(visibleHeight, insetHeight)
            return ScrollMetrics(
                isAtBottom: atBottom, screensAbove: above, visibleHeight: visibleHeight,
                viewportHeight: resolvedViewportHeight,
                isScrolledFarUp: scrolledFarUp, isUnreadAbove: isUnreadAbove,
                isUnreadOnScreen: unread.map { place.isOnScreen($0.first) } ?? false,
                hidesFloatingPills: place.hasOpenCardAnswersInBottomStrip(
                    top: top, viewportHeight: resolvedViewportHeight)
            )
        } action: { before, metrics in
            place.screensAbove = metrics.screensAbove
            place.viewportHeight = metrics.viewportHeight
            if place.phase != .interacting, answerRoom.height != metrics.viewportHeight {
                answerRoom.height = metrics.viewportHeight
            }
            if thread.isAtBottom != metrics.isAtBottom { thread.isAtBottom = metrics.isAtBottom }
            if thread.replyTarget?.question != nil, metrics.viewportHeight < before.viewportHeight {
                keepAboveField(place.question)
            }
            if thread.showsScrollToBottom != metrics.isScrolledFarUp {
                thread.showsScrollToBottom = metrics.isScrolledFarUp
            }
            if place.phase != .interacting, !scrollState.anchorsBottomOnSizeChanges, !isAnchoringViewportShrink,
                before.visibleHeight > 0, metrics.visibleHeight < before.visibleHeight - 0.5,
                before.isAtBottom || (!scrollState.hasUserScrolled && answerRoom.hasRoom)
            {
                place.scrollToBottom(animated: false)
            }
            // The viewport changes on each keyboard frame. Publish only actual scroll state changes.
            var next = scrollState
            next.applyGeometry(
                isAtBottom: metrics.isAtBottom,
                isHisScroll: place.isPlacedByHim && (place.phase == .interacting || place.phase == .decelerating),
                holdsAnswerRoom: thread.isWorking && answerRoom.hasRoom
            )
            if next != scrollState { scrollState = next }
            if thread.hidesFloatingPills != metrics.hidesFloatingPills {
                thread.hidesFloatingPills = metrics.hidesFloatingPills
            }
            followUnread(unread, firstDrawn: first)
            showEarlierIfNeeded(lines, before: first)
        }
        .onScrollPhaseChange { _, phase in
            place.phase = phase
            if phase == .interacting {
                place.isPlacedByHim = true
                if isAnchoringViewportShrink { isAnchoringViewportShrink = false }
                scrollState.beginUserDrag()
                thread.scroll.dragged()
            } else {
                if phase == .idle {
                    scrollState.settleScrollIdle()
                    if scrollState.mode == .bottom, !scrollState.isAtBottom, !place.isPlacedByHim {
                        place.scrollToBottom(animated: false)
                    }
                    // Back at the bottom from far up: the older turns he scrolled through leave the memory. Near it, turns
                    // stay as they are, with their open folds and what plays in them.
                    if scrollState.anchorsBottomOnSizeChanges, scrollState.isAtBottom,
                        lines.count - first > 4 * Self.drawnTurns, place.screensAbove >= 2 * Self.screensReady
                    {
                        firstDrawnTurn = lines.suffix(Self.drawnTurns).first?.turnID
                    }
                }
                showEarlierIfNeeded(lines, before: first)
            }
        }
        .onChange(of: lines.isEmpty ? nil : lines[first].turnID, initial: true) {
            firstDrawnTurn = $1
        }
        // A turn that left (rings together) is never the one held.
        .onChange(of: lines[first...].map(\.turnID), initial: true) { place.draws($1) }
        .onChange(
            of: Set(
                lines[first...].compactMap { line -> UUID? in
                    guard case .request(let ask, _, _, _) = line, ask.isAnswerable else { return nil }
                    let entry = standaloneVolume[ask.ref] ?? standaloneVolume[cards.latestRef(from: ask.ref)]
                    guard let entry, entry.presentation != .row else { return nil }
                    return line.turnID
                }
            ),
            initial: true
        ) { _, ids in
            place.setOpenInlineCards(ids)
            let hidePills = place.hasOpenCardAnswersInBottomStrip()
            if thread.hidesFloatingPills != hidePills { thread.hidesFloatingPills = hidePills }
        }
        // Turns that came in above are drawn; asking his computer for more is left to his scrolling, or a failed read would
        // repeat without end.
        .onChange(of: lines.count) {
            if first > 0 { showEarlierIfNeeded(lines, before: first) }
        }
        .onChange(of: door?.interviewAsks ?? 0, initial: true) { _, asks in
            if asks > 0 { thread.scroll.go(.bottom) }
        }
        // Whatever he sends, from here or a page, the question doesn't stay under it. A spoken ask is the pin below.
        .onChange(of: thread.asksSent) {
            door?.interviewAsks = 0
            // He answered the thread as it stands: nothing in it is left to catch up on.
            if let lifeLastSpokeAt { thread.hasRead(through: lifeLastSpokeAt) }
        }
        .onChange(of: isInFront, initial: true) { _, isInFront in inFrontSince = isInFront ? life.now() : nil }
        // Days away: what he has not read goes further back than the newest page. A failed read is tried again on his
        // next look, never by itself.
        .task(id: UnreadGap(cursor: thread.historyCursor, isOpen: isInFront && !thread.holdsAllUnread)) {
            if isInFront, !thread.holdsAllUnread { await thread.loadEarlier() }
        }
        .onChange(
            of: UnreadChange(unread: unread, lifeLastSpokeAt: lifeLastSpokeAt, isWhole: thread.holdsAllUnread),
            initial: true
        ) { _, _ in
            // The first thread this phone shows is no backlog, and what comes in while he follows along is read as it comes.
            let comesInLive =
                if let inFrontSince, let unread { unread.since >= inFrontSince && !thread.showsScrollToBottom } else {
                    false
                }
            if let lifeLastSpokeAt, thread.readThrough == nil || comesInLive {
                thread.hasRead(through: lifeLastSpokeAt)
            }
            followUnread(unread, firstDrawn: first)
        }
        .task(id: UnreadInView(line: unreadOnScreen, isInFront: isInFront, isWhole: thread.holdsAllUnread)) {
            guard isInFront, unreadOnScreen != nil, let lifeLastSpokeAt else { return }
            await readAfterPause(through: lifeLastSpokeAt)
        }
        .onChange(of: thread.scroll.jump, initial: true) { _, jump in
            guard let jump else { return }
            if jump.target == .hold {
                scrollState.applyJump(.hold)
                thread.scroll.clear(jump.token)
                return
            }
            place.isPlacedByHim = false
            let holds = thread.isWorking && answerRoom.hasRoom
            scrollState.applyJump(jump.target, holdsAnswerRoom: holds)
            switch jump.target {
            case .bottom, .firstMessage:
                scrollToBottom(animated: place.viewportHeight > 0, token: jump.token)
            case .sent(let id):
                if place.viewportHeight > 0 { answerRoom.height = place.viewportHeight }
                door?.interviewAsks = 0
                scrollToSentBottom(id, token: jump.token)
            case .entry(let entry), .unread(let entry):
                let id = timeline.turnID(of: entry)
                if let target = lines[..<first].firstIndex(where: { $0.turnID == id }) {
                    firstDrawnTurn = lines[max(0, target - Self.drawnTurns)].turnID
                }
                jumpToEntry(id, anchor: jump.target == .unread(entry) ? .top : .center, token: jump.token)
            case .hold:
                break
            }
        }
        // Felt only with the thread in front of him.
        .haptic(.impact(weight: .light), trigger: thread.answersBegun) { _, _ in thread.isOnMainThread }
        .haptic(.error, trigger: thread.asksFailed) { _, _ in thread.isOnMainThread }
        .task(id: voiceCandidateBatchID) {
            resolveRefusedVoiceCandidates()
        }
        .onAppear {
            cards.readRowsInView = { [place, thread] in place.inView.map { ($0, thread.entry(id: $0)) } }
            resolveRefusedVoiceCandidates()
        }
        .task(id: thread.nextRedraw(calendar: calendar)) {
            await waitForRingEnd()
        }
        .task(id: visualMeasure) {
            await measureVisuals()
        }
        .task(id: first) {
            guard first > 0 else { return }
            let start = max(0, first - Self.prewarmTurns)
            let upcoming = lines[start..<first].flatMap { line -> [String] in
                guard case .turn(let turn, _, _, _) = line,
                    turn.entry.answer != nil
                else { return [] }
                return thread.parts(of: turn.entry).compactMap { part in
                    if case .markdown(let text) = part { return text }
                    return nil
                }
            }
            await MarkdownView.prewarm(upcoming)
        }
        .timesFirstRender("thread", ready: cards.read.value != nil, rows: thread.entries.count)
    }

    private func waitForRingEnd() async {
        guard let next = thread.nextRedraw(calendar: calendar) else { return }
        // Just past it, so the ring reads as over.
        do { try await Task.sleep(for: .seconds(next.timeIntervalSince(life.now()) + 0.5)) } catch { return }
        thread.drawAgain()
    }

    private func measureVisuals() async {
        guard columnWidth > 0, scenePhase == .active else { return }
        // A fold passes through many widths; only the one it settles on is measured.
        let settles: Duration = .milliseconds(250)
        do { try await Task.sleep(for: settles) } catch { return }
        await RichVisualHeights.measure(
            answeredVisuals, width: columnWidth, dynamicTypeSize: dynamicTypeSize)
    }

    private struct UnreadChange: Equatable {
        let unread: ThreadTimeline.Unread?
        let lifeLastSpokeAt: Date?
        let isWhole: Bool
    }

    private struct UnreadGap: Equatable {
        let cursor: LifeThread.HistoryCursor?
        let isOpen: Bool
    }

    private struct UnreadInView: Equatable {
        let line: UUID?
        let isInFront: Bool
        let isWhole: Bool
    }

    /// Whether the thread itself is what he sees.
    private var isInFront: Bool { scenePhase == .active && isTopLayer }

    /// Says where the unread words start: above or below him, for the pill, or on the screen, where he reads them.
    private func followUnread(_ unread: ThreadTimeline.Unread?, firstDrawn: Int) {
        let isAbove = unread.map { $0.index < firstDrawn || place.isAbove($0.first) == true } ?? false
        let above = isAbove ? unread : nil
        if thread.unreadAbove != above { thread.unreadAbove = above }
        let seen = unread.flatMap { place.isOnScreen($0.first) ? $0.first : nil }
        if unreadOnScreen != seen { unreadOnScreen = seen }
        let below = isAbove || seen != nil ? nil : unread
        if thread.unreadBelow != below { thread.unreadBelow = below }
    }

    /// A scroll passing by, or a layout still settling, is no reading.
    private static let readingPause: Duration = .milliseconds(600)

    private func readAfterPause(through at: Date) async {
        do { try await Task.sleep(for: Self.readingPause) } catch { return }
        thread.hasRead(through: at)
    }

    private func scrollToSentBottom(_ id: UUID, token: UUID) {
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
                Motion.animate(Motion.standard) { position.scrollTo(y: target) }
            } else {
                Motion.animate(Motion.standard) { position.scrollTo(edge: .bottom) }
            }
            thread.scroll.clear(token)
        }
    }

    private func scrollToBottom(animated: Bool, token: UUID) {
        Task { @MainActor in
            // Yield one frame so new rows are laid out first.
            await Task.yield()
            guard thread.scroll.jump?.token == token else { return }
            if !place.scrollToBottom(animated: animated) {
                let scroll = { position.scrollTo(edge: .bottom) }
                if animated {
                    Motion.animate(Motion.standard, scroll)
                } else {
                    scroll()
                }
            }
            thread.scroll.clear(token)
        }
    }

    private func jumpToEntry(_ id: UUID, anchor: UnitPoint, token: UUID) {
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
            scrollState.applyJump(.entry(id))
            thread.keepsBottomOnGrowth = scrollState.anchorsBottomOnSizeChanges
            Motion.animate(Motion.standard) { position.scrollTo(id: id, anchor: anchor) }
            thread.scroll.clear(token)
        }
    }
}

/// The launch of the bubble he just sent: how far under its place the field is, known once the thread has made room for it.
/// Only that bubble reads it, so a launch never redraws the thread.
@Observable private final class SentBubbleLaunch {
    private(set) var turn: UUID?
    private(set) var distance: CGFloat = 0

    func go(_ turn: UUID, from distance: CGFloat) {
        (self.turn, self.distance) = (turn, max(Metrics.Spacing.xxl, distance))
    }
    func landed(_ turn: UUID) { if self.turn == turn { self.turn = nil } }
}

/// Launches a freshly sent owner bubble straight up from the composer (`BubbleTravel`), in sight all the way: unseen only
/// until the thread has made room for it. One that is never launched (he scrolled, or sent another) is simply there.
private struct SentBubbleArrival: ViewModifier {
    let turn: UUID
    let isNew: Bool
    let launch: SentBubbleLaunch
    @State private var isLanded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let isLaunched = launch.turn == turn
        let isThere = isLanded || !(isNew || isLaunched)
        content
            .opacity(isThere || (isLaunched && !reduceMotion) ? 1 : 0)
            .modifier(BubbleTravel(way: .fromField, isThere: isThere || reduceMotion, distance: launch.distance))
            .onChange(of: isLaunched, initial: true) {
                guard isLaunched, !isLanded else { return }
                withAnimation(reduceMotion ? Motion.standard : Motion.turn) { isLanded = true }
                launch.landed(turn)
            }
    }
}

/// A turn, drawn again only when what the thread passes it changes (what it reads itself, like words streaming in, still
/// redraws it): without this, each step of a scroll laid out every long answer drawn.
private struct UnchangedTurn<Content: View>: View, Equatable {
    let turn: ThreadTimeline.Turn
    let isLatest: Bool
    let isLatestAsk: Bool
    let isNew: Bool
    let isLastOwnerBubble: Bool
    let tracksUnreadAnswerStart: Bool
    let hasResponse: Bool
    let isVoiceConfirmed: Bool
    let canStop: Bool
    let isStopping: Bool
    let questions: [AskedQuestion]
    let hasReplyDirectlyBelow: Bool
    let suppressesWorkingLine: Bool
    let gap: CGFloat
    /// A reminder's row says "Tomorrow" and "Done at 9:04" by the day.
    let today: Date
    @ViewBuilder let content: () -> Content

    var body: some View { content() }

    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.turn == b.turn && a.isLatest == b.isLatest && a.isLatestAsk == b.isLatestAsk && a.isNew == b.isNew
            && a.isLastOwnerBubble == b.isLastOwnerBubble
            && a.tracksUnreadAnswerStart == b.tracksUnreadAnswerStart && a.hasResponse == b.hasResponse
            && a.isVoiceConfirmed == b.isVoiceConfirmed && a.canStop == b.canStop && a.isStopping == b.isStopping
            && a.questions == b.questions && a.hasReplyDirectlyBelow == b.hasReplyDirectlyBelow
            && a.suppressesWorkingLine == b.suppressesWorkingLine && a.gap == b.gap && a.today == b.today
    }
}

/// What Life does and says for one of his asks.
private struct EntryView: View {
    let life: LifeStore
    let entry: ThreadEntry
    let thread: LifeThread
    let isLatestAsk: Bool
    let isLatest: Bool
    let actions: BlockActions
    var suppressesWorkingLine = false
    var isStopping = false
    var voiceCandidate: OwnerVoiceCandidate?
    var isVoiceConfirmed = false
    var onVoiceConfirmFinished: ((OwnerVoiceRecovery.ConfirmState) -> Void)?
    private static let reactions = Reaction.rating.map(\.rawValue)

    /// Interactive dynamic blocks (questions / yes-no buttons / item cards / settings) that render below Copy/Reply/Share.
    private static func isDynamicActionItem(_ item: AnswerView.Item) -> Bool {
        guard case .block(let block) = item else { return false }
        switch block {
        case .questions, .items, .settings: return true
        default: return false
        }
    }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.designCatalog) private var catalog
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    @State private var zoomScope = UUID()
    /// Life worked on it while it was on the screen: its answer arrives, part after part.
    @State private var wasLive = false
    /// Its words streamed in on screen: the settled answer takes their place without arriving again.
    @State private var wasStreamed = false
    /// Why the sign-in step he tapped didn't open on his computer.
    @State private var stepFailure: String?
    /// Handed work kinds currently being stopped from this entry's under-way rows.
    @State private var undoingHanded: Set<ThreadWireEntry.Handed.Kind> = []
    /// Why stopping one handed work kind failed.
    @State private var handedFailure: [ThreadWireEntry.Handed.Kind: String] = [:]

    private var handedItems: [ThreadWireEntry.Handed] { (entry.handed ?? []).filter { $0.presentation != nil } }
    private var hasRunningHanded: Bool {
        handedItems.contains { ($0.matter != nil && $0.presentation == .underWay) || $0.waitUntil != nil }
    }
    private var handedRows: some View {
        ForEach(Array(handedItems.enumerated()), id: \.offset) { offset, work in handedRow(work, offset: offset) }
    }

    @ViewBuilder
    private func handedRow(_ work: ThreadWireEntry.Handed, offset: Int) -> some View {
        if let presentation = work.presentation(at: reachability.now()) {
            let isUndoing = undoingHanded.contains(work.kind)
            let canUndo = presentation == .underWay && entry.entry != nil && work.kind != .unknown
            if work.matter == nil, presentation == .underWay || presentation == .assigned {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                        StepsLine(verb: work.title, what: "", stage: .thinking)
                        if canUndo {
                            Button(isUndoing ? UICopy.undoing : GlanceCopy.undo) { stopHanded(work) }
                                .buttonStyle(.pill(.quiet, size: .compact, isBusy: isUndoing, isCompactWidth: true))
                                .disabled(isUndoing)
                                .layoutPriority(1)
                        }
                    }
                    if let failure = handedFailure[work.kind] {
                        SettingsFailure(text: failure)
                    }
                }
                .appears(Motion.fade)
            } else {
                let style: (state: ItemState, line: String?) =
                    switch presentation {
                    case .underWay: (.underWay(progress: line(of: work).0, estimate: line(of: work).1), nil)
                    case .assigned: (.queued, "Starting soon")
                    case .waiting(let label): (.queued, label)
                    case .waitingOnSomeone(let label): (.waitingOnSomeone, label)
                    case .settled(let label): (.settled, label)
                    case .stopped(let outcome): (.undone(outcome), nil)
                    case .status(let label): (.needsYou, label)
                    }
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    ThreadItemRow(
                        title: work.title, state: style.state, icon: icon(of: work),
                        face: work.provider.map { .provider($0) }, line: style.line,
                        canFold: false, isInteractive: work.matter != nil,
                        trailingAction: canUndo
                            ? (isUndoing ? UICopy.undoing : GlanceCopy.undo, isUndoing, { stopHanded(work) }) : nil,
                        flashesOnChange: false, toggle: { open(work, from: offset) }, detail: { EmptyView() }
                    ).pageZoomSource(zoomID(zoomScope, "\(offset)"))
                    if let failure = handedFailure[work.kind] {
                        SettingsFailure(text: failure)
                    }
                }
            }
        }
    }

    private func stopHanded(_ work: ThreadWireEntry.Handed) {
        guard !undoingHanded.contains(work.kind) else { return }
        undoingHanded.insert(work.kind)
        handedFailure.removeValue(forKey: work.kind)
        Task {
            let why = await thread.stopHanded(entry.id, kind: work.kind)
            undoingHanded.remove(work.kind)
            if let why { handedFailure[work.kind] = why }
        }
    }

    private func line(of work: ThreadWireEntry.Handed) -> (Double, String?) {
        guard let ms = work.estimateMs, let since = work.since else { return (0, nil) }
        let left = Double(ms) / 1000 - reachability.now().timeIntervalSince(since)
        let minutes = Int((max(left, Metrics.handedLeastSeconds) / 60).rounded(.up))
        let progress = min(max(1 - left / (Double(ms) / 1000), 0), Metrics.handedPieMost)
        return (progress, progress < 0.1 ? "About \(minutes) min" : "About \(minutes) min left")
    }

    private func open(_ work: ThreadWireEntry.Handed, from offset: Int) {
        guard let matter = work.matter else { return }
        door?.open(
            .matter(
                MatterPresentation(
                    matterId: matter, title: nil, origin: reachability.pairedOrigin?.absoluteString,
                    client: reachability.pairedClientID, pairing: cards.pairing)),
            zoom: .from(zoomID(zoomScope, "\(offset)")))
    }

    private func icon(of work: ThreadWireEntry.Handed) -> Glyph.Mark {
        switch work.kind {
        case .booking: .calendar
        case .lookup, .research: .pin
        case .reply, .redraft: .bubble
        case .other, .project, .unknown: .doc
        }
    }

    /// Maps live-streaming parts or settled answer parts into one stable `AnswerView.Item` sequence so visuals keep
    /// their exact SwiftUI identity (and `WKWebView` instance) from `block_loading` through settlement.
    private func answerItems(live: LiveAnswer?) -> [AnswerView.Item] {
        if let live {
            return live.parts.enumerated().compactMap { offset, part in
                let isCurrentGeneration = offset >= live.currentGenerationStart
                switch part {
                case .words(let text):
                    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    // Words something follows are finished: drawn as they settle, so what is under them never moves again.
                    return trimmed.isEmpty
                        ? nil : .markdown(trimmed, isLive: offset == live.parts.count - 1)
                case .visualLoading(let partialHTML):
                    return .visual(.loading(partialHTML: partialHTML), isCurrentGeneration: isCurrentGeneration)
                case .block(.visual(let visual)):
                    return .visual(.ready(visual), isCurrentGeneration: isCurrentGeneration)
                case .block(let block):
                    return .block(block)
                }
            }
        }
        if entry.answer != nil {
            return thread.parts(of: entry).map(AnswerView.Item.from)
        }
        return []
    }

    var body: some View {
        // Read here, not by the thread: `live` changes only as an ask starts or ends, and a streamed word changes this
        // entry's own `LiveAnswer`, so it redraws this turn alone.
        let live = thread.live[entry.id]
        // A ring he answered or stopped, or one set again, folds into its row, its words with it.
        let isFolded = entry.reminder.map { [.done, .later, .stopped, .set].contains($0.state) } == true
        let items = isFolded ? [] : answerItems(live: live)
        let direct = live == nil ? entry.peerDirect.map(DirectAnswer.init) : nil
        // His next message took over, so nothing more is written here. `live` first: a settled row never follows the activity.
        let isPassed = live.map { !$0.parts.contains(where: \.isVisual) && thread.activityID != entry.id } ?? false
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if live == nil, let receipt = entry.memoryReceipt, !receipt.isEmpty {
                WriteReceiptRow(receipt: receipt)
            }
            if let direct {
                DirectAnswerRow(answer: direct, at: entry.at)
            } else if live == nil, let hostUpdate = entry.hostUpdate {
                HostUpdateThreadRow(target: hostUpdate.target)
            } else if !items.isEmpty {
                // Separate trailing interactive blocks (questions / yes-no buttons / item cards / settings) so Copy,
                // Reply, and Share always sit directly under the prose answer, with breathing room above dynamic UI.
                let splitIndex = items.lastIndex(where: { !Self.isDynamicActionItem($0) }).map { $0 + 1 } ?? 0
                let contentItems = Array(items.prefix(splitIndex))
                let dynamicItems = Array(items.dropFirst(splitIndex))
                if !contentItems.isEmpty {
                    AnswerWithActions(
                        entry: entry, isSettled: live == nil,
                        keepsRoom: isPassed,
                        parts: live == nil ? thread.parts(of: entry) : isPassed ? [.markdown("")] : []
                    ) {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                            AnswerView(
                                items: contentItems,
                                actions: live == nil ? actions : BlockActions(),
                                arrives: live == nil && wasLive && !wasStreamed,
                                allowsVisual: true
                            )
                            // A long press selects his words in place; his reaction is in the selection's menu.
                            .selectionMenu { _ in
                                guard live == nil else { return [] }
                                return [
                                    UIMenu(
                                        title: "React", options: .displayInline,
                                        children: Self.reactions.map { e in
                                            UIAction(title: e) { _ in react(e) }
                                        })
                                ]
                            }
                            if live == nil, entry.voiceExchange != nil {
                                VoiceExchangeLine()
                            }
                        }
                    }
                }
                if !dynamicItems.isEmpty {
                    AnswerView(
                        items: dynamicItems,
                        actions: live == nil ? actions : BlockActions(),
                        arrives: live == nil && wasLive && !wasStreamed,
                        allowsVisual: true
                    )
                    .padding(.top, contentItems.isEmpty ? 0 : Metrics.Spacing.s)
                }
            }
            if isStopping {
                StepsLine(verb: "Stopping…").appears(Motion.fade)
            } else if let live {
                let hidesWorking = suppressesWorkingLine && !live.hasStreamedContent
                let showsThinking = thread.activityID == entry.id && !live.isVisualLoading && !hidesWorking
                let showsConnectionIssue = (live.stage == .reconnecting || live.stage == .offline) && !hidesWorking
                if showsThinking {
                    WorkingLine(
                        entry: entry, thread: thread,
                        line: StepsLine(
                            verb: live.step?.verb ?? (entry.pressId == nil ? nil : PressCopy.processing),
                            what: live.step?.what ?? "",
                            stage: entry.pressId != nil && live.stage == .sending ? .thinking : live.stage,
                            isCompacting: thread.isCompacting)
                    )
                    .comesAfter(words: live.words.reduce(0) { $0 + $1.utf8.count })
                    .appears(Motion.fade)
                }
                InlineFaceIDRow(live: live)
                if showsConnectionIssue && !showsThinking {
                    StepsLine(verb: live.step?.verb, what: live.step?.what ?? "", stage: live.stage)
                        .appears(Motion.fade)
                }
            } else {
                if entry.answer != nil {
                    if let reminder = entry.reminder, isFolded || reminder.state == .waiting {
                        ReminderRows(reminders: [reminder], thread: thread, isAlone: true)
                    }
                    if let reminders = entry.reminders, !reminders.isEmpty {
                        ReminderRows(reminders: reminders, thread: thread, isLatest: isLatest)
                    }
                    if let mine = entry.ownerReaction.flatMap(Reaction.init(rawValue:)) { ReactionMark(reaction: mine) }
                } else if entry.phase == .failed {
                    let isCalmDismissal =
                        entry.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        && HeyLifePresentation.isCalmWakeDismissal(entry.failure)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        if isCalmDismissal {
                            HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                                Glyph(.info, size: 14)
                                    .foregroundStyle(Palette.muted)
                                Text(entry.failure)
                                    .font(.line)
                                    .foregroundStyle(Palette.muted)
                            }
                            .padding(.horizontal, Metrics.Spacing.m)
                            .padding(.vertical, Metrics.Spacing.s)
                            .background(
                                Palette.fg.opacity(Metrics.Opacity.well), in: .rect(cornerRadius: Metrics.Radius.block))
                        } else if OwnerVoiceRecovery.isNoVoiceProfileMessage(entry.failure) {
                            Text(entry.failure)
                                .font(.threadSecondary)
                                .foregroundStyle(Palette.fg)
                        } else if isVoiceConfirmed {
                            Text(OwnerVoiceRecovery.refusalMessage)
                                .font(.threadSecondary)
                                .foregroundStyle(Palette.fg)
                            OwnerVoiceAddedLine(
                                topPadding: Metrics.Spacing.m,
                                accessibilityPrefix: "ownerVoice.refusal"
                            )
                        } else if let voiceCandidate {
                            Text(OwnerVoiceRecovery.refusalMessage)
                                .font(.threadSecondary)
                                .foregroundStyle(Palette.fg)
                            OwnerVoiceConfirmControl(
                                candidate: voiceCandidate,
                                actionLabel: OwnerVoiceRecovery.actionLabel,
                                topPadding: Metrics.Spacing.m,
                                accessibilityPrefix: "ownerVoice.refusal",
                                confirmAction: { [thread, id = entry.id] clip in
                                    try await thread.confirmVoice(id, start: clip.start, end: clip.end)
                                },
                                onConfirmFinished: onVoiceConfirmFinished
                            )
                        } else if entry.spoken?.turn != nil {
                            Text(OwnerVoiceRecovery.refusalMessage)
                                .font(.threadSecondary)
                                .foregroundStyle(Palette.fg)
                        } else {
                            let canRetry =
                                isLatestAsk && !entry.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                && entry.canAskAgain && entry.failureAction == nil
                            AnswerFailureWell(
                                message: entry.failure,
                                retry: canRetry
                                    ? {
                                        life.reportUiFailure("ask_life", action: "retry")
                                        let screen = cards.threadScreen()
                                        // A tap asked again stays a tap; a recording has no other way back.
                                        if entry.spoken == nil {
                                            thread.askAgain(entry.id, screen: screen)
                                        } else {
                                            _ = thread.ask(entry.words, screen: screen)
                                        }
                                    } : nil,
                                onShown: canRetry ? { life.reportUiFailure("ask_life", action: "shown") } : nil
                            )
                        }
                    }
                    if isLatestAsk, entry.isInterrupted {
                        Button {
                            thread.continueAsk(entry.id, screen: cards.threadScreen())
                        } label: {
                            TintPill(title: "Continue")
                        }
                        .buttonStyle(.plain).frame(minHeight: Metrics.tapTarget)
                    } else if let action = entry.failureAction, let label = failureActionLabel(action) {
                        Button {
                            runFailureAction(action)
                        } label: {
                            TintPill(title: label)
                        }
                        .buttonStyle(.plain).frame(minHeight: Metrics.tapTarget)
                        .disabled(action != .openAgentsSettings && reachability.isOutOfReach)
                        SettingsFailure(text: stepFailure)
                    }
                    if isLatestAsk, !isCalmDismissal, !isVoiceConfirmed, voiceCandidate == nil,
                        entry.spoken?.turn == nil, !entry.isInterrupted,
                        ![.questionClosed, .wakeAlreadyAsked, .wakeDismissed].contains(entry.code)
                    {
                        ThreadProviderDiagnosisRow(
                            entry: entry,
                            settings: settings?.value,
                            integrations: life.integrations.value,
                            isOutOfReach: reachability.isOutOfReach
                        )
                    }
                } else if entry.phase == .stopped {
                    Text(GlanceCopy.stopped).font(.threadCaption).foregroundStyle(Palette.muted)
                } else if thread.activityID == entry.id, !suppressesWorkingLine {
                    WorkingLine(
                        entry: entry, thread: thread,
                        line: StepsLine(
                            verb: entry.progress?.verb ?? (entry.pressId == nil ? nil : PressCopy.processing),
                            what: entry.progress?.what ?? "", stage: .thinking,
                            isCompacting: thread.isCompacting)
                    )
                    .appears(Motion.fade)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                if hasRunningHanded {
                    TimelineView(.everyMinute) { _ in handedRows }
                } else if !handedItems.isEmpty {
                    handedRows
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: live != nil || thread.activityID == entry.id, initial: true) { _, active in
            if active { wasLive = true }
        }
        .onChange(of: live?.hasStreamedContent == true, initial: true) { _, hasStreamed in
            if hasStreamed { wasStreamed = true }
        }
        .onChange(of: live == nil && entry.answer != nil && isLatestAsk, initial: true) { _, answered in
            if answered { life.clearUiFailure("ask_life") }
        }
    }
    private func react(_ reaction: String) { Task { await thread.react(entry.id, with: reaction) } }

    /// The sign-in this phone can do for a failed answer: only while the computer says no account is in.
    private var signIn: MacStep? {
        settings?.value?.macStep("agents").flatMap { $0.signsInHere ? $0 : nil }
    }

    private func failureActionLabel(_ action: MainSessionFailureAction) -> String? {
        if action == .signInOnComputer, signIn != nil { return "Sign in" }
        return switch action {
        case .openAgentsSettings: "Settings › AI usage"
        case .openAIAccounts: "AI accounts on your computer"
        case .signInOnComputer: "Sign in on your computer"
        case .unknown: nil
        }
    }

    private func runFailureAction(_ action: MainSessionFailureAction) {
        if action == .openAIAccounts || action == .signInOnComputer, let signIn, let door {
            door.open(.setupStep(signIn.signInOpening), zoom: .system)
            return
        }
        switch action {
        case .openAgentsSettings:
            door?.openSettings(.area(.aiUsage), zoom: .system)
        case .openAIAccounts, .signInOnComputer:
            stepFailure = nil
            Task {
                stepFailure = await settingsActions.openMacSetupStep("agents").map {
                    "It didn’t open on your computer. \($0)"
                }
            }
        case .unknown:
            break
        }
    }

}

/// Quiet muted line under an answer the live voice gave without asking Life.
private struct VoiceExchangeLine: View {
    var body: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            Glyph(.wave, size: 12)
                .accessibilityHidden(true)
            Text("Answered by the voice")
        }
        .font(.meta)
        .foregroundStyle(Palette.muted)
        .accessibilityElement(children: .combine)
    }
}

/// An agent's late reply: his ask as a quiet line (it takes him back to it), then the reply.
private struct LateReplyView: View {
    let late: ThreadEntry
    /// The ask it answers; nil when it is older than what this phone holds.
    let origin: ThreadEntry?
    let actions: BlockActions
    let goBack: (UUID) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if let origin {
                Button {
                    goBack(origin.id)
                } label: {
                    Text(origin.words).font(.threadSecondary).foregroundStyle(Palette.muted).lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
                .buttonStyle(.plain)
            }
            if let text = late.answer {
                let parts = AnswerPart.parts(of: text)
                AnswerWithActions(entry: late, parts: parts) {
                    AnswerView(parts: parts, actions: actions, allowsVisual: true)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A queued ask waiting for the active turn to finish: faded owner bubble with inline Send now, Edit and Cancel.
private struct QueuedAskRow: View {
    let queued: LifeThread.QueuedAsk
    let sendNow: () -> Void
    let edit: () -> Void
    let cancel: () -> Void

    var body: some View {
        VStack(alignment: .trailing, spacing: Metrics.Spacing.xs) {
            ThreadTurnQuestion(words: queued.words, files: queued.files)
                .opacity(Metrics.Opacity.dim)
            HStack(spacing: Metrics.Spacing.m) {
                Text("Queued")
                    .font(.meta)
                    .foregroundStyle(Palette.muted)
                Button(action: sendNow) {
                    HStack(spacing: Metrics.Spacing.xs) {
                        Glyph(.send, size: 12)
                        Text("Send now")
                    }
                    .font(.meta)
                    .foregroundStyle(Palette.fg)
                }
                .buttonStyle(.plain)
                Button(action: edit) {
                    HStack(spacing: Metrics.Spacing.xs) {
                        Glyph(.pencil, size: 12)
                        Text("Edit")
                    }
                    .font(.meta)
                    .foregroundStyle(Palette.muted)
                }
                .buttonStyle(.plain)
                Button(action: cancel) {
                    Glyph(.close, size: 13)
                        .foregroundStyle(Palette.muted)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Cancel queued message")
            }
            .padding(.trailing, Metrics.Spacing.xs)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

/// Resume control under a paused pendant press, shown only on the phone holding the pendant.
/// Uses the existing `capture.resume()`, gives way to "Recording again" once recording, and shows the existing
/// failure reason if resume fails.
private struct PausedPressResumeControl: View {
    let capture: CaptureStore
    @State private var sawPaused = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var resumeFailure: RecordingFailure? {
        if case .failed(let failure, _) = capture.status.recording, failure.intent == .resume { return failure }
        return nil
    }

    private var isPaused: Bool {
        if case .paused = capture.status.recording { return true }
        return false
    }

    private var isResuming: Bool {
        if case .resumeRequested = capture.status.recording { return true }
        return false
    }

    private var isRecording: Bool {
        if case .recording = capture.status.recording { return true }
        return false
    }

    private func resume() {
        sawPaused = true
        Task { await capture.resume() }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if isPaused || isResuming || resumeFailure != nil {
                ActionPill(
                    isCompact: true,
                    title: PressCopy.resumeRecording,
                    isFilled: true,
                    isBusy: isResuming
                ) {
                    resume()
                }
                .frame(minHeight: Metrics.tapTarget)
                if let failure = resumeFailure {
                    SettingsFailure(
                        text: CaptureCondition.recordingControlFailed(failure).means(for: CaptureStore.pairedKind))
                }
            } else if isRecording, sawPaused {
                HStack(spacing: Metrics.Spacing.xs) {
                    Glyph(.tick, size: 14)
                        .foregroundStyle(Palette.ok)
                    Text(PressCopy.recordingAgain)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .onAppear {
            if isPaused || isResuming || resumeFailure != nil { sawPaused = true }
        }
        .onChange(of: capture.status.recording) { _, state in
            if case .paused = state { sawPaused = true }
        }
        .animation(reduceMotion ? Motion.yields : Motion.standard, value: capture.status.recording)
    }
}
