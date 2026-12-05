import LifeConnector
import SwiftUI

/// The opening screen and the conversation in one continuous chat-first scroll view.
struct ThreadView: View {
    let thread: LifeThread
    let screen: MainSessionScreen
    let actions: BlockActions
    var hasTrailingSideBar = false
    var onDismissKeyboard: () -> Void = {}
    @Binding var isInterviewShown: Bool
    @State private var opening = OpeningScreen()
    /// The parts whose rest of asks shows, on their pill's tap.
    @State private var showsMore: Set<OpeningPart> = []
    @State private var position = ScrollPosition()
    @State private var viewport: CGFloat = 0
    @State private var measured: TargetFrame?
    @Environment(\.designCatalog) private var catalog
    @Environment(\.calendar) private var calendar
    @Environment(\.scenePhase) private var scenePhase
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding

    /// An entry of the thread, or an agent's late reply (with the entry it answers) landing where it arrived.
    private struct Row: Identifiable {
        let entry: ThreadEntry
        var origin: ThreadEntry?
        var id: UUID { entry.id }
        /// His ask heads it; a late reply or a tapped quick edit has no question bubble.
        var hasQuestion: Bool { origin == nil && entry.tap != true }
    }

    private var rows: [Row] {
        let entries = thread.entries
        let late = entries.flatMap { origin in
            (origin.entry.map { thread.lateReplies(to: $0) } ?? [])
                .map { Row(entry: $0, origin: origin) }
        }
        return (entries.map { Row(entry: $0) } + late).enumerated()
            .sorted { ($0.element.entry.at, $0.offset) < ($1.element.entry.at, $1.offset) }.map(\.element)
    }

