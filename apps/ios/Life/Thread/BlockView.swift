import LifeThreadState
import LifeWire
import SwiftUI

/// One of Life's answer blocks (`LifeBlock`), switched to its view: rich blocks live in `Blocks/` (`PhraseBlock`,
/// `QuestionsBlock`, `WhichPersonBlock`, `RichVisualView`), contact/place answers in `Thread/`, items/pictures live
/// by ref in `Items/`, and settings answers in `Settings/`.
struct BlockView: View {
    let block: LifeBlock
    let actions: BlockActions
    @Environment(ThreadRequests.self) private var cards

    var body: some View {
        switch block {
        case .contact(let contacts): ContactAnswer(contacts: contacts)
        case .items(let refs): CardList(rows: CardRow.itemsRows(of: refs, ask: cards.ask))
        case .pictures(let refs): PicturesBlock(refs: refs)
        case .phrase(let phrase):
            PhraseBlock(text: phrase.text, mine: phrase.mine, lang: phrase.lang)
                .contextMenu { copy([phrase.text]) }
        case .place(let place): PlaceAnswer(place: place)
        case .questions:
            if let questions = actions.questions { QuestionsBlock(turn: questions) }
        case .whichPerson(let people):
            // Faces always draw: they say who the people are. Only the latest turn takes a tap.
            WhichPersonBlock(people: people, say: { _ = actions.say?($0) }).disabled(actions.say == nil)
        case .visual(let visual):
            RichVisualView(visual: visual)
        case .settings(let keys, let offer):
            // A key the read doesn't have is left out.
            SettingsAnswerBlock(keys: keys, offer: offer, say: actions.say)
        }
    }
}
