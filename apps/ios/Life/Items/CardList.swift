import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// A list of asks as text-first links (`ItemRow`, every voice in one `VoicesRow`, an `items` block's matter a
/// `MatterLinkRow`): the one list every run of asks goes through (an `items` block,
/// a matter's or a profile's asks), so rows sit the same distance apart everywhere. `more` asks held back end it
/// as one pill, "Show N more" (plus a muted remaining count when `moreLeft > more`); its tap is `showMore`, and once
/// shown "Show less" folds them back (`showLess`). A tap opens the ask's full-screen view; a card never unfolds in the
/// thread.
struct CardList: View {
    let rows: [CardRow]
    var isOnTheirMatter = false
    /// How many rows the next "Show N more" tap reveals.
    var more = 0
    /// Total rows still hidden behind the pill; when larger than `more`, shows a muted "\(moreLeft) left" count.
    var moreLeft = 0
    var showMore: () -> Void = {}
    /// Set once the held-back asks are shown when no pinned section header owns "Show less".
    var showLess: (() -> Void)?
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<Matter>.self) private var matters
    @Environment(ThreadRequests.self) private var cards
    @Environment(\.isInThread) private var isInThread
    @Environment(\.threadRequestSpace) private var requestSpace

    private func ask(for ref: String) -> RequestThreadItem? {
        isOnTheirMatter ? cards.askOnAMatter(ref) : cards.ask(ref)
    }

    private func threadVolume(for resolved: [CardRow]) -> [String: ThreadRequestVolume.Entry] {
        guard isInThread || isOnTheirMatter else { return [:] }
        var items: [ThreadRequestVolume.Item] = []
        var otherRows = 0
        for row in resolved {
            switch row {
            case .ask(let ref):
                guard let ask = ask(for: ref) else { continue }
                let isDiscarded: Bool =
                    ask.requestForOwner.map {
                        life.isDraftDiscarded($0.ref, cardVersion: $0.cardVersion, options: $0.options)
                    } ?? false
                let presentation = ThreadRequestPresentation.evaluate(
                    ask: ask,
                    latestRef: ref,
                    isWithdrawn: cards.isWithdrawn(ask.ref),
                    isQueued: cards.isQueued(ask.ref),
                    isDiscarded: isDiscarded
                )
                items.append(ThreadRequestVolume.Item(ask: ask, presentation: presentation))
            case .voices, .people, .matter:
                otherRows += 1
            }
        }
        let entries: [ThreadRequestVolume.Entry] =
            if isOnTheirMatter {
                ThreadRequestVolume.planForMatter(items: items)
            } else {
                ThreadRequestVolume.plan(
                    items: items,
                    otherRowsCount: otherRows,
                    isIndependentRun: false,
                    space: requestSpace
                )
            }
        return Dictionary(entries.map { ($0.ref, $0) }) { first, _ in first }
    }

    var body: some View {
        let resolved = CardRow.resolved(rows, latestRef: cards.latestRef(from:))
        let volumeByRef = threadVolume(for: resolved)
        if !resolved.isEmpty {
            VStack(alignment: .leading, spacing: isInThread ? Metrics.Spacing.row : Metrics.Spacing.xs) {
                rowViews(resolved, volumeByRef: volumeByRef)
                if more > 0 {
                    Button(action: showMore) {
                        if moreLeft > more {
                            TintPill(title: "Show \(more) more", detail: PhoneCopy.moreLeft(moreLeft))
                        } else {
                            TintPill(title: "Show \(more) more")
                        }
                    }
                    .buttonStyle(.plain)
                    .frame(minHeight: Metrics.tapTarget)
                } else if let showLess {
                    Button(action: showLess) { TintPill(title: PhoneCopy.showLess) }
                        .buttonStyle(.plain)
                        .frame(minHeight: Metrics.tapTarget)
                }
            }
            // Room between the words around it and its cards.
            .padding(.vertical, isInThread ? Metrics.Spacing.xs : 0)
            // A matter's row draws once its page is read, as an ask's row once the thread is.
            .task(id: resolved) { await readMatters(in: resolved) }
            .onChange(of: life.isOutOfReach) { _, isOutOfReach in
                if !isOutOfReach { refreshMatters(in: resolved) }
            }
        }
    }

    private func deadlineDay(for row: CardRow) -> PersonNow.Top.Day? {
        guard case .ask(let ref) = row, let deadline = ask(for: ref)?.requestForOwner?.deadline else { return nil }
        return PersonNow.Top.Day(date: deadline)
    }

    @ViewBuilder private func rowViews(
        _ resolved: [CardRow],
        volumeByRef: [String: ThreadRequestVolume.Entry]
    ) -> some View {
        let openCount = resolved.reduce(0) { count, row in
            switch row {
            case .voices, .people: count + 1
            case .ask(let ref): count + (ask(for: ref)?.isAnswerable == true ? 1 : 0)
            case .matter: count
            }
        }
        let soloOpen = openCount == 1
        if isOnTheirMatter {
            let days = resolved.map(deadlineDay(for:))
            let hasAnyDay = days.contains { $0 != nil }
            LabelledRows(count: resolved.count, hasLabels: hasAnyDay, alignment: .topLeading) { n in
                if let day = days[n] {
                    DayNumeral(day: day, isProminent: true)
                } else {
                    Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
                }
            } words: { n in
                if let day = days[n] {
                    rowView(resolved[n], volumeByRef: volumeByRef, isSoloOpen: soloOpen)
                        .accessibilityElement(children: .contain)
                        .accessibilityLabel("Due \(day.spoken())")
                } else {
                    rowView(resolved[n], volumeByRef: volumeByRef, isSoloOpen: soloOpen)
                }
            }
        } else {
            ForEach(resolved, id: \.self) { row in
                rowView(row, volumeByRef: volumeByRef, isSoloOpen: soloOpen)
            }
        }
    }

    @ViewBuilder private func rowView(
        _ row: CardRow,
        volumeByRef: [String: ThreadRequestVolume.Entry],
        isSoloOpen: Bool
    ) -> some View {
        switch row {
        case .voices: VoicesRow(isSoloOpen: isSoloOpen).appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
        case .people(let refs): PeopleRow(refs: refs).appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
        case .ask(let ref):
            // A matter page's rows include its own checks, which the thread's read never lists.
            if let ask = ask(for: ref) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    askRowView(ask, volume: volumeByRef[ask.ref], isSoloOpen: isSoloOpen)
                }
                .settlesInPlace(ask.state)
                .appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
            }
        case .matter(let id):
            if let matter = matters[id].value?.row {
                MatterLinkRow(matter: matter).appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
            }
        }
    }

    @ViewBuilder private func askRowView(
        _ ask: RequestThreadItem,
        volume: ThreadRequestVolume.Entry?,
        isSoloOpen: Bool
    ) -> some View {
        if (isInThread || isOnTheirMatter), let card = ask.requestForOwner, let volume {
            switch volume.presentation {
            case .inlineDraft(let info):
                GroupedThreadDraftRow(
                    ask: ask, card: card, info: info, plannedMode: volume.mode, isOnTheirMatter: isOnTheirMatter,
                    isSoloOpen: isSoloOpen
                )
                .appears(Motion.replaces, reduced: Motion.replaces)
            case .inlineAction(let info):
                GroupedThreadActionRow(
                    ask: ask, card: card, info: info, plannedMode: volume.mode, isOnTheirMatter: isOnTheirMatter,
                    isSoloOpen: isSoloOpen
                )
                .appears(Motion.replaces, reduced: Motion.replaces)
            case .row:
                ItemRow(ask: ask, isOnTheirMatter: isOnTheirMatter, isSoloOpen: isSoloOpen)
                    .appears(Motion.replaces, reduced: Motion.replaces)
            }
        } else {
            ItemRow(ask: ask, isOnTheirMatter: isOnTheirMatter, isSoloOpen: isSoloOpen)
        }
    }

    /// Reads each matter row's page not yet read.
    private func readMatters(in resolved: [CardRow]) async {
        for case .matter(let id) in resolved where matters[id].value == nil {
            await life.refreshMatter(id)
        }
    }
    private func refreshMatters(in resolved: [CardRow]) { Task { await readMatters(in: resolved) } }
}
