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
    var sentBubbleID: UUID? {
        guard case .sent(let id) = thread.scroll.jump?.target else { return nil }
        return id
    }
    @State private var sentLaunch = SentBubbleLaunch()
    @State private var answerRoom = AnswerRoomViewport()
    @ScaledMetric(relativeTo: .body) var sentEndInset = Metrics.sentEndInset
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
    @Environment(\.designCatalog) var catalog
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.readingWidth) private var readingWidth
    @Environment(\.calendar) var calendar
    @Environment(\.dynamicTypeSize) var dynamicTypeSize
    @Environment(\.scenePhase) var scenePhase
    @Environment(\.isTopLayer) var isTopLayer
    /// Since when he sees the thread, and the unread line whose start is on the screen.
    @State private var inFrontSince: Date?
    @State private var unreadOnScreen: UUID?
    @Environment(LifeStore.self) var life
    @Environment(ThreadRequests.self) var cards
    @Environment(SyncStore.self) var sync
    @Environment(CaptureStore.self) var capture
    @Environment(OnboardingStore.self) var onboarding
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.fillAsk) var fillAsk

    /// A quick answer is sent as his words.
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
    func turnView(
        _ turn: ThreadTimeline.Turn, at index: Int, in timeline: ThreadTimeline, isLatest: Bool, isLatestAsk: Bool,
        isNew: Bool, isLastOwnerBubble: Bool, onUnreadAnswerStart: ((CGFloat) -> Void)?,
        suppressesWorkingLine: Bool, hasResponse: Bool
    ) -> some View {
        let entry = turn.entry
        let actions = blockActions(
            of: turn, at: index, in: timeline, isLatest: isLatest,
            keepAboveField: { keepAboveField($0, place: place, position: $position) })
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
                    voiceCandidate: candidate(for: entry, voiceCandidates: voiceCandidates),
                    isVoiceConfirmed: isVoiceConfirmed(for: entry, confirmedVoiceTurns: confirmedVoiceTurns),
                    onVoiceConfirmFinished: { outcome in
                        finishVoiceConfirm(
                            for: entry, outcome: outcome, voiceCandidates: voiceCandidates,
                            confirmedVoiceTurns: $confirmedVoiceTurns)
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
    @ViewBuilder var empty: some View {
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
                                    followUnread(
                                        unread, firstDrawn: first, place: place, unreadOnScreen: $unreadOnScreen)
                                } : nil,
                            previousHadResponse: prevHasResponse,
                            standaloneVolume: standaloneVolume,
                            confirmedVoiceTurns: confirmedVoiceTurns
                        )
                        .id(item.turnID)
                        .onGeometryChange(for: CGRect.self) {
                            $0.frame(in: .named(Self.space))
                        } action: { frame in
                            place.placed(item.turnID, at: frame)
                            if item.turnID == unread?.first {
                                followUnread(unread, firstDrawn: first, place: place, unreadOnScreen: $unreadOnScreen)
                            }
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
                keepAboveField(place.question, place: place, position: $position)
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
            followUnread(unread, firstDrawn: first, place: place, unreadOnScreen: $unreadOnScreen)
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
            followUnread(unread, firstDrawn: first, place: place, unreadOnScreen: $unreadOnScreen)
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
                scrollToSentBottom(
                    id, token: jump.token, place: place, sentLaunch: sentLaunch, position: $position)
            case .entry(let entry), .unread(let entry):
                let id = timeline.turnID(of: entry)
                if let target = lines[..<first].firstIndex(where: { $0.turnID == id }) {
                    firstDrawnTurn = lines[max(0, target - Self.drawnTurns)].turnID
                }
                jumpToEntry(
                    id, anchor: jump.target == .unread(entry) ? .top : .center, token: jump.token,
                    scrollState: $scrollState, position: $position)
            case .hold:
                break
            }
        }
        // Felt only with the thread in front of him.
        .haptic(.impact(weight: .light), trigger: thread.answersBegun) { _, _ in thread.isOnMainThread }
        .haptic(.error, trigger: thread.asksFailed) { _, _ in thread.isOnMainThread }
        .task(id: voiceCandidateBatchID(confirmedVoiceTurns: confirmedVoiceTurns)) {
            resolveRefusedVoiceCandidates(
                voiceCandidates: voiceCandidates, confirmedVoiceTurns: confirmedVoiceTurns)
        }
        .onAppear {
            cards.readRowsInView = { [place, thread] in place.inView.map { ($0, thread.entry(id: $0)) } }
            resolveRefusedVoiceCandidates(
                voiceCandidates: voiceCandidates, confirmedVoiceTurns: confirmedVoiceTurns)
        }
        .task(id: thread.nextRedraw(calendar: calendar)) {
            await waitForRingEnd()
        }
        .task(id: visualMeasure(columnWidth: columnWidth)) {
            await measureVisuals(columnWidth: columnWidth)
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

    static func writeReceiptRow(_ receipt: MemoryReceipt) -> some View {
        WriteReceiptRow(receipt: receipt)
    }
}
