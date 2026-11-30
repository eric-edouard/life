import LifeConnector
import SwiftUI

/// The one endless conversation, opening clean (`OpeningScreen`, the app v4 prototype): his greeting, what is broken, at most
/// three asks that block him and a pill for the rest (or, in their place, the setup conversation), then what he asks this
/// sitting. One list of turns (`rows`) laid
/// out by his thread layout: pager, one turn on the screen and earlier turns as a pager (`Pager.swift`); threaded,
/// every turn stacked, Show earlier bringing the thread back a day at a time; or mix, threaded with the last turn at least
/// a screen tall. What a turn shows is the same in every mode.
struct ThreadView: View {
    let thread: LifeThread
    let screen: MainSessionScreen
    let actions: BlockActions
    var isPaired = true
    /// The buttons over the thread's top: it starts below them and fades out under them.
    var topHeight: CGFloat = 0
    /// The field that covers the thread's bottom: the last row rests above it. Kept as a margin on purpose: the
    /// safe-area inset alone left the last row under the field (the flow tests failed without it).
    var fieldHeight: CGFloat = 0
    /// Whether the thread shows the opening screen, where the first pairing's questions are drawn: no turn of this
    /// sitting on it and no earlier turns over it. `RootView.send` reads it: his words answer the setup question only
    /// while that screen shows.
    @Binding var isOpeningShown: Bool
    @State private var opening = OpeningScreen()
    /// Whether the setup conversation has turns on the opening screen: what waits on him is then not drawn there.
    @State private var isSetupTalking = false
    /// The rest of the opening's asks, shown on the pill's tap.
    @State private var showsMore = false
    /// Whether he is reading at the end: only then does new text carry the view with it (his own scroll up is left alone).
    @State private var followsEnd = true
    @State private var isNearEnd = true
    /// Whether the rows fill the view: a short thread rests at the bottom by its anchors, and a scroll to the end would
    /// put the end under the field (the thread went blank while a slow answer wrote).
    @State private var isScrollable = false
    /// The rows he has seen: what comes after the first showing arrives with motion, the first showing does not.
    @State private var seenRows = 0
    /// When he opened the ask `life.opened`: while it still grows (its words, its answers), it is kept above the field.
    @State private var openedAt: Date?
    @AppStorage(ThreadLayout.key) private var layout = ThreadLayout.pager
    /// Mix: the height the last turn fills at least, the thread's visible height less what follows it.
    @State private var pageHeight: CGFloat = 0
    /// Pager: earlier turns are open over the screen, until his next ask.
    @State private var isPagerOpen = false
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

    private var rows: [Row] { rows { opening.isShown($0) } }

    /// The thread's turns from those `isShown` keeps, in time order.
    private func rows(_ isShown: (Date) -> Bool) -> [Row] {
        // A late reply shows by when it came, its ask shown or not.
        let late = thread.entries.flatMap { origin in
            (origin.entry.map { thread.lateReplies(to: $0) } ?? []).filter { isShown($0.at) }
                .map { Row(entry: $0, origin: origin) }
        }
        return (thread.entries.filter { isShown($0.at) }.map { Row(entry: $0) } + late).enumerated()
            .sorted { ($0.element.entry.at, $0.offset) < ($1.element.entry.at, $1.offset) }.map(\.element)
    }

    /// Whether `entry`'s answer shows the ask `ref` as a row.
    private func holds(_ entry: ThreadEntry, _ ref: String) -> Bool {
        (thread.live[entry.id]?.parts ?? entry.answer.map { AnswerPart.parts(of: $0, sent: Set(entry.checked)) } ?? [])
            .contains { if case .block(.items(let refs)) = $0 { refs.contains(ref) } else { false } }
    }

    /// The entry whose answer already shows the ask `ref` as a row.
    private func row(of ref: String) -> UUID? { rows.first { $0.origin == nil && holds($0.entry, ref) }?.id }

    /// The greeting, then what is broken (never capped), the asks that block him and the pill for the rest. Fix rows
    /// open in place (docs/product.md: what is broken comes first).
    @ViewBuilder private var openingRows: some View {
        // "Hi" large on the left, no date, then Life's line over the rows (his picks of 29 Nov 2026).
        Text("Hi").font(.greeting).foregroundStyle(Palette.fg).id(Self.greeting)
            .padding(.top, Metrics.Spacing.xs).accessibilityAddTraits(.isHeader)
        // The first pairing's questions, in the thread under the greeting.
        if onboarding.record.isBegun { OnboardingView(isTalking: $isSetupTalking) }
        // What waits on him opens a screen with no conversation yet; under the setup conversation it would sit after
        // every turn (the thread is only turns: the count's tap or his ask brings it as one).
        if !isSetupTalking { waitingRows }
    }

