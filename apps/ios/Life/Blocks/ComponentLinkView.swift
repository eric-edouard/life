import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI
import Wire

#if DEBUG
    /// One shown kind from a component link (docs/glossary.md, Debug only), full screen, drawn by the view the app draws
    /// it with, from the link's props, else the catalog's own values. A kind it can't draw says so.
    struct ComponentLinkView: View {
        let link: ComponentLink

        var body: some View {
            ZStack {
                Palette.bg.ignoresSafeArea()
                ScrollView {
                    component.padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.xl)
                        .frame(maxWidth: Metrics.phoneWidth).frame(maxWidth: .infinity)
                }
                .defaultScrollAnchor(.bottom)
            }
            .foregroundStyle(Palette.fg).font(.body15).preferredColorScheme(.dark)
        }

        @ViewBuilder private var component: some View {
            switch (link.list, link.kind) {
            case ("answer block", _):
                if let block = LifeBlock(kind: link.kind, json: props(Self.blocks[link.kind] ?? "{}")) {
                    AnswerView(parts: [.block(block)], actions: actions(for: [.block(block)]))
                } else {
                    notLinkable
                }
            case ("item state", _), ("request group", _), ("draft field", _), ("card change", _), ("option flag", _),
                ("need kind", _):
                if let ask {
                    ItemRow(ask: ask)
                } else {
                    notLinkable
                }
            case ("request line", "sent"): SentLine(to: value("to") ?? "Lena", phase: sentPhase)
            case ("rating mark", _): RatingRow()
            case ("main-session line", "step"):
                StepsLine(verb: value("verb") ?? "Looking at", what: value("what") ?? "your calendar")
            case ("main-session line", "thinking"): StepsLine()
            case ("main-session line", "words"), ("main-session line", "block"):
                let parts = AnswerPart.parts(of: value("text") ?? "Sunday at 10:00.")
                AnswerView(parts: parts, actions: actions(for: parts))
            default: notLinkable
            }
        }

        /// Every control drawn, none of them sending.
        private func actions(for parts: [AnswerPart]) -> BlockActions {
            var actions = BlockActions(say: { _ in false })
            for case .block(.questions(let asked)) in parts {
                actions.questions = QuestionTurn(
                    asked: asked.enumerated().map {
                        AskedQuestion(id: $0.offset, question: $0.element, isAlone: asked.count == 1)
                    })
            }
            return actions
        }

        private var notLinkable: some View { Text("Not linkable yet: \(link.list): \(link.kind)").font(.line) }

        private func props(_ fallback: String) -> Data { link.props ?? Data(fallback.utf8) }

        /// One string of the props, for the lines that take a few words.
        private func value(_ key: String) -> String? {
            link.props.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?[key] as? String
        }

        /// An item from its props (a `read_life_conversation` ask), else an ask around a card: the props, or the catalog's draft.
        private var ask: RequestThreadItem? {
            let isItem = link.list == "item state"
            let card =
                (isItem ? nil : link.props).map { String(decoding: $0, as: UTF8.self) }
                ?? CatalogView.cardJSON("whatsapp", group: link.list == "request group" ? link.kind : "agent question")
            let wrapped =
                #"{"ref":"dec_link","state":"\#(isItem ? link.kind : "needs_you")","requestForOwner":\#(card)}"#
            return try? JSONDecoder.wire.decode(
                RequestThreadItem.self, from: (isItem ? link.props : nil) ?? Data(wrapped.utf8))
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

        /// The catalog's answer blocks as the server sends them.
        private static let blocks = [
            "contact":
                #"{"contacts":[{"name":"Café Lune","number":"+33 1 42 68 50 00","kind":"organization"},{"name":"Claire Moreau","number":"+33 6 12 34 56 78","kind":"person"}]}"#,
            "files":
                #"[{"file":"file_0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a","name":"Rent 2026.xlsx","size":8421}]"#,
            "links":
                #"{"links":[{"title":"Release check","line":"Review summary and deployment notes","url":"https://github.com/example/repo/pull/42"}]}"#,
            "place": #"{"name":"Café Lune","address":"12 Rue Neuve, Lille"}"#,
            "question": #"{"answers":["Sunday","Saturday","Neither"],"recommended":"Sunday"}"#,
        ]
    }
#endif
