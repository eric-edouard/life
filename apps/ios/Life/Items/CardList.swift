import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// A list of asks as text-first links (`ItemRow`, every voice in one `VoicesRow`, an `items` block's matter a
/// `MatterLinkRow`): the one list every run of asks goes through (the opening's parts, what Life brought, an `items`
/// block, a matter's or a profile's asks), so rows sit the same distance apart everywhere. `more` asks held back end it
/// as one pill, "Show N more"; its tap is `showMore`. A tap opens the ask's full-screen view; a card never unfolds in
/// the thread.
struct CardList: View {
    let rows: [CardRow]
    /// Life brought them to the bottom of the thread on its own: each led by its context.
    var isBrought = false
    var isOnTheirMatter = false
    var more = 0
    var showMore: () -> Void = {}
    @Environment(LifeStore.self) private var life

    var body: some View {
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                ForEach(rows, id: \.self) { row in
                    switch row {
                    case .voices: VoicesRow().appears(Motion.arrives)
                    case .people(let refs): PeopleRow(refs: refs).appears(Motion.arrives)
                    case .ask(let ref):
                        // A matter page's rows include its own checks, which the thread's read never lists.
                        if let ask = isOnTheirMatter ? life.cards.askOnAMatter(ref) : life.cards.ask(ref) {
                            ItemRow(ask: ask, isOnTheirMatter: isOnTheirMatter, isBrought: isBrought)
                                .appears(Motion.arrives)
                        }
                    case .matter(let id):
                        if let matter = life.matters[id]?.value?.row {
                            MatterLinkRow(matter: matter).appears(Motion.arrives)
                        }
                    }
                }
                if more > 0 {
                    Button(action: showMore) { TintPill(title: "Show \(more) more") }
                        .buttonStyle(.plain).frame(minHeight: Metrics.tapTarget)
                }
            }
            // A matter's row draws once its page is read, as an ask's row once the thread is.
            .task(id: rows) { await readMatters() }
            .onChange(of: life.isOutOfReach) { _, isOutOfReach in
                if !isOutOfReach { refreshMatters() }
            }
        }
    }

    /// Reads each matter row's page not yet read.

    private func readMatters() async {
        for case .matter(let id) in rows where life.matters[id]?.value == nil {
            await life.refreshMatter(id)
        }
    }
    private func refreshMatters() { Task { await readMatters() } }

}

/// A matter as a link row, its icon its face, its tap opening its full-screen Matter view (a profile's matters, an
/// `items` block's).

/// Life's `pictures` block: the people and organizations its refs name, as faces whose tap opens their full-screen
/// Profile zoom view.
