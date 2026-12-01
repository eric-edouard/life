import LifeConnector
import SwiftUI

/// What a block may do: only his words, never an act of its own.
struct BlockActions {
    /// An answer he taps in a question goes to Life as his words.
    var say: (String) -> Bool = { _ in false }
}

/// One of Life's components (`LifeBlock`). Items and pictures are Life's own things by ref, drawn live (`Items/`); the
/// rest are the design system's blocks.
struct BlockView: View {
    let block: LifeBlock
    let actions: BlockActions
    @Environment(\.openURL) private var openURL

    var body: some View {
        switch block {
        case .items(let refs): ItemsBlock(refs: refs)
        case .pictures(let refs): PicturesBlock(refs: refs)
        case .table(let table): TableBlock(columns: table.columns, rows: table.rows, total: table.total)
        case .document(let doc): DocumentBlock(title: doc.title, lines: doc.lines, total: doc.total, kind: doc.kind)
        case .phrase(let phrase):
            PhraseBlock(text: phrase.text, mine: phrase.mine, lang: phrase.lang)
        case .place(let place):
            PlaceBlock(
                name: place.name, address: place.address,
                tap: { action in
                    guard action == .openMaps else { return }
                    var c = URLComponents(string: "https://maps.apple.com/")
                    c?.queryItems = [URLQueryItem(name: "q", value: "\(place.name), \(place.address)")]
                    if let url = c?.url { openURL(url) }
                })
        case .question(let q):
            QuestionBlock(answers: q.answers, recommended: q.recommended, say: { _ = actions.say($0) })
        case .whichPerson(let people):
            WhichPersonBlock(people: people, say: { _ = actions.say($0) })
        case .profile(let ref): ProfileView(ref: ref)
        case .settings(let keys, let offer):
            LiveSettingsBlock(keys: keys, offer: offer, say: actions.say)
        }
    }
}

/// A phrase is shown to someone: `RootView` fades the field and its top controls.
struct PhraseShown: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}
