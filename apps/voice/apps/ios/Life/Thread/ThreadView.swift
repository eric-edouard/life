import LifeConnector
import SwiftUI

/// The opening screen and the conversation in one scroll view.
struct ThreadView<Top: View, Field: View>: View {
    let thread: LifeThread
    let screen: MainSessionScreen
    let actions: BlockActions
    @ViewBuilder var top: () -> Top
    @ViewBuilder var field: () -> Field
    @Binding var isInterviewShown: Bool
    @State private var opening = OpeningScreen()
    private var rowSlots: ThreadRowSlots { life.rowSlots }
    @State private var broughtFocus: [String] = []
    /// The rest of the opening's asks, shown on the pill's tap.
    @State private var showsMore = false
    @State private var position = ScrollPosition()
    @State private var viewport: CGFloat = 0
    @State private var measured: TargetFrame?
    @Environment(\.designCatalog) private var catalog
    @Environment(\.calendar) private var calendar
    @Environment(\.scenePhase) private var scenePhase
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding

    /// An entry of the thread, or an agent's late reply (with the entry it answers) landing where it arrived: at the
    /// bottom once it comes, led by a line that links back.
    private struct Row: Identifiable {
        let entry: ThreadEntry
        var origin: ThreadEntry?
        var id: UUID { entry.id }
        /// His ask heads it; a late reply or a tapped quick edit (which changes its draft in place) has no question.
        var hasQuestion: Bool { origin == nil && entry.tap != true }
    }

    private var rows: [Row] {
        // A late reply shows by when it came, its ask shown or not.
        let entries = thread.entries
        let late = entries.flatMap { origin in
            (origin.entry.map { thread.lateReplies(to: $0) } ?? [])
                .map { Row(entry: $0, origin: origin) }
        }
        return (entries.map { Row(entry: $0) } + late).enumerated()
            .sorted { ($0.element.entry.at, $0.offset) < ($1.element.entry.at, $1.offset) }.map(\.element)
    }

    /// The greeting, then what is broken (never capped), the asks that block him and the pill for the rest. Fix rows
    /// open in place (docs/product.md: what is broken comes first).
    @ViewBuilder private var openingRows: some View {
        // "Hi" large on the left, no date, then Life's line over the rows (his picks of 29 Nov 2026).
        Text("Hi").font(.greeting).foregroundStyle(Palette.fg).id(Self.greeting)
            .padding(.top, Metrics.Spacing.xs).accessibilityAddTraits(.isHeader)
        // The first pairing's questions, in the thread under the greeting.
        if onboarding.record.isBegun {
            OnboardingView(
                isCompactByDefault: !thread.entries.isEmpty || !onboarding.record.answered.isEmpty,
                sittingAt: opening.at,
                isInterviewShown: $isInterviewShown
            )
        }
        waitingRows
    }

