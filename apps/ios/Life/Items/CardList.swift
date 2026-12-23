import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// A list of asks as text-first links (`ItemRow`, every voice in one `VoicesRow`, an `items` block's matter a
/// `MatterLinkRow`): the one list every run of asks goes through (Inbox's parts, an `items`
/// block, a matter's or a profile's asks), so rows sit the same distance apart everywhere. `more` asks held back end it
/// as one pill, "Show N more" (plus a muted remaining count when `moreLeft > more`); its tap is `showMore`, and once
/// shown "Show less" folds them back (`showLess`). A tap opens the ask's full-screen view; a card never unfolds in the
/// thread.
struct CardList: View {
    struct Subsection: Equatable {
        let title: String
        let rows: [CardRow]
    }

    let rows: [CardRow]
    /// Optional labeled subsections rendered in order instead of a flat list (used by "Done, or still on?" in both
    /// folded and expanded states to split "Looks done" and "Still open").
    var sections: [Subsection]? = nil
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

    var body: some View {
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                if let sections, !sections.isEmpty {
                    ForEach(Array(sections.enumerated()), id: \.offset) { index, section in
                        if !section.rows.isEmpty {
                            Text(section.title)
                                .font(.heading)
                                .foregroundStyle(Palette.muted)
                                .padding(.top, index == 0 ? Metrics.Spacing.xs : Metrics.Spacing.l)
                                .accessibilityAddTraits(.isHeader)
                            rowViews(section.rows)
                        }
                    }
                } else {
                    rowViews(rows)
                }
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
            .task(id: rows) { await readMatters() }
            .onChange(of: life.isOutOfReach) { _, isOutOfReach in
                if !isOutOfReach { refreshMatters() }
            }
        }
    }

    @ViewBuilder private func rowViews(_ rows: [CardRow]) -> some View {
        ForEach(rows, id: \.self) { row in
            switch row {
            case .voices: VoicesRow().appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
            case .people(let refs): PeopleRow(refs: refs).appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
            case .ask(let ref):
                // A matter page's rows include its own checks, which the thread's read never lists.
                if let ask = isOnTheirMatter ? cards.askOnAMatter(ref) : cards.ask(ref) {
                    ItemRow(ask: ask, isOnTheirMatter: isOnTheirMatter)
                        .appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
                }
            case .matter(let id):
                if let matter = matters[id].value?.row {
                    MatterLinkRow(matter: matter).appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
                }
            }
        }
    }

    /// Reads each matter row's page not yet read.
    private func readMatters() async {
        for case .matter(let id) in rows where matters[id].value == nil {
            await life.refreshMatter(id)
        }
    }
    private func refreshMatters() { Task { await readMatters() } }
}
