import LifeConnector
import Library
import SwiftUI

#if DEBUG
    /// One shown kind from a component link (docs/glossary.md, Debug only), full screen, drawn by the view the app draws
    /// it with, from the link's props, else the catalog's own values. A kind it can't draw says so.
    struct ComponentLinkView: View {
        let link: ComponentLink

        var body: some View {
            ZStack {
                Palette.bg.ignoresSafeArea()
                laidOut
                if let edge = Self.edges[link.kind], link.list == "edge state" {
                    EdgeView(state: edge, aura: .standard)
                }
            }
            .foregroundStyle(Palette.fg).font(.body15).preferredColorScheme(.dark)
            .onAppear {
                // The thread layout the link asks for, as the settings keep it (`ThreadLayout`).
                if let layout = link.layout.flatMap({ ThreadLayout(rawValue: $0.rawValue.capitalized) }) {
                    UserDefaults.standard.set(layout.rawValue, forKey: ThreadLayout.key)
                }
            }
        }

        /// The component where the thread layout puts a turn: pager, a page; threaded, resting at the bottom; mix, a
        /// page at least the screen tall, scrolling.
        @ViewBuilder private var laidOut: some View {
            let page = component.padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.xl)
                .frame(maxWidth: Metrics.phoneWidth).frame(maxWidth: .infinity)
            switch link.layout ?? .threaded {
            case .pager: page.frame(maxHeight: .infinity, alignment: .top)
            case .threaded: ScrollView { page }.defaultScrollAnchor(.bottom)
            case .mix: ScrollView { page.containerRelativeFrame(.vertical, alignment: .top) }
            }
        }

        @ViewBuilder private var component: some View {
            switch (link.list, link.kind) {
            case ("answer block", _):
                if let block = LifeBlock(kind: link.kind, json: props(Self.blocks[link.kind] ?? "{}")) {
                    AnswerView(parts: [.block(block)], actions: BlockActions())
                } else {
                    notLinkable
                }
            case ("item state", _), ("check group", _), ("draft field", _), ("card change", _), ("option flag", _),
                ("need kind", _):
                if let ask {
                    ItemRow(
                        ask: ask,
                        startsOpen: link.state == "unfolded" || (link.list != "item state" && link.state != "folded"))
                } else {
                    notLinkable
                }
            case ("decision line", "sent"): SentLine(to: value("to") ?? "Lena", phase: sentPhase)
            case ("rating mark", _): RatingRow()
            case ("main-session line", "step"):
                StepsLine(verb: value("verb") ?? "Looking at", what: value("what") ?? "your calendar")
            case ("main-session line", "thinking"): StepsLine()
            case ("main-session line", "words"), ("main-session line", "block"):
                AnswerView(parts: AnswerPart.parts(of: value("text") ?? "Sunday at 10:00."), actions: BlockActions())
            case ("phone turn", _):
                if let answer = ThreadTurns.phoneAnswer(to: link.kind) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                        ThreadTurnQuestion(words: link.kind)
                        AnswerView(parts: AnswerPart.parts(of: answer.answer), actions: BlockActions())
                    }
                } else {
                    notLinkable
                }
            case ("edge state", _) where Self.edges[link.kind] != nil: Color.clear
            default: notLinkable
            }
        }

        private var notLinkable: some View { Text("Not linkable yet: \(link.list): \(link.kind)").font(.line) }

        private func props(_ fallback: String) -> Data { link.props ?? Data(fallback.utf8) }

        /// One string of the props, for the lines that take a few words.
        private func value(_ key: String) -> String? {
            link.props.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?[key] as? String
        }

        /// An item from its props (a `read_thread` ask), else an ask around a card: the props, or the catalog's draft.
        private var ask: ThreadAsk? {
            let isItem = link.list == "item state"
            let card =
                (isItem ? nil : link.props).map { String(decoding: $0, as: UTF8.self) }
                ?? CatalogView.cardJSON("whatsapp", group: link.list == "check group" ? link.kind : "decision")
            let wrapped = #"{"ref":"dec_link","state":"\#(isItem ? link.kind : "needs_you")","card":\#(card)}"#
            return try? LibraryStore.feedDecoder.decode(
                ThreadAsk.self, from: (isItem ? link.props : nil) ?? Data(wrapped.utf8))
        }

        private var sentPhase: SentLine.Phase {
            switch link.state {
            case "confirming":
                .confirming(value("line") ?? "Lena will see “This message was deleted”, and may already have read it.")
            case "undoing": .undoing
            case "undone": .undone
            case "final": .sent(canUndo: false)
            default: .sent(canUndo: true, until: "Fri")
            }
        }

        private static let edges: [String: EdgeState] = [
            "rest": .rest, "speaking": .speaking, "working": .working, "still": .still,
        ]

        /// The catalog's answer blocks as the server sends them.
        private static let blocks = [
            "document":
                #"{"from":"Physio Lille","kind":"invoice","title":"Invoice 214","lines":["Physio, 3 sessions"],"total":"180 €"}"#,
            "phrase": #"{"lang":"fr","mine":"Where is the station?","text":"Où est la gare ?"}"#,
            "place": #"{"name":"Café Lune","address":"12 Rue Neuve, Lille"}"#,
            "question": #"{"answers":["Sunday","Saturday","Neither"],"recommended":"Sunday"}"#,
            "table": ##"{"columns":["Bags","Seed"],"rows":[["#420","3"],["#455","4"]],"total":"7"}"##,
            "which_person":
                #"{"people":[{"name":"Lena Moreau","line":"From climbing"},{"name":"Lena Petit","line":"Next door"}]}"#,
        ]
    }
#endif