    /// Life's line, what is broken (never capped), the asks that block him and the pill for the rest.
    @ViewBuilder private var waitingRows: some View {
        if !(opening.broken + opening.top).isEmpty {
            Text("Here's what's waiting on you").font(.threadBody).foregroundStyle(Palette.fg)
        }
        // Two blocks of rows, as an answer's `items` block lists them: what is broken, then the asks.
        rowBlock(opening.broken)
        rowBlock(opening.top + (showsMore ? opening.more : []))
        if !showsMore, !opening.more.isEmpty {
            Button {
                Motion.animate { showsMore = true }
            } label: {
                TintPill(title: "\(opening.more.count) more")
            }
            .buttonStyle(.plain).frame(maxWidth: .infinity).frame(minHeight: Metrics.tapTarget)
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
            frame: life.focused != nil
                ? (rowSlots.focusFrame?.request == thread.scroll.request ? rowSlots.focusFrame?.frame : nil)
                : (measured?.target == target ? measured?.frame : nil),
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

    @ViewBuilder private func rowBlock(_ refs: [String]) -> some View {
        if !refs.isEmpty {
            // 14 pt between rows (v3's rows).
            VStack(spacing: 14) {
                // Each ask as Life last read it; every voice to name folds into one row right after the top asks.
                ForEach(refs, id: \.self) { ref in
                    if ref == OpeningScreen.voices {
                        VoicesRow().id(ref).appears(Motion.arrives)
                    } else if let ask = life.ask(ref) {
                        ItemRow(ask: ask).id(ref).appears(Motion.arrives)
                    }
                }
            }
        }
    }

    /// The asks Life brought between two rows of the sitting (`upTo` nil: after the last), the newest unfolded, each led
    /// by why it asks (the prototype's `bring`).
    @ViewBuilder private func broughtRows(after: Date?, upTo: Date?) -> some View {
        let newest = opening.brought.last?.ref
        ForEach(
            opening.brought.filter { b in after.map { b.at >= $0 } ?? true && upTo.map { b.at < $0 } ?? true },
            id: \.ref
        ) { b in
            if let ask = life.ask(b.ref) {
                ItemRow(ask: ask, startsOpen: b.ref == newest, isBrought: true).appears(Motion.arrives)
            }
        }
    }

    /// A quiet line: a day, or an earlier greeting's time.
    private func mark(_ words: String) -> some View {
        Text(words).font(.threadCaption).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity).accessibilityAddTraits(.isHeader)
    }

    /// A row of the thread, after its day's name when it starts a day (`previous`: the row before it, if any).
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
                showsMore = false
                broughtFocus = []
                bringFocusIfNeeded()
                if let read = life.items.value { opening.take(read, at: life.now()) }
                if life.focused == nil {
                    thread.scroll.go(.follow(nil))
                    position.scrollTo(edge: .top)
                }
            }
            // An ask Life brings is unfolded at the bottom: brought fully into view above the field.
            .onChange(of: life.focused, initial: true) { bringFocusIfNeeded() }
            .onChange(of: focusedSlot) { bringFocusIfNeeded() }
            // A new ask lands at the bottom: after every row already there.
            .onChange(of: life.items.value) {
                guard let read = life.items.value else { return }
                opening.take(read, at: max(life.now(), thread.entries.last?.at ?? .distantPast))
            }
    }

    private var focusedKey: String? {
        life.focused.map { life.ask($0.ref)?.check?.group == .voice ? OpeningScreen.voices : $0.ref }
    }

    private var focusedSlot: UUID? { focusedKey.flatMap(rowSlots.owner) }

    private func bringFocusIfNeeded() {
        guard let key = focusedKey, rowSlots.owner(key) == nil, !broughtFocus.contains(key) else { return }
        if opening.more.contains(key) {
            showsMore = true
        } else {
            broughtFocus.append(key)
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
        return !hasHistory && !hasSitting && opening.brought.isEmpty && broughtFocus.isEmpty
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
                    // Under what Show earlier brought back, this sitting starts at its day and time.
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
                // A ref not already rendered gets a row of its own, kept in place after the next send.
                ForEach(broughtFocus, id: \.self) { ref in
                    if ref == OpeningScreen.voices {
                        VoicesRow()
                    } else if let ask = life.ask(ref) {
                        ItemRow(ask: ask)
                    }
                }
                // Life out of reach: one notice at the end, where he reads (the prototype's `.sys`).
                Notices()
            }
            .padding(catalog.number("thread.gutter"))
            .coordinateSpace(name: "threadContent")
        }
        .environment(\.threadRowSlots, rowSlots)
        .safeAreaBar(edge: .top, spacing: 0) { top() }
        .safeAreaBar(edge: .bottom, spacing: 0) { field() }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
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
    @State private var showsReactions = false
    /// Life worked on it while it was on the screen: its answer arrives, part after part.
    @State private var wasLive = false

    /// The handed work still running: its pie fills with the time it has taken against its kind's median.
    private var underWay: [ThreadWireEntry.Handed] { (entry.handed ?? []).filter { $0.state == .underWay } }

    private func line(of work: ThreadWireEntry.Handed) -> (Double, String?) {
        guard let ms = work.estimateMs, let since = work.since else { return (0, nil) }
        let left = Double(ms) / 1000 - life.now().timeIntervalSince(since)
        let minutes = Int((max(left, Metrics.handedLeastSeconds) / 60).rounded(.up))
        let progress = min(max(1 - left / (Double(ms) / 1000), 0), Metrics.handedPieMost)
        // Before the first milestone it has only just begun: "About 20 min", then "About 10 min left".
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
                // Show the current step until the first words arrive.
                Group {
                    if let step = live.step { StepsLine(verb: step.verb, what: step.what) } else { StepsLine() }
                }
                .frame(maxWidth: .infinity).appears(Motion.arrives)
            } else if let answer = entry.answer {
                AnswerView(
                    parts: AnswerPart.parts(of: answer, sent: Set(entry.checked)), actions: actions, arrives: wasLive
                )
                // A hold of 450 ms or a double tap: the three marks in a glass bar (the prototype's).
                .onLongPressGesture(minimumDuration: 0.45) { Motion.animate { showsReactions = true } }
                .onTapGesture(count: 2) { Motion.animate { showsReactions = true } }
                if showsReactions {
                    ReactionBar(reactions: Self.reactions) { e in
                        Motion.animate { showsReactions = false }
                        Task { await thread.react(entry.id, with: e) }
                    }
                    .transition(Motion.appears)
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
                // His ask, as a quiet line above the reply: no bar, no label (the lab's A); a tap goes back to it.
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

extension EnvironmentValues {
    @Entry var threadRowSlots: ThreadRowSlots?
}

struct ThreadRowSlot: ViewModifier {
    let key: String
    let ref: String
    let title: String
    let openRef: String?
    let onFocus: (String) -> Void
    @Environment(\.threadRowSlots) private var slots
    @Environment(LifeStore.self) private var life
    @State private var id = UUID()
    @State private var isVisible = false

    private var visibleOpenRef: String? { ownsRow && isVisible ? openRef : nil }
    private var ownsRow: Bool { slots == nil || slots?.owner(key) == id }
    private var focus: LifeStore.FocusRequest? {
        guard ownsRow, let target = life.focused else { return nil }
        let targetKey = life.ask(target.ref)?.check?.group == .voice ? OpeningScreen.voices : target.ref
        return key == targetKey ? target : nil
    }

    func body(content: Content) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if ownsRow {
                content
                    .onGeometryChange(for: ThreadRowSlots.FocusFrame?.self) {
                        guard let focus else { return nil }
                        let rect = $0.frame(in: .named("threadContent"))
                        return .init(request: focus.id, frame: .init(top: rect.minY, height: rect.height))
                    } action: { frame in
                        if let frame { slots?.focusFrame = frame }
                    }
            } else {
                Button(title) { life.focus(ref: ref) }.buttonStyle(.plain)
            }
        }
        .onScrollVisibilityChange(threshold: 0.01) { isVisible = $0 }
        .onAppear { slots?.register(key, id: id) }
        .onDisappear { slots?.unregister(key, id: id) }
        .onChange(of: focus, initial: true) {
            if let focus {
                onFocus(focus.ref)
                if visibleOpenRef == focus.ref { slots?.visibleOpen(focus.ref, id: id) }
            }
        }
        .onChange(of: visibleOpenRef, initial: true) { _, next in
            slots?.visibleOpen(next, id: id)
        }
    }
}
