import Foundation

/// The words a card's body reads by its group, one rule for the app and the notification (the owner's lab picks of
/// 26 Nov): a new matter its goal; an ending one sentence; a guessed person the message the guess rests on; any other
/// card none (its context and draft are drawn around the body).
public enum CardWord: Sendable, Equatable {
    /// A new matter's goal, Markdown.
    case goal(String)
    /// One sentence of Life's, `**bold**` honoured: an ending's "Nora wrote "…". Is **…** done?".
    case sentence(String)
    /// The message a guess rests on, as its chat showed it.
    case said(RequestForOwner.Said)
}

/// A card's needs as the body draws them, in order: the pay code and its other rows; else each link, event and paid
/// run, then the amounts, then the other rows.
public enum NeedPart: Sendable, Equatable {
    case payCode(PayCode, rows: [NeedRow])
    case link(RequestForOwner.Need)
    case event([NeedRow])
    case spend(String)
    case amount(NeedRow)
    case rows([NeedRow])
}

extension RequestForOwner {
    public var cardWords: [CardWord] {
        switch group {
        case .newMatter:
            let goal = self.goal?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return goal.isEmpty ? [] : [.goal(goal)]
        case .ending:
            guard let since else { return [] }
            return [
                .sentence(
                    "\(since.by.map { "\($0) wrote " } ?? "")“\(since.text)”"
                        + (said.map { ". Is **\($0.text)** done?" } ?? ""))
            ]
        case .guessedPerson:
            return said.map { [.said($0)] } ?? []
        default:
            return []
        }
    }

    /// The question under the title: never its repeat, never on a draft (its reason and chat ask it), never on an
    /// ending (its sentence asks it), and never where the surface draws the people the card picks from, whose prompt it
    /// is (the app does, the notification doesn't). The server's preview (`decisionShownOf`) keeps the same rule.
    public func leadQuestion(beside title: String, drawsPeople: Bool) -> String? {
        let question = self.question.trimmingCharacters(in: .whitespacesAndNewlines)
        let picksPerson = drawsPeople && options.contains { $0.takes == .person }
        guard !question.isEmpty, question != title.trimmingCharacters(in: .whitespacesAndNewlines), group != .ending,
            draft == nil, !picksPerson
        else { return nil }
        return question
    }

    /// The context under the lead question: a draft's whole reason, before its chat; else what the title and question
    /// don't already say.
    public func leadContext(beside title: String) -> String? {
        guard draft == nil else {
            let why = context?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return why.isEmpty ? nil : why
        }
        return contextBeyond([title, question])
    }

    public var needParts: [NeedPart] {
        if let code = payCode { return [.payCode(code, rows: shownNeedRows)] }
        let needs = self.needs ?? []
        let specials: [NeedPart] = needs.compactMap {
            switch $0.kind {
            case .link: NeedPart.link($0)
            case .event: NeedPart.event($0.rows)
            case .apify: NeedPart.spend($0.line)
            default: nil
            }
        }
        let rows = needs.filter { ![.link, .event, .apify].contains($0.kind) }.flatMap(\.rows)
        let others = rows.filter { $0.glyph != .amount }
        let amounts = rows.filter { $0.glyph == .amount }.map(NeedPart.amount)
        return specials + amounts + (others.isEmpty ? [] : [.rows(others)])
    }
}
