import LifeThreadState
import LifeWire
import SwiftUI

/// One of Life's answer blocks (`LifeBlock`), switched to its view: each is `Blocks/<Kind>Block.swift`; items and
/// pictures are Life's own things by ref, drawn live (`Items/`).
struct BlockView: View {
    let block: LifeBlock
    let actions: BlockActions
    @Environment(ThreadRequests.self) private var cards

    var body: some View {
        switch block {
        case .items(let refs): CardList(rows: CardRow.itemsRows(of: refs, ask: cards.ask))
        case .pictures(let refs): PicturesBlock(refs: refs)
        case .table(let table):
            TableBlock(columns: table.columns, rows: table.rows, total: table.total)
                .contextMenu {
                    copy(
                        ([table.columns] + table.rows).map { $0.joined(separator: "\t") }
                            + (table.total.map { [$0] } ?? []))
                }
        case .document(let doc):
            DocumentBlock(title: doc.title, lines: doc.lines, total: doc.total, kind: doc.kind)
                .contextMenu { copy([doc.title] + doc.lines + (doc.total.map { [$0] } ?? [])) }
        case .phrase(let phrase):
            PhraseBlock(text: phrase.text, mine: phrase.mine, lang: phrase.lang)
                .contextMenu { copy([phrase.text]) }
        case .place(let place): PlaceAnswer(place: place)
        case .question(let q):
            if let answer = actions.answerQuestion {
                QuestionBlock(answers: q.answers, recommended: q.recommended, say: answer)
            }
        case .whichPerson(let people):
            // Faces always draw: they say who the people are. Only the latest turn takes a tap.
            WhichPersonBlock(people: people, say: { _ = actions.say?($0) }).disabled(actions.say == nil)
        case .timeline(let timeline):
            TimelineBlock(timeline: timeline)
                .contextMenu {
                    copy(
                        timeline.items.map { item in
                            ([item.day, item.time, item.title, item.detail] as [String?]).compactMap(\.self)
                                .joined(separator: " ")
                        })
                }
        case .visual(let visual):
            RichVisualView(visual: visual)
        case .settings(let keys, let offer):
            // A key the read doesn't have is left out.
            SettingsAnswerBlock(keys: keys, offer: offer, say: actions.say)
        }
    }
}
