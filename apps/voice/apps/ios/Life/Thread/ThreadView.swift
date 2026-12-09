import LifeConnector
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
    @Environment(\.designCatalog) private var catalog
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.calendar) private var calendar
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.sendFlight) private var sendFlight
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    private var opening: OpeningScreen { thread.opening }
    /// A quick answer is sent as his words, flying from the tapped answer into his bubble.
    private var actions: BlockActions {
        BlockActions(say: { words in
            let screen = life.asks.threadScreen(onTop: door?.askPages ?? [])
            guard let sent = thread.ask(words, screen: screen) else { return false }
            sendFlight?.launch(entryID: sent)
            return true
        })
    }

    private static var greeting: String { "greeting" }
    nonisolated private struct TargetFrame: Equatable, Sendable {
        let target: ThreadScroll.Target
        let frame: ThreadScroll.Frame
    }

    /// The greeting, optional post-pair setup, and each part as Life says it: its line, its first asks, and "Show N
    /// more" for the rest.
    @ViewBuilder private var openingRows: some View {
        Text(opening.greeting ?? "Hi").font(.greeting).foregroundStyle(Palette.fg).id(Self.greeting)
            .padding(.top, Metrics.Spacing.xs).accessibilityAddTraits(.isHeader)
        if onboarding.record.isBegun {
            OnboardingView(
                isCompactByDefault: !thread.entries.isEmpty || !onboarding.record.answered.isEmpty,
                sittingAt: opening.at,
                isInterviewShown: $isInterviewShown
            )
        }
        ForEach(opening.parts, id: \.part) { part in
            let isOpen = opening.showsMore.contains(part.part)
            Text(part.says).font(.threadBody).foregroundStyle(Palette.fg)
            AskList(rows: part.top + (isOpen ? part.more : []), more: isOpen ? 0 : part.more.count) {
                Motion.animate { thread.showMore(part.part) }
            }
        }
    }

    private func target(latest: UUID?) -> ThreadScroll.Target {
        if let answer = thread.scroll.answerID(latest: latest) { return .follow(answer) }
        return thread.scroll.target
    }

    private func move(latest: UUID?) -> ThreadScroll.Move? {
        let target = target(latest: latest)
        return thread.scroll.move(
            latest: latest, frame: measured?.target == target ? measured?.frame : nil, viewport: viewport)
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
        case .brought(let rows): AskList(rows: rows, isBrought: true)
        case .turn(let turn, let day, let isDayApart, let isApart):
            Group {
                if let day { mark(day).padding(.top, isDayApart ? Metrics.Spacing.s : 0) }
                turnView(turn, isLatest: turn.id == timeline.latest, target: target)
            }
            .padding(.top, isApart ? catalog.number("thread.turnGap") - catalog.number("thread.itemGap") : 0)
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
                        state: entry.phase == .waiting ? .waiting : entry.phase == .failed ? .failed : .sent,
                        reaction: entry.lifeReaction.flatMap(Reaction.init(rawValue:))
                    ) { thread.askAgain(entry.id, screen: life.asks.threadScreen(onTop: door?.askPages ?? [])) }
                    .id(entry.id)
                    .sendFlightLanding(id: entry.id, words: entry.words, files: entry.files ?? [])
                }
                measure(
                    Group {
                        if let origin = turn.origin {
                            LateReplyView(late: entry, origin: origin, actions: actions) {
                                thread.reveal(origin.at, calendar: calendar)
                                thread.scroll.go(.row(origin.id))
                            }
                        } else {
                            EntryView(entry: entry, thread: thread, actions: actions)
                        }
                    }, at: .follow(turn.id), target: target)
            }, at: .row(turn.id), target: target)
    }

    var body: some View {
        threaded(
            ThreadTimeline(
                entries: thread.entries, lateReplies: thread.lateReplies(to:), opening: opening, calendar: calendar)
        )
        // First launch, or back after five minutes away (relaunch included), opens clean; back sooner, the sitting
        // continues (scrolled to the latest on relaunch). Record leaving on active -> inactive too so a force close
        // straight from the app switcher keeps its time, without overwriting an earlier leave when returning.
        .onChange(of: scenePhase, initial: true) { old, phase in
            if old != phase, phase == .background || (old == .active && phase == .inactive) {
                thread.left()
            }
            guard phase == .active else { return }
            let isClean = thread.came()
            if let read = life.asks.items.value {
                let at = isClean ? life.now() : max(life.now(), thread.entries.last?.at ?? .distantPast)
                thread.takeOpening(read, at: at)
            }
            if isClean {
                thread.scroll.go(.follow(nil))
                position.scrollTo(edge: .top)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willTerminateNotification)) { _ in
            if scenePhase == .active { thread.left() }
        }
        // A new ask lands at the bottom: after every row already there.
        .onChange(of: life.asks.items.value) {
            guard let read = life.asks.items.value else { return }
            thread.takeOpening(read, at: max(life.now(), thread.entries.last?.at ?? .distantPast))
        }
    }

    private func threaded(_ timeline: ThreadTimeline) -> some View {
        let target = target(latest: timeline.latest)
        let move = move(latest: timeline.latest)
        return ScrollView {
            VStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {
                ForEach(timeline.lines) { line($0, of: timeline, target: target) }
                Notices()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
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
        .defaultScrollAnchor(timeline.isOpeningOnly ? .top : .bottom, for: .alignment)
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
        .onScrollPhaseChange { _, phase in
            if phase == .interacting { thread.scroll.paused = true }
        }
        .onChange(of: move, initial: true) { previous, move in
            guard let destination = thread.scroll.destination(of: move, after: previous) else { return }
            if timeline.isOpeningOnly, destination == .bottom {
                position.scrollTo(edge: .top)
                return
            }
            switch destination {
            case .bottom: position.scrollTo(edge: .bottom)
            case .offset(let y): position.scrollTo(y: y)
            }
        }
    }
}

/// What Life does and says for one of his asks.
private struct EntryView: View {
    let entry: ThreadEntry
    let thread: LifeThread
    let actions: BlockActions
    private static let reactions = Reaction.rating.map(\.rawValue)
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()
    /// Life worked on it while it was on the screen: its answer arrives, part after part.
    @State private var wasLive = false
    /// Its words streamed in on screen: the settled answer takes their place without arriving again.
    @State private var wasStreamed = false
    /// Its answer read into parts once: another turn's streamed word redraws this one, which needn't read it again.
    @State private var parsed: (answer: String, parts: [AnswerPart])?

    private func parts(of answer: String) -> [AnswerPart] {
        if let parsed, parsed.answer == answer { return parsed.parts }
        return AnswerPart.parts(of: answer)
    }

    private var underWay: [ThreadWireEntry.Handed] { (entry.handed ?? []).filter { $0.running == true } }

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
                    client: life.pairedClientID, pairing: life.asks.pairing)),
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
            if let live, case let words = live.words.filter({ !$0.isEmpty }), !words.isEmpty {
                AnswerView(parts: words.map(AnswerPart.markdown), actions: BlockActions())
                    .disabled(true).allowsHitTesting(false).accessibilityHidden(true)
                if live.isPastStep, let step = live.step {
                    StepsLine(verb: step.verb, what: step.what).frame(maxWidth: .infinity).appears(Motion.arrives)
                }
            } else if let live {
                Group {
                    if let step = live.step {
                        StepsLine(verb: step.verb, what: step.what)
                    } else {
                        StepsLine(stage: live.stage)
                    }
                }
                .frame(maxWidth: .infinity).appears(Motion.arrives)
            } else if let answer = entry.answer {
                AnswerView(parts: parts(of: answer), actions: actions, arrives: wasLive && !wasStreamed)
                    // A long press selects his words in place; his reaction is in the selection's menu.
                    .selectionMenu { _ in
                        [
                            UIMenu(
                                title: "React", options: .displayInline,
                                children: Self.reactions.map { e in
                                    UIAction(title: e) { _ in Task { await thread.react(entry.id, with: e) } }
                                })
                        ]
                    }
                if let mine = entry.ownerReaction.flatMap(Reaction.init(rawValue:)) { ReactionMark(reaction: mine) }
                // "About N min left" counts down: drawn again each minute.
                if !underWay.isEmpty {
                    TimelineView(.everyMinute) { _ in
                        ForEach(Array(underWay.enumerated()), id: \.offset) { offset, work in
                            let (progress, estimate) = line(of: work)
                            // Titled by what is being done; it opens the matter its work is on, when there is one.
                            ThreadItemRow(
                                title: work.title, state: .underWay(progress: progress, estimate: estimate),
                                icon: icon(of: work), canFold: false, isInteractive: work.matter != nil,
                                toggle: { open(work, from: offset) }
                            ) { EmptyView() }
                            .pageZoomSource(zoomID(zoomScope, "\(offset)"))
                        }
                    }
                }
            } else if entry.phase == .failed {
                Text(entry.failure).font(.threadSecondary).foregroundStyle(Palette.muted)
            } else if entry.phase == .stopped {
                Text("Stopped").font(.threadCaption).foregroundStyle(Palette.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: live != nil, initial: true) { if live != nil { wasLive = true } }
        .onChange(of: entry.answer, initial: true) { _, answer in
            parsed = answer.map { ($0, AnswerPart.parts(of: $0)) }
        }
        .onChange(of: live?.words.contains { !$0.isEmpty } == true, initial: true) { _, hasWords in
            if hasWords { wasStreamed = true }
        }
    }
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
