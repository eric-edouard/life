import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// The opening screen and the conversation in one continuous chat-first scroll view: the lines `ThreadTimeline` works
/// out, drawn in order.
struct ThreadView: View {
    let thread: LifeThread
    @Binding var isInterviewShown: Bool
    @State private var position = ScrollPosition()
    /// The height a turn shows in, without the keyboard: the keyboard opening never re-aims a long answer.
    @State private var viewport: CGFloat = 0
    @State private var isKeyboardShown = false
    @State private var measured: TargetFrame?
    @State private var partFrames: [OpeningPart: ThreadScroll.Frame] = [:]
    @State private var partHeaderHeights: [OpeningPart: CGFloat] = [:]
    @State private var threadTopY: CGFloat = 0
    @Environment(\.designCatalog) private var catalog
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.calendar) private var calendar
    @Environment(\.scenePhase) private var scenePhase
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(Toasts.self) private var toasts: Toasts?

    /// Top inset applied outside the scroll viewport so floating toasts (`ToastHost`) stay clear of "Hi", rows, and
    /// pinned section headers both at rest and when tapped open (SHARED-RULES §5, Group 1 Home).
    private var toastClearance: CGFloat {
        toasts?.clearance(above: threadTopY) ?? Metrics.Spacing.zero
    }

    private var opening: OpeningScreen { thread.opening }
    /// A quick answer is sent as his words.
    private var actions: BlockActions {
        BlockActions(say: { words in
            let screen = life.cards.threadScreen(onTop: door?.askPages ?? [])
            return thread.ask(words, screen: screen) != nil
        })
    }

    private static var greeting: String { "greeting" }
    nonisolated private struct TargetFrame: Equatable, Sendable {
        let target: ThreadScroll.Target
        let frame: ThreadScroll.Frame
    }

    /// The greeting, optional post-pair setup, and each part as Life says it: its line, its first asks, and "Show N
    /// more" for the rest. Expanded parts pin their heading + "Show less" while scrolled (Group 1 Home).
    @ViewBuilder private var openingRows: some View {
        openingGreeting
        OwnerVoiceInvitation()
        if onboarding.record.isBegun {
            OnboardingView(
                isCompactByDefault: !thread.entries.isEmpty || !onboarding.record.answered.isEmpty,
                sittingAt: opening.at,
                isInterviewShown: $isInterviewShown
            )
        }
        ForEach(opening.parts, id: \.part) { part in
            let isExpanded = opening.showsPinnedShowLess(for: part)
            let visible = opening.visibleRows(for: part)
            // Keep one stable Section per part with a constant-height header and update expansion without
            // `withAnimation` so `LazyVStack` never cross-fades newly revealed rows over sections sliding down below;
            // existing rows stay stationary and new rows appear cleanly beneath them in one layout pass.
            Section {
                CardList(
                    rows: visible,
                    sections: part.part == .done ? doneSubsections(of: visible) : nil,
                    more: opening.nextPageCount(for: part),
                    moreLeft: opening.remainingCount(for: part),
                    showMore: { thread.showMore(part.part) }
                )
                .onGeometryChange(for: CGRect.self) {
                    $0.frame(in: .named("threadContent"))
                } action: { rect in
                    let height = partHeaderHeights[part.part] ?? Metrics.tapTarget
                    let top = max(0, rect.minY - height - catalog.number("thread.itemGap"))
                    partFrames[part.part] = ThreadScroll.Frame(top: top, height: height)
                }
            } header: {
                HStack(spacing: Metrics.Spacing.s) {
                    Text(part.says)
                        .font(.threadBody)
                        .fontWeight(.semibold)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: Metrics.Spacing.s)
                    if isExpanded {
                        Button {
                            thread.showLess(part.part)
                        } label: {
                            TintPill(title: PhoneCopy.showLess)
                        }
                        .buttonStyle(.plain)
                        .frame(minHeight: Metrics.tapTarget)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
                // The page's colour reaches on into the gap below, fading out, so a row sliding under the pinned header
                // never meets its words; at rest it covers only that empty gap.
                .background(alignment: .top) {
                    let gap = catalog.number("thread.itemGap")
                    VStack(spacing: Metrics.Spacing.zero) {
                        Palette.bg
                        LinearGradient(
                            colors: [Palette.bg, Palette.bg.opacity(0)], startPoint: .top, endPoint: .bottom
                        )
                        .frame(height: gap)
                    }
                    .padding(.bottom, -gap)
                    // Never takes a tap meant for the row sliding under it.
                    .allowsHitTesting(false)
                }
                // Above the rows: a row the lazy stack materializes mid-scroll is otherwise drawn over the pinned header.
                .zIndex(1)
                .onGeometryChange(for: CGFloat.self) {
                    $0.size.height
                } action: { height in
                    partHeaderHeights[part.part] = height
                }
            }
        }
    }

    @ViewBuilder private var openingGreeting: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text(opening.greeting ?? "Hi")
                .font(.greeting)
                .foregroundStyle(Palette.fg)
                .accessibilityAddTraits(.isHeader)
            if let subtitle = opening.greetingSubtitle, !subtitle.isEmpty {
                Text(subtitle)
                    .font(.threadBody)
                    .foregroundStyle(Palette.fg.opacity(Metrics.Opacity.notSent))
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .id(Self.greeting)
        .padding(.top, Metrics.Spacing.xs)
    }

    /// Splits "Done, or still on?" rows into "Looks done" (`group == .ending`) and "Still open"
    /// (remaining open steps) in both folded and expanded states, matching the server's order (`life-thread.ts`).
    private func doneSubsections(of rows: [CardRow]) -> [CardList.Subsection]? {
        let groups = OpeningScreen.doneGroups(of: rows) {
            life.cards.ask($0)?.requestForOwner?.group == .ending
        }
        guard !groups.isEmpty else { return nil }
        return groups.map { group in
            CardList.Subsection(
                title: group.kind == .looksDone ? PhoneCopy.looksDone : PhoneCopy.stillOpen,
                rows: group.rows
            )
        }
    }

    private func target(latest: UUID?) -> ThreadScroll.Target {
        if let oneShot = thread.scroll.oneShot { return .focus(oneShot.id) }
        if let answer = thread.scroll.answerID(latest: latest) { return .follow(answer) }
        return thread.scroll.target
    }

    private func frame(for target: ThreadScroll.Target) -> ThreadScroll.Frame? {
        if measured?.target == target { return measured?.frame }
        if case .focus(let id) = target, let part = OpeningScreen.openingPart(fromScrollTarget: id) {
            return partFrames[part]
        }
        return nil
    }

    private func move(latest: UUID?) -> ThreadScroll.Move? {
        let target = target(latest: latest)
        return thread.scroll.move(latest: latest, frame: frame(for: target), viewport: viewport)
    }

    /// The one coordinate space for explicit moves; keyboard and bar insets remain SwiftUI's.
    private func measure<V: View>(_ view: V, at id: ThreadScroll.Target, target: ThreadScroll.Target) -> some View {
        view.onGeometryChange(for: TargetFrame?.self) {
            guard id == target else { return nil }
            let rect = $0.frame(in: .named("threadContent"))
            return TargetFrame(target: id, frame: .init(top: rect.minY, height: rect.height))
        } action: { frame in
            if let frame { measured = frame }
        }
    }

    /// A quiet line: a day, or an earlier greeting's time.
    private func mark(_ mark: ThreadTimeline.Mark) -> some View {
        let words =
            switch mark {
            case .day(let at, let zone): dayName(at, zone: zone)
            case .clock(let at): at.clock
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
        _ line: ThreadTimeline.Line, of timeline: ThreadTimeline, target: ThreadScroll.Target
    ) -> some View {
        switch line {
        case .showEarlier:
            Button {
                thread.showEarlier(of: timeline.dates, calendar: calendar)
                if let top = timeline.firstShown { thread.scroll.go(.row(top)) }
            } label: {
                TintPill(title: "Show earlier")
            }
            .buttonStyle(.plain).frame(maxWidth: .infinity).frame(minHeight: Metrics.tapTarget)
        case .mark(let m): mark(m)
        case .opening: openingRows
        case .brought(let rows): CardList(rows: rows, isBrought: true)
        case .turn(let turn, let day, let isDayApart, let isApart):
            Group {
                if let day { mark(day).padding(.top, isDayApart ? Metrics.Spacing.s : Metrics.Spacing.zero) }
                turnView(turn, isLatest: turn.id == timeline.latest, target: target)
            }
            .padding(
                .top,
                isApart ? catalog.number("thread.turnGap") - catalog.number("thread.itemGap") : Metrics.Spacing.zero)
        }
    }

    /// His ask's bubble (none on a late reply or a tapped quick edit), then what Life does and says. Only the latest
    /// turn's questions can be answered: an earlier one's are stale once he has said more.
    private func turnView(_ turn: ThreadTimeline.Turn, isLatest: Bool, target: ThreadScroll.Target) -> some View {
        let entry = turn.entry
        let actions = isLatest ? actions : BlockActions()
        return measure(
            VStack(alignment: .leading, spacing: catalog.number("thread.speakerGap")) {
                if turn.hasQuestion {
                    ThreadTurnQuestion(
                        words: entry.words, files: entry.files ?? [],
                        state: entry.phase == .waiting
                            ? .waiting : entry.phase == .failed && !entry.isInterrupted ? .failed : .sent,
                        reaction: entry.lifeReaction.flatMap(Reaction.init(rawValue:))
                    ) { thread.askAgain(entry.id, screen: life.cards.threadScreen(onTop: door?.askPages ?? [])) }
                    .id(entry.id)
                    .transition(.identity)
                }
                measure(
                    Group {
                        if let origin = turn.origin {
                            LateReplyView(late: entry, origin: origin, actions: actions) {
                                thread.reveal(origin.at, calendar: calendar)
                                thread.scroll.go(.row(origin.id))
                            }
                        } else if let response = turn.response {
                            EntryView(entry: response, thread: thread, isLatest: isLatest, actions: actions)
                                .id(response.id.uuidString)
                        }
                    }, at: .follow(turn.id), target: target)
            }, at: .row(turn.id), target: target)
    }

    var body: some View {
        threaded(thread.timeline(calendar: calendar))
            .timesFirstRender("thread", ready: life.cards.read.value != nil, rows: thread.entries.count)
            // First launch, or back after five minutes away (relaunch included), opens clean; back sooner, the sitting
            // continues (scrolled to the latest on relaunch). Record leaving on active -> inactive too so a force close
            // straight from the app switcher keeps its time, without overwriting an earlier leave when returning.
            .onChange(of: scenePhase, initial: true) { old, phase in
                if old != phase, phase == .background || (old == .active && phase == .inactive) {
                    thread.left()
                }
                guard phase == .active else { return }
                let isClean = thread.came()
                if let read = life.cards.read.value {
                    let at = isClean ? life.now() : max(life.now(), thread.entries.last?.at ?? .distantPast)
                    thread.takeOpening(read, at: at)
                }
                if isClean, !thread.hasPendingExchangeReveal, !thread.hasPendingSpokenWake {
                    thread.scroll.go(.follow(nil))
                    position.scrollTo(edge: .top)
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.willTerminateNotification)) { _ in
                if scenePhase == .active { thread.left() }
            }
            // A new ask lands at the bottom: after every row already there.
            .onChange(of: life.cards.read.value) {
                guard let read = life.cards.read.value else { return }
                thread.takeOpening(read, at: max(life.now(), thread.entries.last?.at ?? .distantPast))
            }
    }

    private func threaded(_ timeline: ThreadTimeline) -> some View {
        let target = target(latest: timeline.latest)
        let move = move(latest: timeline.latest)
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: catalog.number("thread.itemGap"), pinnedViews: [.sectionHeaders]) {
                ForEach(timeline.lines) { line($0, of: timeline, target: target) }
                if let wake = thread.pendingSpokenWake {
                    VStack(alignment: .leading, spacing: catalog.number("thread.speakerGap")) {
                        ThreadTurnQuestion(words: "Hey Life…", state: .waiting)
                        HStack(spacing: Metrics.Spacing.xs) {
                            ProgressView().controlSize(.mini).tint(Palette.muted)
                            Text("Listening…").font(.threadCaption).foregroundStyle(Palette.muted)
                        }
                    }
                    .id(wake.id)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                }
                Notices()
            }
            .frame(maxWidth: Metrics.cardReadingWidth, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.leading, catalog.number("thread.gutter"))
            .padding(.trailing, hasTrailingSideBar ? Metrics.Spacing.xs : catalog.number("thread.gutter"))
            .padding(.vertical, catalog.number("thread.gutter"))
            .contentShape(.rect)
            // A tap beside the turns puts the keyboard away (the field's focus follows).
            .onTapGesture {
                UIApplication.shared.sendAction(
                    #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
            .coordinateSpace(name: "threadContent")
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .scrollBounceBehavior(.always, axes: .vertical)
        .defaultScrollAnchor(
            timeline.isOpeningOnly && !thread.hasPendingSpokenWake ? .top : .bottom, for: .alignment
        )
        .defaultScrollAnchor(
            !timeline.isOpeningOnly && move?.destination == .bottom ? .bottom : nil, for: .sizeChanges
        )
        .scrollPosition($position)
        .scrollDismissesKeyboard(.interactively)
        .scrollsToBottomWithKeyboard($position)
        .onScrollGeometryChange(for: CGFloat.self) {
            max(0, $0.containerSize.height - $0.contentInsets.top - $0.contentInsets.bottom)
        } action: { _, height in
            if !isKeyboardShown { viewport = height }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            isKeyboardShown = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in
            isKeyboardShown = false
        }
        // The keyboard and the expanded composer can finish resizing after the first scroll.
        // Follow the new ask through that layout pass, until he takes over or the answer grows tall.
        .onScrollGeometryChange(for: CGFloat.self) {
            $0.contentSize.height + $0.contentInsets.bottom - $0.containerSize.height
        } action: { _, _ in
            guard case .follow(.some) = thread.scroll.target, !thread.scroll.paused,
                move?.destination == .bottom, !timeline.isOpeningOnly
            else { return }
            position.scrollTo(edge: .bottom)
        }
        .onScrollPhaseChange { _, phase in
            if phase == .interacting { thread.scroll.paused = true }
        }
        .onChange(of: thread.pendingSpokenWake, initial: true) { _, wake in
            if wake != nil { position.scrollTo(edge: .bottom) }
        }
        .onChange(of: move, initial: true) { previous, move in
            guard let move, let destination = thread.scroll.destination(of: move, after: previous) else { return }
            if timeline.isOpeningOnly, !thread.hasPendingSpokenWake, destination == .bottom {
                position.scrollTo(edge: .top)
                return
            }
            switch destination {
            case .bottom: position.scrollTo(edge: .bottom)
            case .offset(let y): position.scrollTo(y: y)
            }
            thread.scroll.didLand(move)
        }
        .fadesBelowToast(isShown: toastClearance > 0)
        .padding(.top, toastClearance)
        .motion(Motion.toast, value: toastClearance)
        .onGeometryChange(for: CGFloat.self) {
            $0.frame(in: .global).minY
        } action: { topY in
            threadTopY = topY
        }
    }
}

/// What Life does and says for one of his asks.
private struct EntryView: View {
    let entry: ThreadEntry
    let thread: LifeThread
    let isLatest: Bool
    let actions: BlockActions
    private static let reactions = Reaction.rating.map(\.rawValue)
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()
    /// Life worked on it while it was on the screen: its answer arrives, part after part.
    @State private var wasLive = false
    /// Its words streamed in on screen: the settled answer takes their place without arriving again.
    @State private var wasStreamed = false

    private var handedItems: [ThreadWireEntry.Handed] { (entry.handed ?? []).filter { $0.presentation != nil } }
    private var hasRunningHanded: Bool { handedItems.contains { $0.presentation == .underWay } }
    private var handedRows: some View {
        ForEach(Array(handedItems.enumerated()), id: \.offset) { offset, work in handedRow(work, offset: offset) }
    }

    @ViewBuilder
    private func handedRow(_ work: ThreadWireEntry.Handed, offset: Int) -> some View {
        if let presentation = work.presentation {
            let style: (state: ItemState, line: String?) =
                switch presentation {
                case .underWay: (.underWay(progress: line(of: work).0, estimate: line(of: work).1), nil)
                case .waitingOnSomeone(let label): (.waitingOnSomeone, label)
                case .settled(let label): (.settled, label)
                case .status(let label): (.needsYou, label)
                }
            ThreadItemRow(
                title: work.title, state: style.state, icon: icon(of: work), line: style.line,
                canFold: false, isInteractive: work.matter != nil,
                toggle: { open(work, from: offset) }, detail: { EmptyView() }
            ).pageZoomSource(zoomID(zoomScope, "\(offset)"))
        }
    }

    private func line(of work: ThreadWireEntry.Handed) -> (Double, String?) {
        guard let ms = work.estimateMs, let since = work.since else { return (0, nil) }
        let left = Double(ms) / 1000 - life.now().timeIntervalSince(since)
        let minutes = Int((max(left, Metrics.handedLeastSeconds) / 60).rounded(.up))
        let progress = min(max(1 - left / (Double(ms) / 1000), 0), Metrics.handedPieMost)
        return (progress, progress < 0.1 ? "About \(minutes) min" : "About \(minutes) min left")
    }

    private func open(_ work: ThreadWireEntry.Handed, from offset: Int) {
        guard let matter = work.matter else { return }
        door?.open(
            .matter(
                MatterPresentation(
                    matterId: matter, title: nil, origin: life.pairedOrigin?.absoluteString,
                    client: life.pairedClientID, pairing: life.cards.pairing)),
            zoomFrom: zoomID(zoomScope, "\(offset)"))
    }

    private func icon(of work: ThreadWireEntry.Handed) -> Glyph.Mark {
        switch work.kind {
        case .booking: .calendar
        case .lookup, .research: .pin
        case .reply, .redraft: .bubble
        case .other, .project, .unknown: .doc
        }
    }

    var body: some View {
        // Read here, not by the thread: `live` changes only as an ask starts or ends, and a streamed word changes this
        // entry's own `LiveAnswer`, so it redraws this turn alone.
        let live = thread.live[entry.id]
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if let live {
                let words: [String] = live.words.filter { !$0.isEmpty }
                if !words.isEmpty {
                    AnswerView(parts: words.map(AnswerPart.markdown), actions: BlockActions())
                        .disabled(true).allowsHitTesting(false)
                }
                if live.stage == .reconnecting || live.stage == .offline
                    || ((words.isEmpty || live.isPastStep) && thread.activityID == entry.id)
                {
                    StepsLine(verb: live.step?.verb, what: live.step?.what ?? "", stage: live.stage)
                        .appears(Motion.fade)
                }
            } else {
                if let receipt = entry.memoryReceipt, !receipt.isEmpty {
                    WriteReceiptRow(receipt: receipt)
                }
                if entry.answer != nil {
                    AnswerView(parts: thread.parts(of: entry), actions: actions, arrives: wasLive && !wasStreamed)
                        // A long press selects his words in place; his reaction is in the selection's menu.
                        .selectionMenu { _ in
                            [
                                UIMenu(
                                    title: "React", options: .displayInline,
                                    children: Self.reactions.map { e in
                                        UIAction(title: e) { _ in react(e) }
                                    })
                            ]
                        }
                    if let mine = entry.ownerReaction.flatMap(Reaction.init(rawValue:)) { ReactionMark(reaction: mine) }
                    // Running work counts down each minute; settled or waiting Matters render their grounded current state.
                    if hasRunningHanded {
                        TimelineView(.everyMinute) { _ in handedRows }
                    } else if !handedItems.isEmpty {
                        handedRows
                    }
                } else if entry.phase == .failed {
                    Text(entry.failure).font(.threadSecondary).foregroundStyle(Palette.muted)
                    if isLatest, entry.isInterrupted {
                        Button {
                            thread.continueAsk(entry.id, screen: life.cards.threadScreen(onTop: door?.askPages ?? []))
                        } label: {
                            TintPill(title: "Continue")
                        }
                        .buttonStyle(.plain).frame(minHeight: Metrics.tapTarget)
                    }
                } else if entry.phase == .stopped {
                    Text(GlanceCopy.stopped).font(.threadCaption).foregroundStyle(Palette.muted)
                } else if thread.activityID == entry.id {
                    StepsLine(verb: entry.progress?.verb, what: entry.progress?.what ?? "", stage: .thinking)
                        .appears(Motion.fade)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: live != nil || thread.activityID == entry.id, initial: true) { _, active in
            if active { wasLive = true }
        }
        .onChange(of: live?.words.contains { !$0.isEmpty } == true, initial: true) { _, hasWords in
            if hasWords { wasStreamed = true }
        }
    }
    private func react(_ reaction: String) { Task { await thread.react(entry.id, with: reaction) } }

}

/// An agent's late reply: his ask as a quiet line (it takes him back to it), then the reply.
private struct LateReplyView: View {
    let late: ThreadEntry
    let origin: ThreadEntry
    let actions: BlockActions
    let goBack: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Button(action: goBack) {
                Text(origin.words).font(.threadSecondary).foregroundStyle(Palette.muted).lineLimit(2)
                    .multilineTextAlignment(.leading)
            }
            .buttonStyle(.plain)
            if let text = late.answer {
                AnswerView(parts: AnswerPart.parts(of: text), actions: actions)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
