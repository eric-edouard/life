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

    private var resolvedRows: [CardRow] {
        CardRow.resolved(rows, latestRef: cards.latestRef(from:))
    }

    var body: some View {
        if !resolvedRows.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                rowViews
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
            .clipped()
            // A matter's row draws once its page is read, as an ask's row once the thread is.
            .task(id: resolvedRows) { await readMatters() }
            .onChange(of: life.isOutOfReach) { _, isOutOfReach in
                if !isOutOfReach { refreshMatters() }
            }
        }
    }

    @ViewBuilder private var rowViews: some View {
        ForEach(resolvedRows, id: \.self) { row in
            switch row {
            case .voices: VoicesRow().appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
            case .people(let refs): PeopleRow(refs: refs).appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
            case .ask(let ref):
                // A matter page's rows include its own checks, which the thread's read never lists.
                if let ask = isOnTheirMatter ? cards.askOnAMatter(ref) : cards.ask(ref) {
                    askRowView(ask)
                        .appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
                }
            case .matter(let id):
                if let matter = matters[id].value?.row {
                    MatterLinkRow(matter: matter).appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
                }
            }
        }
    }

    @ViewBuilder private func askRowView(_ ask: RequestThreadItem) -> some View {
        let isDiscarded: Bool =
            ask.requestForOwner.map {
                life.isDraftDiscarded($0.ref, cardVersion: $0.cardVersion, options: $0.options)
            } ?? false
        if isInThread, !isOnTheirMatter, let card = ask.requestForOwner {
            switch ThreadRequestPresentation.evaluate(
                ask: ask,
                latestRef: cards.latestRef(from: ask.ref),
                isWithdrawn: cards.isWithdrawn(ask.ref),
                isQueued: cards.isQueued(ask.ref),
                isDiscarded: isDiscarded
            ) {
            case .inlineDraft(let info):
                GroupedThreadDraftRow(ask: ask, card: card, info: info)
            case .inlineAction(let info):
                GroupedThreadActionRow(ask: ask, card: card, info: info)
            case .row:
                ItemRow(ask: ask, isOnTheirMatter: isOnTheirMatter)
            }
        } else {
            ItemRow(ask: ask, isOnTheirMatter: isOnTheirMatter)
        }
    }

    /// Reads each matter row's page not yet read.
    private func readMatters() async {
        for case .matter(let id) in resolvedRows where matters[id].value == nil {
            await life.refreshMatter(id)
        }
    }
    private func refreshMatters() { Task { await readMatters() } }
}
