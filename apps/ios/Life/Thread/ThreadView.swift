import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// The Life tab's conversation: one continuous, bottom-anchored chat of the turns `ThreadTimeline` works out, older
/// history read as he scrolls up (`LifeThread.loadEarlier`). His asks waiting on him live in the Inbox tab.
struct ThreadView: View {
    let thread: LifeThread
    @Binding var isInterviewShown: Bool
    @State private var position = ScrollPosition(idType: UUID.self)
    @State private var isAtBottom = true
    @Environment(\.designCatalog) private var catalog
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.calendar) private var calendar
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    /// A quick answer is sent as his words.
    private var actions: BlockActions {
        BlockActions(say: { words in
            let screen = life.cards.threadScreen(onTop: door?.askPages ?? [])
            return thread.ask(words, screen: screen) != nil
        })
    }

    /// How many of the oldest turns ask for the page before them as they appear: a fling up meets turns, not the edge.
    private static let earlierAt = 5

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

    @ViewBuilder private func line(_ line: ThreadTimeline.Line, index: Int, of timeline: ThreadTimeline) -> some View {
        switch line {
        case .turn(let turn, let day, let isDayApart, let isApart):
            VStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {
                if let day { mark(day).padding(.top, isDayApart ? Metrics.Spacing.s : Metrics.Spacing.zero) }
                turnView(turn, isLatest: turn.id == timeline.latest)
            }
            .padding(
                .top,
                isApart ? catalog.number("thread.turnGap") - catalog.number("thread.itemGap") : Metrics.Spacing.zero
            )
            .id(turn.id)
            .onAppear {
                if index < Self.earlierAt, thread.hasEarlier { Task { await thread.loadEarlier() } }
            }
        }
    }

    /// His ask's bubble (none on a late reply or a tapped quick edit), then what Life does and says. Only the latest
    /// turn's questions can be answered: an earlier one's are stale once he has said more.
    private func turnView(_ turn: ThreadTimeline.Turn, isLatest: Bool) -> some View {
        let entry = turn.entry
        let actions = isLatest ? actions : BlockActions()
        return VStack(alignment: .leading, spacing: catalog.number("thread.speakerGap")) {
            if turn.hasQuestion {
                ThreadTurnQuestion(
                    words: entry.words, files: entry.files ?? [],
                    state: entry.phase == .waiting
                        ? .waiting : entry.phase == .failed && !entry.isInterrupted ? .failed : .sent,
                    reaction: entry.lifeReaction.flatMap(Reaction.init(rawValue:))
                ) { thread.askAgain(entry.id, screen: life.cards.threadScreen(onTop: door?.askPages ?? [])) }
                .transition(.identity)
            }
            if let origin = turn.origin {
                LateReplyView(late: entry, origin: origin, actions: actions) {
                    thread.scroll.go(.entry(origin.id))
                }
            } else if let response = turn.response {
                EntryView(entry: response, thread: thread, isLatest: isLatest, actions: actions)
            }
        }
    }

    /// Nothing said yet: the setup interview's question on a first run, else a calm mark.
    @ViewBuilder private var empty: some View {
        if onboarding.record.isBegun, let step = onboarding.next, step == .setupInterview {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                MarkdownView(text: step.why + " **" + step.question + "**", isAnswer: true)
                    .fixedSize(horizontal: false, vertical: true)
                    .onScrollVisibilityChange(threshold: 0.5) { isInterviewShown = $0 }
                    .onDisappear { isInterviewShown = false }
                AnswerPills(
                    answers: [.init(UICopy.later)], hasLater: false, isOneRow: true, identify: AID.onboarding,
                    say: { _ in
                        isInterviewShown = false
                        onboarding.answer(.setupInterview, isLeft: true)
                    })
            }
            .appears(Motion.arrives)
        } else if life.cards.read.value != nil {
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

    /// Bottom-anchored when at the bottom, when prepending earlier history, or while scrolling history at rest;
    /// top-anchored when scrolled up during live streaming or a background arrival below so nothing below moves him.
    private var keepsBottomOnSizeChange: Bool {
        isAtBottom || thread.isLoadingEarlier || (thread.keepsBottomOnGrowth && !thread.isWorking)
    }

    var body: some View {
        let timeline = thread.timeline(calendar: calendar)
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {
                // The top of what is held, reached: the page before it, at once, and again while it stays in sight.
                if thread.hasEarlier {
                    Color.clear.frame(height: Metrics.Spacing.hairlineGap)
                        // Its own task: scrolling the sentinel away never cancels a read under way.
                        .task(id: thread.historyCursor) { Task { await thread.loadEarlier() } }
                }
                if thread.isLoadingEarlier {
                    Spinner(size: .small).frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.m)
                }
                if timeline.lines.isEmpty, thread.pendingSpokenWake == nil { empty }
                ForEach(Array(timeline.lines.enumerated()), id: \.element.id) { index, item in
                    line(item, index: index, of: timeline)
                }
                if let wake = thread.pendingSpokenWake {
                    VStack(alignment: .leading, spacing: catalog.number("thread.speakerGap")) {
                        ThreadTurnQuestion(words: "Hey Life…", state: .waiting)
                        HStack(spacing: Metrics.Spacing.xs) {
                            ProgressView().controlSize(.mini).tint(Palette.muted)
                            Text("On it…").font(.threadCaption).foregroundStyle(Palette.muted)
                        }
                    }
                    .id(wake.id)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                }
                Notices()
            }
            .scrollTargetLayout()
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
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .scrollBounceBehavior(.always, axes: .vertical)
        .scrollDismissesKeyboard(.interactively)
        .scrollPosition($position)
        // Opened at the newest. Growth keeps the edge it didn't happen at still: an earlier page above never moves what
        // he reads, at the bottom an answer streaming in keeps it there, and scrolled up nothing below moves him.
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .alignment)
        .defaultScrollAnchor(keepsBottomOnSizeChange ? .bottom : .top, for: .sizeChanges)
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.visibleRect.maxY >= geometry.contentSize.height - Metrics.tapTarget
        } action: { _, isAtBottom in
            self.isAtBottom = isAtBottom
            thread.isAtBottom = isAtBottom
            if isAtBottom { thread.keepsBottomOnGrowth = true }
        }
        // His finger on the page: if scrolled up while an answer streams, `keepsBottomOnSizeChange` switches to `.top`
        // at once; scrolling history at rest keeps `.bottom` so lazy rows and earlier pages above never shift his view.
        .onScrollPhaseChange { _, phase in
            if phase == .interacting { thread.keepsBottomOnGrowth = isAtBottom || !thread.isWorking }
        }
        .onChange(of: thread.scroll.jump, initial: true) { _, jump in
            guard let jump else { return }
            switch jump.target {
            case .bottom:
                thread.keepsBottomOnGrowth = true
                position.scrollTo(edge: .bottom)
                thread.scroll.clear(jump.token)
            case .entry(let id):
                Task {
                    // A row that just entered the tree needs a beat before a scroll can land on it.
                    try? await Task.sleep(for: .milliseconds(80))
                    Motion.animate(Motion.standard) { position.scrollTo(id: id, anchor: .center) }
                    thread.scroll.clear(jump.token)
                }
            }
        }
        .onChange(of: thread.pendingSpokenWake) { _, wake in
            guard wake != nil else { return }
            thread.keepsBottomOnGrowth = true
            position.scrollTo(edge: .bottom)
        }
        .timesFirstRender("thread", ready: life.cards.read.value != nil, rows: thread.entries.count)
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
