import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// One of Life's answer blocks (`LifeBlock`), switched to its view: rich blocks live in `Blocks/` (`QuestionsBlock`,
/// `RichVisualView`), contact/place answers in `Thread/`, items/pictures live by ref in `Items/`, and settings answers
/// in `Settings/`.
struct BlockView: View {
    let block: LifeBlock
    let actions: BlockActions
    @Environment(ThreadRequests.self) private var cards

    var body: some View {
        switch block {
        case .contact(let contacts): ContactAnswer(contacts: contacts)
        case .files(let files):
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(files) { SentFiles(files: [$0]) }
            }
        case .items(let refs): CardList(rows: CardRow.itemsRows(of: refs, ask: cards.ask))
        case .links(let links):
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(Array(links.enumerated()), id: \.offset) { _, link in
                    LinkCard(url: link.url, line: link.line, keyFact: link.keyFact, title: link.title)
                }
            }
        case .pictures(let refs): PicturesBlock(refs: refs)
        case .place(let place): PlaceAnswer(place: place)
        case .questions:
            if let questions = actions.questions { QuestionsBlock(turn: questions) }
        case .visual(let visual):
            RichVisualView(visual: visual)
        case .settings(let keys):
            // A key the read doesn't have is left out.
            SettingsAnswerBlock(keys: keys)
        }
    }
}
