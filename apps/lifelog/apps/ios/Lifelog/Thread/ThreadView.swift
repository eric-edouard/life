import LifeConnector
import SwiftUI

/// The opening screen and the conversation in one scroll view.
struct ThreadView: View {
    let thread: LifeThread
    let screen: MainSessionScreen
    let actions: BlockActions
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
    @State private var paused = false
    @State private var viewport: CGFloat = 0
    @State private var measuredAnswer: AnswerFrame?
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
        let late = thread.entries.flatMap { origin in
            (origin.entry.map { thread.lateReplies(to: $0) } ?? [])
                .map { Row(entry: $0, origin: origin) }
        }
        return (thread.entries.map { Row(entry: $0) } + late).enumerated()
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
    private struct AnswerFrame: Equatable {
        let id: UUID
        let rect: CGRect
    }

    private struct Destination: Equatable {
        let id: UUID
        let offset: CGFloat
        let edge: ThreadScroll
    }

    private var destination: Destination? {
        guard let size = measuredAnswer, size.id == latestID,
            let edge = ThreadScroll.answer(height: size.rect.height, viewport: viewport, paused: paused)
        else { return nil }
        let offset = edge == .top ? size.rect.minY : size.rect.maxY - viewport
        return Destination(id: size.id, offset: offset, edge: edge)
    }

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
        Text(words).font(.threadCaption).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity).accessibilityAddTraits(.isHeader)
    }

    /// A row of the thread, after its day's name when it starts a day (`previous`: the row before it, if any).
    @ViewBuilder private func rowView(_ row: Row, after previous: Date?, proxy: ScrollViewProxy) -> some View {
        let entry = row.entry
        if previous.map({ !calendar.isDate($0, inSameDayAs: entry.at) }) ?? true {
            mark(dayName(entry.at)).padding(.top, previous == nil ? 0 : Metrics.Spacing.s)
        }
        VStack(alignment: .leading, spacing: Metrics.Spacing.threadSpeakerGap) {
            if row.hasQuestion {
                ThreadTurnQuestion(
                    words: entry.words,
                    state: entry.phase == .waiting ? .waiting : entry.phase == .failed ? .failed : .sent,
                    reaction: entry.lifeReaction.flatMap(Reaction.init(rawValue:))
                ) { thread.askAgain(entry.id, screen: screen) }
                .id(entry.id)
            }
            Group {
                if let origin = row.origin {
                    LateReplyView(late: entry, origin: origin, actions: actions) {
                        proxy.scrollTo(origin.id, anchor: .top)
                    }
                } else {
                    EntryView(entry: entry, live: thread.live[entry.id], thread: thread, actions: actions)
                }
            }
            .id(AnswerID(entry.id))
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .named("threadContent"))
            } action: { rect in
                if row.id == latestID { measuredAnswer = AnswerFrame(id: row.id, rect: rect) }
            }
        }
    }

    private struct AnswerID: Hashable {
        let id: UUID
        init(_ id: UUID) { self.id = id }
    }

    /// Earlier openings' greetings between `after` and `upTo`, kept only as their time.
    private func greetings(after: Date?, upTo: Date) -> [Date] {
        opening.earlierGreetings.filter { d in opening.isShown(d) && (after.map { d > $0 } ?? true) && d < upTo }
    }

    /// Today and yesterday by name, else the weekday and date.
    private func dayName(_ day: Date) -> String {
        if calendar.isDateInToday(day) { return String(localized: "Today") }
        if calendar.isDateInYesterday(day) { return String(localized: "Yesterday") }
        return day.formatted(.dateTime.weekday(.wide).day().month())
    }

    var body: some View {
        threaded
            // At launch, or back after five minutes away, the screen opens clean; back sooner, nothing changes.
            .onChange(of: scenePhase, initial: true) { _, phase in
                if phase == .background { opening.left(at: life.now()) }
                guard phase == .active, opening.came(at: life.now()) else { return }
                showsMore = false
                if let read = life.items.value { opening.take(read, at: life.now()) }
            }
            // An ask Life brings is unfolded at the bottom: brought fully into view above the field.
            .onChange(of: opening.brought.last?.ref) { if let ref = opening.brought.last?.ref { life.opened = ref } }
            // A new ask lands at the bottom: after every row already there.
            .onChange(of: life.items.value) {
                guard let read = life.items.value else { return }
                opening.take(read, at: max(life.now(), thread.entries.last?.at ?? .distantPast))
            }
            .onChange(of: latestID == nil && focusedAsk == nil && opening.brought.isEmpty, initial: true) {
                isOpeningShown = latestID == nil && focusedAsk == nil && opening.brought.isEmpty
            }
    }

    // Keep the most recent exchange reachable on launch, underneath the greeting.
    private var latestID: UUID? { rows.last?.id }

    private var threaded: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    let all = rows
                    let at = opening.at ?? .distantPast
                    let resumed = all.last { $0.entry.at < at }
                    let dates = all.filter { $0.id != resumed?.id }.map(\.entry.at)
                    if opening.earlierDay(of: dates, calendar: calendar) != nil {
                        Button {
                            paused = true
                            let top = rows.first(where: { opening.isShown($0.entry.at) })?.id
                            opening.showEarlier(of: dates, calendar: calendar)
                            if let top { Task { proxy.scrollTo(top, anchor: .top) } }
                        } label: {
                            TintPill(title: "Show earlier")
                        }
                        .buttonStyle(.plain).frame(maxWidth: .infinity).frame(minHeight: Metrics.tapTarget)
                    }
                    let history = all.filter {
                        opening.isShown($0.entry.at) && $0.entry.at < at && $0.id != resumed?.id
                    }
                    ForEach(Array(history.enumerated()), id: \.element.id) { i, row in
                        let previous = i == 0 ? nil : history[i - 1].entry.at
                        ForEach(greetings(after: previous, upTo: row.entry.at), id: \.self) { mark($0.clock) }
                        rowView(row, after: previous, proxy: proxy)
                            .padding(.top, i == 0 ? 0 : Metrics.Spacing.threadTurnGap - Metrics.Spacing.m)
                    }
                    if opening.at != nil {
                        ForEach(greetings(after: history.last?.entry.at, upTo: at), id: \.self) { mark($0.clock) }
                        // Under what Show earlier brought back, this sitting starts at its day and time.
                        if let last = history.last?.entry.at {
                            if !calendar.isDate(last, inSameDayAs: at) { mark(dayName(at)) }
                            mark(at.clock)
                        }
                        openingRows
                    }
                    let sitting = all.filter { $0.id == resumed?.id || !($0.entry.at < at) }
                    ForEach(Array(sitting.enumerated()), id: \.element.id) { i, row in
                        let previous = i == 0 ? opening.at : sitting[i - 1].entry.at
                        broughtRows(after: previous, upTo: row.entry.at)
                        rowView(row, after: previous, proxy: proxy)
                            .padding(.top, i == 0 ? 0 : Metrics.Spacing.threadTurnGap - Metrics.Spacing.m)
                    }
                    broughtRows(after: sitting.last?.entry.at ?? opening.at, upTo: nil)
                    // An ask he was sent to (a notification, a link) that is no row above: Life brings it to the bottom,
                    // unfolded with its answers.
                    if let ask = focusedAsk, row(of: ask.ref) == nil { ItemRow(ask: ask).id(ask.ref) }
                    // Life out of reach: one notice at the end, where he reads (the prototype's `.sys`).
                    Notices()
                }
                .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.l)
                .coordinateSpace(name: "threadContent")
            }
            .clipped()
            .padding(.top, topHeight).padding(.bottom, fieldHeight)
            .defaultScrollAnchor(.bottom, for: .alignment)
            .scrollDismissesKeyboard(.interactively)
            .onScrollGeometryChange(for: CGFloat.self) {
                $0.containerSize.height
            } action: { _, height in
                viewport = height
            }
            .onScrollPhaseChange { _, phase in
                if phase == .interacting { paused = true }
            }
            .onChange(of: thread.latestSend?.key) {
                paused = false
                if let send = thread.latestSend { proxy.scrollTo(send.id, anchor: .bottom) }
            }
            .onChange(of: destination, initial: true) { _, destination in
                guard let destination else { return }
                proxy.scrollTo(AnswerID(destination.id), anchor: destination.edge == .top ? .top : .bottom)
            }
            .onChange(of: life.toldTurn == nil) { if life.toldTurn == nil { life.telling = nil } }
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
            if let live, !live.parts.isEmpty {
                AnswerView(parts: live.parts, actions: actions)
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