    /// The greeting, optional post-pair setup, and compact text-first list of what waits on him.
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
        waitingRows
    }

    /// Each part as Life says it: its line, its first asks, and "Show N more" for the rest.
    @ViewBuilder private var waitingRows: some View {
        ForEach(opening.parts, id: \.part) { part in
            let isOpen = showsMore.contains(part.part)
            Text(part.says).font(.threadBody).foregroundStyle(Palette.fg)
            rowBlock(part.top + (isOpen ? part.more : []))
            if !isOpen, !part.more.isEmpty {
                Button {
                    Motion.animate { _ = showsMore.insert(part.part) }
                } label: {
                    // The list's last line, under its titles: bold, its chevron inline like a row's.
                    Text("Show \(part.more.count) more \(Image(systemName: "chevron.forward"))")
                        .font(.threadStrong).foregroundStyle(Palette.muted)
                        .padding(.leading, Metrics.Spacing.l + Metrics.Spacing.s)
                        .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
    }

    private static var greeting: String { "greeting" }
    nonisolated private struct TargetFrame: Equatable, Sendable {
        let target: ThreadScroll.Target
        let frame: ThreadScroll.Frame
    }

    private var target: ThreadScroll.Target {
        if let answer = thread.scroll.answerID(latest: latestID) { return .follow(answer) }
        return thread.scroll.target
    }

    private var move: ThreadScroll.Move? {
        thread.scroll.move(
            latest: latestID,
            frame: measured?.target == target ? measured?.frame : nil,
            viewport: viewport)
    }

    /// The one coordinate space for explicit moves; keyboard and bar insets remain SwiftUI's.
    private func measure<V: View>(_ view: V, at id: ThreadScroll.Target) -> some View {
        view.onGeometryChange(for: TargetFrame?.self) {
            guard id == target else { return nil }
            let rect = $0.frame(in: .named("threadContent"))
            return TargetFrame(target: id, frame: .init(top: rect.minY, height: rect.height))
        } action: { frame in
            if let frame { measured = frame }
        }
    }

    /// A run of ask rows: the one list every run goes through, so rows sit the same distance apart everywhere.
    @ViewBuilder private func rowBlock(_ refs: [String], isBrought: Bool = false) -> some View {
        if !refs.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(refs, id: \.self) { ref in
                    if ref == OpeningScreen.voices {
                        VoicesRow().id(ref).appears(Motion.arrives)
                    } else if let ask = life.ask(ref) {
                        ItemRow(ask: ask, isBrought: isBrought).id(ref).appears(Motion.arrives)
                    }
                }
            }
        }
    }

    /// Asks Life brought between two rows of the sitting (`upTo` nil: after the last), rendered as text-first links.
    @ViewBuilder private func broughtRows(after: Date?, upTo: Date?) -> some View {
        rowBlock(
            opening.brought.filter { b in after.map { b.at >= $0 } ?? true && upTo.map { b.at < $0 } ?? true }.map(
                \.ref),
            isBrought: true)
    }

    /// A quiet line: a day, or an earlier greeting's time.
    private func mark(_ words: String) -> some View {
        Text(words).font(.threadCaption).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity).accessibilityAddTraits(.isHeader)
    }

    /// A row of the thread, after its day's name when it starts a day.
    @ViewBuilder private func rowView(_ row: Row, after previousDay: DateComponents?) -> some View {
        let entry = row.entry
        if previousDay != calendar.dayOf(entry.at, zone: entry.timeZone) {
            mark(dayName(entry.at, zone: entry.timeZone)).padding(.top, previousDay == nil ? 0 : Metrics.Spacing.s)
        }
        measure(
            VStack(alignment: .leading, spacing: catalog.number("thread.speakerGap")) {
                if row.hasQuestion {
                    ThreadTurnQuestion(
                        words: entry.words,
                        state: entry.phase == .waiting ? .waiting : entry.phase == .failed ? .failed : .sent,
                        reaction: entry.lifeReaction.flatMap(Reaction.init(rawValue:))
                    ) { thread.askAgain(entry.id, screen: screen) }
                    .id(entry.id)
                    .sendFlightLanding(id: entry.id)
                }
                measure(
                    Group {
                        if let origin = row.origin {
                            LateReplyView(late: entry, origin: origin, actions: actions) {
                                opening.reveal(origin.at, calendar: calendar)
                                thread.scroll.go(.row(origin.id))
                            }
                        } else {
                            EntryView(entry: entry, live: thread.live[entry.id], thread: thread, actions: actions)
                        }
                    }, at: .follow(row.id))
            }, at: .row(row.id))
    }

    /// Earlier openings' greetings between `after` and `upTo`, kept only as their time.
    private func greetings(after: Date?, upTo: Date) -> [Date] {
        opening.earlierGreetings.filter { d in opening.isShown(d) && (after.map { d > $0 } ?? true) && d < upTo }
    }

    /// Today and yesterday by name, else the weekday and date.
    private func dayName(_ date: Date, zone: String? = nil) -> String {
        let day = calendar.dayOf(date, zone: zone)
        let now = life.now()
        if day == calendar.dayOf(now) { return String(localized: "Today") }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), day == calendar.dayOf(yesterday) {
            return String(localized: "Yesterday")
        }
        return date.formatted(
            Date.FormatStyle(calendar: calendar, timeZone: calendar.atZone(zone).timeZone).weekday(.wide).day().month())
    }

    var body: some View {
        threaded
            // At launch, or back after five minutes away, the screen opens clean; back sooner, nothing changes.
            .onChange(of: scenePhase, initial: true) { _, phase in
                if phase == .background { opening.left(at: life.now()) }
                guard phase == .active, opening.came(at: life.now()) else { return }
                showsMore = []
                if let read = life.items.value { opening.take(read, at: life.now()) }
                thread.scroll.go(.follow(nil))
                position.scrollTo(edge: .top)
            }
            // A new ask lands at the bottom: after every row already there.
            .onChange(of: life.items.value) {
                guard let read = life.items.value else { return }
                opening.take(read, at: max(life.now(), thread.entries.last?.at ?? .distantPast))
            }
    }

    // Only follow turns from the current sitting; prior exchanges stay behind Show earlier.
    private var latestID: UUID? {
        let at = opening.at ?? .distantPast
        return rows.last { !($0.entry.at < at) }?.id
    }

    private var isOpeningOnly: Bool {
        let at = opening.at ?? .distantPast
        let hasHistory = rows.contains { opening.isShown($0.entry.at) && $0.entry.at < at }
        let hasSitting = rows.contains { !($0.entry.at < at) }
        return !hasHistory && !hasSitting && opening.brought.isEmpty
    }

    private var threaded: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {
                let all = rows
                let at = opening.at ?? .distantPast
                let dates = all.map { ($0.entry.at, $0.entry.timeZone) }
                if opening.earlierDay(of: dates, calendar: calendar) != nil {
                    Button {
                        let top = rows.first(where: { opening.isShown($0.entry.at) })?.id
                        opening.showEarlier(of: dates, calendar: calendar)
                        if let top { thread.scroll.go(.row(top)) }
                    } label: {
                        TintPill(title: "Show earlier")
                    }
                    .buttonStyle(.plain).frame(maxWidth: .infinity).frame(minHeight: Metrics.tapTarget)
                }
                let history = all.filter {
                    opening.isShown($0.entry.at) && $0.entry.at < at
                }
                ForEach(Array(history.enumerated()), id: \.element.id) { i, row in
                    let previous = i == 0 ? nil : history[i - 1].entry
                    let previousDay = previous.map { calendar.dayOf($0.at, zone: $0.timeZone) }
                    ForEach(greetings(after: previous?.at, upTo: row.entry.at), id: \.self) { mark($0.clock) }
                    rowView(row, after: previousDay)
                        .padding(
                            .top,
                            i == 0 ? 0 : catalog.number("thread.turnGap") - catalog.number("thread.itemGap"))
                }
                if opening.at != nil {
                    ForEach(greetings(after: history.last?.entry.at, upTo: at), id: \.self) { mark($0.clock) }
                    if let last = history.last?.entry {
                        if calendar.dayOf(last.at, zone: last.timeZone) != calendar.dayOf(at) { mark(dayName(at)) }
                        mark(at.clock)
                    }
                    openingRows
                }
                let sitting = all.filter { !($0.entry.at < at) }
                ForEach(Array(sitting.enumerated()), id: \.element.id) { i, row in
                    let previous = i == 0 ? opening.at : sitting[i - 1].entry.at
                    let previousDay =
                        i == 0
                        ? opening.at.map { calendar.dayOf($0) }
                        : calendar.dayOf(
                            sitting[i - 1].entry.at,
                            zone: sitting[i - 1].entry.timeZone)
                    broughtRows(after: previous, upTo: row.entry.at)
                    rowView(row, after: previousDay)
                        .padding(
                            .top,
                            i == 0 ? 0 : catalog.number("thread.turnGap") - catalog.number("thread.itemGap"))
                }
                broughtRows(after: sitting.last?.entry.at ?? opening.at, upTo: nil)
                Notices()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, catalog.number("thread.gutter"))
            .padding(.trailing, hasTrailingSideBar ? Metrics.Spacing.xs : catalog.number("thread.gutter"))
            .padding(.vertical, catalog.number("thread.gutter"))
            .contentShape(.rect)
            .onTapGesture { onDismissKeyboard() }
            .coordinateSpace(name: "threadContent")
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .scrollBounceBehavior(.always, axes: .vertical)
        .defaultScrollAnchor(isOpeningOnly ? .top : .bottom, for: .alignment)
        .defaultScrollAnchor(!isOpeningOnly && move?.destination == .bottom ? .bottom : nil, for: .sizeChanges)
        .scrollPosition($position)
        .scrollDismissesKeyboard(.interactively)
        .onScrollGeometryChange(for: CGFloat.self) {
            max(0, $0.containerSize.height - $0.contentInsets.top - $0.contentInsets.bottom)
        } action: { _, height in
            viewport = height
        }
        .onScrollPhaseChange { _, phase in
            if phase == .interacting { thread.scroll.paused = true }
        }
        .onChange(of: move, initial: true) { previous, move in
            guard let destination = thread.scroll.destination(of: move, after: previous) else { return }
            if isOpeningOnly, destination == .bottom {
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
    let live: LiveAnswer?
    let thread: LifeThread
    let actions: BlockActions
    private static let reactions = Reaction.rating.map(\.rawValue)
    @Environment(LifeStore.self) private var life
    /// Life worked on it while it was on the screen: its answer arrives, part after part.
    @State private var wasLive = false

    private var underWay: [ThreadWireEntry.Handed] { (entry.handed ?? []).filter { $0.state == .underWay } }

    private func line(of work: ThreadWireEntry.Handed) -> (Double, String?) {
        guard let ms = work.estimateMs, let since = work.since else { return (0, nil) }
        let left = Double(ms) / 1000 - life.now().timeIntervalSince(since)
        let minutes = Int((max(left, Metrics.handedLeastSeconds) / 60).rounded(.up))
        let progress = min(max(1 - left / (Double(ms) / 1000), 0), Metrics.handedPieMost)
        return (progress, progress < 0.1 ? "About \(minutes) min" : "About \(minutes) min left")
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
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if let live, !live.provisionalParts.isEmpty {
                AnswerView(parts: live.provisionalParts, actions: BlockActions())
                    .disabled(true).allowsHitTesting(false).accessibilityHidden(true)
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
                AnswerView(
                    parts: AnswerPart.parts(of: answer, sent: Set(entry.checked)), actions: actions, arrives: wasLive
                )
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
                ForEach(underWay, id: \.since) { work in
                    let (progress, estimate) = line(of: work)
                    ThreadItemRow(
                        title: entry.words, state: .underWay(progress: progress, estimate: estimate),
                        icon: icon(of: work), canFold: false, toggle: {}
                    ) { EmptyView() }
                }
            } else if entry.phase == .failed {
                Text(entry.failure).font(.threadSecondary).foregroundStyle(Palette.muted)
            } else if entry.phase == .stopped {
                Text("Stopped").font(.threadCaption).foregroundStyle(Palette.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: live != nil, initial: true) { if live != nil { wasLive = true } }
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
                AnswerView(parts: AnswerPart.parts(of: text, sent: Set(late.checked)), actions: actions)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
