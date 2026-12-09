import LifeConnector
import SwiftUI

/// What a block may do: only his words, never an act of its own.
struct BlockActions {
    /// An answer he taps in a question goes to Life as his words. None on a past answer: once he has said more,
    /// its questions are stale, so they are not drawn.
    var say: ((String) -> Bool)?
}

/// One of Life's answer blocks (`LifeBlock`), switched to its view: each is `DesignSystem/<Kind>Block.swift`; items and
/// pictures are Life's own things by ref, drawn live (`Items/`).
struct BlockView: View {
    let block: LifeBlock
    let actions: BlockActions
    @Environment(LifeStore.self) private var life

    var body: some View {
        switch block {
        case .items(let refs): AskList(rows: AskRow.itemsRows(of: refs, ask: life.asks.ask))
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
            if let say = actions.say {
                QuestionBlock(answers: q.answers, recommended: q.recommended, say: { _ = say($0) })
            }
        case .whichPerson(let people):
            // Faces always draw: they say who the people are. Only the latest turn takes a tap.
            WhichPersonBlock(people: people, say: { _ = actions.say?($0) }).disabled(actions.say == nil)
        case .settings(let names, let offer):
            // A key this phone doesn't have is left out.
            let keys = names.map { $0.compactMap(SettingsKey.init(rawValue:)) }
            if let say = actions.say {
                LiveSettingsBlock(keys: keys, offer: offer, say: say)
            } else {
                LiveSettingsBlock(keys: keys)
            }
        }
    }
}

/// A place in an answer: its tile with a chip for each maps app on the phone, the same in its menu beside Copy address.
struct PlaceAnswer: View {
    let place: LifeBlock.Place
    @Environment(\.openURL) private var openURL
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled

    var body: some View {
        let opens = MapsApp.offered {
            $0.probe.map { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) } ?? false
        }
        .compactMap { app in
            app.url(for: place).map { url in
                PlaceBlock.Open(name: app.name, mark: app == .apple ? "link.applemaps" : "link.googlemaps") {
                    openURL(url)
                }
            }
        }
        PlaceBlock(name: place.name, address: place.address, opens: opens)
            .contextMenu {
                ForEach(opens) { open in Button("Open in \(open.name)", action: open.run) }
                copy([place.name, place.address], title: "Copy address")
            }
    }
}

/// Whether an app answering a URL scheme is on the phone. `canOpenURL` is deprecated in iOS 27 ("prefer attempting to
/// open"), but nothing else says what is installed, which a place's maps chips and `ChatOpenLink` need; asked through this protocol so the
/// deprecation, an error under warnings-as-errors, stays at this one call. Drop it when iOS offers a replacement.
@MainActor protocol InstalledAppProbe { func canOpenURL(_ url: URL) -> Bool }
extension UIApplication: InstalledAppProbe {}

extension EnvironmentValues {
    /// Every app counts as on the phone: the gallery's, to draw what each link shows on a simulator with none.
    @Entry var isEveryAppInstalled = false
}

/// Whether an app taking `url` is on the phone (or `isEveryAppInstalled`).
@MainActor func isAppInstalled(_ url: URL, isEveryAppInstalled: Bool) -> Bool {
    isEveryAppInstalled || (UIApplication.shared as any InstalledAppProbe).canOpenURL(url)
}

/// A block's Copy, its lines one under another.
private func copy(_ lines: [String], title: String = "Copy") -> some View {
    Button(title) { UIPasteboard.general.string = lines.joined(separator: "\n") }
}

/// A phrase is shown to someone: `RootView` fades the field and its top controls.
struct PhraseShown: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}