    /// Life's line, what is broken (never capped), the asks that block him and the pill for the rest.
    @ViewBuilder private var waitingRows: some View {
        if !(opening.broken + opening.top).isEmpty {
            Text("Here's what's waiting on you").font(.body15).foregroundStyle(Palette.fg)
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

    private static let greeting = "greeting"
    /// The thread's end mark, what scrolling to the end shows, and the margin under it: the prototype leaves 52 pt
    /// between the last answer and the field.
    private static let endMark: CGFloat = 1
    private static let bottomMargin = Metrics.Spacing.xl + Metrics.Spacing.xs

    /// The opening screen's rows: what is broken, then the asks; none under the setup conversation.
    private var openingRefs: [String] {
        isSetupTalking ? [] : opening.broken + opening.top + (showsMore ? opening.more : [])
    }

    /// An ask he was sent to (a notification, a link) that the opening screen doesn't show.
    private var focusedAsk: ThreadAsk? {
        life.focused.flatMap(life.ask).flatMap { openingRefs.contains($0.ref) ? nil : $0 }
    }

    @ViewBuilder private func rowBlock(_ refs: [String]) -> some View {
        if !refs.isEmpty {
            // 14 pt between rows (v3's rows).
            VStack(spacing: 14) {
                // Each ask as Life last read it; every voice to name is the one row at the end of the rest.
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
        Text(words).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity).accessibilityAddTraits(.isHeader)
    }

    /// A row of the thread, after its day's name when it starts a day (`previous`: the row before it, if any).
    @ViewBuilder private func rowView(_ row: Row, after previousDay: DateComponents?, proxy: ScrollViewProxy)
        -> some View
    {
        let entry = row.entry
        if previousDay != calendar.dayOf(entry.at, zone: entry.timeZone) {
            mark(dayName(entry.at, zone: entry.timeZone)).padding(.top, previousDay == nil ? 0 : Metrics.Spacing.s)
        }
        if !row.hasQuestion {
            turnAnswer(row) { id in Motion.animate { proxy.scrollTo(id, anchor: .top) } }.appears(Motion.arrives)
        } else {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                question(of: entry)
                turnAnswer(row) { id in Motion.animate { proxy.scrollTo(id, anchor: .top) } }
            }
            .appears(Motion.arrives)
        }
    }

    /// His words heading a turn (`step`: their size, else stepped down by length); a failed one is tapped to ask again.
    private func question(of entry: ThreadEntry, step: TypeStep? = nil) -> ThreadTurnQuestion {
        ThreadTurnQuestion(
            words: entry.words,
            state: entry.phase == .waiting ? .waiting : entry.phase == .failed ? .failed : .sent,
            reaction: entry.lifeReaction.flatMap(Reaction.init(rawValue:)), step: step
        ) { thread.askAgain(entry.id, screen: screen) }
    }

    /// What a turn shows under his words, the same in both layouts: what Life does and says, or a late reply led by his
    /// ask (`goBack` takes him to it).
    @ViewBuilder private func turnAnswer(_ row: Row, goBack: @escaping (UUID) -> Void) -> some View {
        if let origin = row.origin {
            LateReplyView(late: row.entry, origin: origin, actions: actions) { goBack(origin.id) }
        } else {
            EntryView(entry: row.entry, live: thread.live[row.entry.id], thread: thread, actions: actions)
        }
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
        Group {
            switch layout {
            case .pager: pager
            case .threaded, .mix: threaded
            }
        }
        // At launch, or back after five minutes away, the screen opens clean; back sooner, nothing changes.
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase == .background { opening.left(at: life.now()) }
            guard phase == .active, opening.came(at: life.now()) else { return }
            showsMore = false
            isPagerOpen = false
            if let read = life.items.value { opening.take(read, at: life.now()) }
            seenRows = 0
        }
        // An ask Life brings is unfolded at the bottom: brought fully into view above the field.
        .onChange(of: opening.brought.last?.ref) { if let ref = opening.brought.last?.ref { life.opened = ref } }
        // A new ask lands at the bottom: after every row already there.
        .onChange(of: life.items.value) {
            guard let read = life.items.value else { return }
            opening.take(read, at: max(life.now(), thread.entries.last?.at ?? .distantPast))
        }
        // Whether the opening screen shows, in either layout: no turn of this sitting on it and no earlier turns over it.
        .onChange(of: currentTurn == nil && !isPagerOpen, initial: true) { _, shown in isOpeningShown = shown }
    }

    // MARK: Pager

    /// One of this sitting's turns: his ask (or a late reply), or an ask Life brought on its own.
    private enum Turn {
        case row(Row)
        case brought(String)
    }

    /// The turn on the screen: an ask he was sent to (a notification, a link) that the opening screen doesn't show, else
    /// this sitting's latest; nil, the opening screen.
    private var currentTurn: (id: String, turn: Turn)? {
        let latest = latestTurn
        if let ask = latest == nil ? focusedAsk : life.focused.flatMap(life.ask) { return (ask.ref, .brought(ask.ref)) }
        return latest
    }

    private var latestTurn: (id: String, turn: Turn)? {
        let at = opening.at ?? .distantPast
        // His turn about an item waits for Life's answer: until then the item stays on the screen.
        let row = rows.last { !($0.entry.at < at) && $0.id != life.toldTurn?.id }
        let brought = opening.brought.last
        if let brought, row.map({ brought.at >= $0.entry.at }) ?? true { return (brought.ref, .brought(brought.ref)) }
        return row.map { ($0.id.uuidString, .row($0)) }
    }

    /// Life out of reach, then back: said as a turn Life starts, never over the screen.
    private var isNoticeShown: Bool { life.isOutOfReach || life.caughtUp != nil }

    /// Pager: the opening screen or the turn on the screen, earlier turns over them on a pull.
    private var pager: some View {
        ZStack {
            if isPagerOpen {
                EarlierTurnsPager(turns: rows { _ in true }, close: { isPagerOpen = false }) { row in earlierPage(row) }
                    .transition(Motion.goesAway)
            } else if isNoticeShown {
                TurnStage(hasTitle: false, hasLanded: true, pullDown: openPager) {
                    EmptyView()
                } answer: {
                    Notices()
                }
                .transition(Motion.goesAway)
            } else if let current = currentTurn {
                stage(current.turn).id(current.id).transition(Motion.goesAway)
            } else {
                home.transition(Motion.goesAway)
            }
        }
        .motion(Motion.turn, value: currentTurn?.id)
        .motion(Motion.turn, value: isPagerOpen)
        .motion(Motion.turn, value: isNoticeShown)
        .padding(.top, topHeight).padding(.bottom, fieldHeight)
        // A new turn closes earlier turns, and so does Life going out of reach (its turn).
        .onChange(of: currentTurn?.id) { isPagerOpen = false }
        // Life answered his turn about an item: the screen has moved to it.
        .onChange(of: life.toldTurn == nil) { if life.toldTurn == nil { life.telling = nil } }
        .onChange(of: life.isOutOfReach) { if life.isOutOfReach { isPagerOpen = false } }
    }

    private func openPager() {
        if !thread.entries.isEmpty { isPagerOpen = true }
    }

    /// The opening screen, centred in the height; the turn before peeks at the top as one faded line, his words, when
    /// there is one: a pull or a tap opens earlier turns.
    private var home: some View {
        // Above the opening, never over it: the thread layers nothing (`OutsideThread`).
        VStack(spacing: 0) {
            if let before = thread.entries.last(where: { !$0.words.isEmpty }) {
                Button(action: openPager) {
                    Text(before.words).font(.metaStrong).foregroundStyle(Palette.faint).lineLimit(1)
                        .padding(.horizontal, Metrics.Spacing.l)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Opens earlier turns")
            }
            GeometryReader { geo in
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) { openingRows }
                        .padding(.horizontal, Metrics.Spacing.l)
                        .frame(maxWidth: .infinity, minHeight: geo.size.height, alignment: .leading)
                }
                .pulls(.top, openPager)
            }
        }
    }

    @ViewBuilder private func stage(_ turn: Turn) -> some View {
        switch turn {
        case .brought(let ref):
            if let ask = life.ask(ref) {
                TurnStage(hasTitle: false, hasLanded: true, pullDown: openPager) {
                    EmptyView()
                } answer: {
                    ItemRow(ask: ask, startsOpen: true, isBrought: true)
                }
            }
        case .row(let row):
            let entry = row.entry
            TurnStage(
                hasTitle: row.hasQuestion, hasLanded: entry.phase != .sending && entry.phase != .waiting,
                isOneIdea: thread.live[entry.id] == nil
                    && entry.answer.map { AnswerView.isOneIdea(AnswerPart.parts(of: $0, sent: Set(entry.checked))) }
                        == true,
                pullDown: openPager
            ) {
                question(of: entry, step: .question)
            } answer: {
                turnAnswer(row) { _ in openPager() }
            }
        }
    }

    /// An earlier turn as a page: when, his words, then the turn as it shows.
    private func earlierPage(_ row: Row) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text(
                "\(dayName(row.entry.at, zone: row.entry.timeZone)) \(row.entry.at.clock(in: calendar.atZone(row.entry.timeZone).timeZone))"
            ).font(.meta).foregroundStyle(Palette.faint)
            if row.hasQuestion { question(of: row.entry, step: .profileName) }
            turnAnswer(row) { _ in }.environment(\.answerHeadline, .header)
        }
    }

    // MARK: Threaded

    private var threaded: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    let turns = rows { _ in true }
                    let dates = turns.map { ($0.entry.at, $0.entry.timeZone) }
                    if opening.earlierDay(of: dates, calendar: calendar) != nil {
                        Button {
                            // What was at the top stays where it is: the day before grows above it.
                            let top = rows.first?.id
                            opening.showEarlier(of: dates, calendar: calendar)
                            seenRows = 0
                            if let top { Task { proxy.scrollTo(top, anchor: .top) } }
                        } label: {
                            TintPill(title: "Show earlier")
                        }
                        .buttonStyle(.plain).frame(maxWidth: .infinity).frame(minHeight: Metrics.tapTarget)
                    }
                    let all = turns.filter { opening.isShown($0.entry.at) }
                    let at = opening.at ?? .distantPast
                    let history = all.filter { $0.entry.at < at }
                    ForEach(Array(history.enumerated()), id: \.element.id) { i, row in
                        let previous = i == 0 ? nil : history[i - 1].entry
                        ForEach(greetings(after: previous?.at, upTo: row.entry.at), id: \.self) { mark($0.clock) }
                        rowView(row, after: previous.map { calendar.dayOf($0.at, zone: $0.timeZone) }, proxy: proxy)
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
                        broughtRows(after: previous, upTo: row.entry.at)
                        // In mix, the last turn is a page at least the screen tall, his ask at its top.
                        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                            rowView(
                                row,
                                after: previous.map {
                                    calendar.dayOf($0, zone: i == 0 ? nil : sitting[i - 1].entry.timeZone)
                                }, proxy: proxy)
                        }
                        .frame(minHeight: layout == .mix && i == sitting.count - 1 ? pageHeight : nil, alignment: .top)
                    }
                    broughtRows(after: sitting.last?.entry.at ?? opening.at, upTo: nil)
                    // An ask he was sent to (a notification, a link) that is no row above: Life brings it to the bottom,
                    // unfolded with its answers.
                    if let ask = focusedAsk, row(of: ask.ref) == nil { ItemRow(ask: ask).id(ask.ref) }
                    // Life out of reach: one notice at the end, where he reads (the prototype's `.sys`).
                    Notices()
                    Color.clear.frame(height: Self.endMark).id("end")
                }
                .motion(seenRows == 0 ? nil : Motion.rise, value: rows.map(\.id))
                .onChange(of: rows.count, initial: true) { seenRows = rows.count }
                .padding(.horizontal, Metrics.Spacing.l).padding(.top, Metrics.Spacing.l).padding(
                    .bottom, Self.bottomMargin
                )
            }
            // A short thread rests just above the field: a safe-area padding, which the bottom anchor respects
            // (content margins are ignored for content shorter than the view).
            .safeAreaPadding(.bottom, fieldHeight)
            // The thread starts below the top bar and is cut there: nothing shows under the count or the buttons (the
            // prototype's `.thread`, `top` under the bar, `overflow: hidden`).
            .clipped()
            .padding(.top, topHeight)
            .defaultScrollAnchor(.bottom)
            // The keyboard shrinks the thread from below: its bottom stays where it was.
            .defaultScrollAnchor(.bottom, for: .sizeChanges)
            .scrollDismissesKeyboard(.interactively)
            .onScrollGeometryChange(for: Bool.self) {
                $0.visibleRect.maxY >= $0.contentSize.height - Metrics.listRow
            } action: {
                isNearEnd = $1
            }
            // A drag that ends away from the end stops following; one that ends at it follows again. Growth never counts.
            .onScrollPhaseChange { old, new in
                if new == .idle, old == .interacting || old == .decelerating { followsEnd = isNearEnd }
            }
            // His own ask goes to the end whatever he was reading; a late reply or a new card only when he is there.
            .onChange(of: thread.entries.count) {
                // His turn about an item: the thread stays where it is until Life answers.
                if life.toldTurn != nil { return }
                if let ask = thread.entries.last, ask.phase == .sending {
                    // His ask opens its turn at the top, once the keyboard has gone: the answer comes in under it.
                    followsEnd = false
                    Task {
                        try? await Task.sleep(for: .milliseconds(400))
                        Motion.animate { proxy.scrollTo(ask.id, anchor: .top) }
                    }
                } else if followsEnd, isScrollable {
                    proxy.scrollTo("end", anchor: .bottom)
                }
            }
            // Life answered his turn about an item: the thread goes down to his turn and the answer.
            .onChange(of: life.toldTurn == nil) {
                guard life.toldTurn == nil, let words = life.telling?.sent else { return }
                life.telling = nil
                if let turn = thread.entries.last(where: { $0.words == words }) {
                    Motion.animate { proxy.scrollTo(turn.id, anchor: .top) }
                }
            }
            // The keyboard or the field growing shrinks the view from below: at the end, it stays at the end.
            .onChange(of: fieldHeight) { if followsEnd, isScrollable { proxy.scrollTo("end", anchor: .bottom) } }
            .onScrollGeometryChange(for: Bool.self) {
                $0.contentSize.height > $0.containerSize.height
            } action: { _, new in
                isScrollable = new
                // A short thread overflowing for the first time follows the end.
                if new, followsEnd { proxy.scrollTo("end", anchor: .bottom) }
            }
            // A growing answer follows the end, once there is something to scroll.
            .onChange(of: thread.live) { if followsEnd, isScrollable { proxy.scrollTo("end", anchor: .bottom) } }
            .onScrollGeometryChange(for: CGFloat.self) {
                // The visible height (the field and the keyboard are outside it), less the end mark, its spacing and
                // the bottom margin under the last turn.
                $0.containerSize.height - Self.endMark - Metrics.Spacing.m - Self.bottomMargin
            } action: { _, height in
                pageHeight = max(height, 0)
                if followsEnd, isScrollable { proxy.scrollTo("end", anchor: .bottom) }
            }
            // Opened clean: the greeting at the top.
            .onChange(of: opening.at, initial: true) { Task { proxy.scrollTo(Self.greeting, anchor: .top) } }
            // The notice and its settings land at the end, where he reads (the prototype scrolls to them).
            .onChange(of: life.isOutOfReach) {
                guard life.isOutOfReach else { return }
                Task {
                    try? await Task.sleep(for: .milliseconds(400))
                    Motion.animate { proxy.scrollTo("end", anchor: .bottom) }
                }
            }
            // An ask he opens is brought fully into view above the field, once it has unfolded.
            .onChange(of: life.opened) {
                openedAt = life.opened == nil ? nil : life.now()
                guard let ref = life.opened else { return }
                Task {
                    try? await Task.sleep(for: .milliseconds(400))
                    Motion.animate { proxy.scrollTo(ref, anchor: .bottom) }
                }
            }
            // A card still growing after that (its clips, its people, an answer's words) is brought up again, so its
            // answers never stay under the field.
            .onScrollGeometryChange(for: CGFloat.self) {
                $0.contentSize.height
            } action: { old, new in
                guard new > old, let ref = life.opened, let openedAt, life.now().timeIntervalSince(openedAt) < 3
                else { return }
                proxy.scrollTo(ref, anchor: .bottom)
            }
            .onChange(of: life.focused) {
                guard let ref = life.focused else { return }
                // On screen already: scroll to its row (it unfolds itself); else it was brought to the bottom.
                if let id = row(of: ref) {
                    proxy.scrollTo(id, anchor: .center)
                } else {
                    proxy.scrollTo("end", anchor: .bottom)
                }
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
            if let live {
                // While Life works, one quiet step line under his words; the answer lands whole once it is done (29 Nov).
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
                Text(entry.failure).foregroundStyle(Palette.muted)
            } else if entry.phase == .stopped {
                Text("Stopped").font(.line).foregroundStyle(Palette.muted)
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
                Text(origin.words).font(.line).foregroundStyle(Palette.muted).lineLimit(2)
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
