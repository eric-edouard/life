import Foundation

/// The words a card's body reads by its group, one rule for the app and the notification (the owner's lab picks of
/// 26 Nov): an ending one sentence; a guessed person the message the guess rests on; any other
/// card none (its context and draft are drawn around the body).
public enum CardWord: Sendable, Equatable {
    /// One sentence of Life's, `**bold**` honoured: an ending's "Nora wrote "…". Is **…** done?".
    case sentence(String)
    /// The message a guess rests on, as its chat showed it.
    case said(RequestForOwner.Said)
}

/// A card's needs as the body draws them, in order: the pay code and its other rows; else each link, event, call and
/// paid run, then the amounts, then the other rows.
public enum NeedPart: Sendable, Equatable {
    case payCode(PayCode, rows: [NeedRow])
    case code(text: String, label: String?, canCopy: Bool)
    case link(RequestForOwner.Need)
    case place(RequestForOwner.Need)
    case event([NeedRow])
    case call(Call)
    case command(AdminCommand)
    case amount(NeedRow)
    case rows([NeedRow])
}

extension RequestForOwner {
    public var cardWords: [CardWord] {
        switch group {
        case .ending:
            guard let since else { return [] }
            return [
                .sentence(
                    "\(since.by.map { "\($0) wrote " } ?? "")“\(since.text)”"
                        + (said.map { ". Is **\($0.text)** done?" } ?? ""))
            ]
        case .guessedPerson: return said.map { [.said($0)] } ?? []
        default: return []
        }
    }

    /// The question under the title: never its repeat, never on a draft (its reason and chat ask it), never on an
    /// ending (its sentence asks it), and never where the surface draws the people the card picks from, whose prompt it
    /// is (the app does, the notification doesn't). The server's preview (`requestShownOf`) keeps the same rule.
    public func leadQuestion(beside title: String, drawsPeople: Bool) -> String? {
        let question = self.question.trimmingCharacters(in: .whitespacesAndNewlines)
        let picksPerson = drawsPeople && options.contains { $0.takes == .person }
        guard !question.isEmpty, question != title.trimmingCharacters(in: .whitespacesAndNewlines), group != .ending,
            draft == nil, !picksPerson
        else { return nil }
        return question
    }

    /// The context under the lead question: a draft's whole reason, before its chat; else what the title and question
    /// don't already say. Never shown for a plugin approval card, whose plain facts replace the raw context.
    public func leadContext(beside title: String) -> String? {
        guard plugin == nil else { return nil }
        return draft == nil ? contextBeyond([title, question]) : context?.wordsOrNil
    }

    /// The option drawn as the card's one filled pill in the app: Life's recommendation, but none beside a call's
    /// button or a browser turn (`Open checkout` is filled; `I paid` and `Skip` stay quiet).
    public var filledPick: String? {
        captchaSite != nil || browserPageSite != nil
            || needParts.contains { if case .call = $0 { true } else { false } } ? nil : recommended
    }

    public var needParts: [NeedPart] {
        if let code = payCode { return [.payCode(code, rows: shownNeedRows)] }
        let needs = self.needs ?? []
        let specials: [NeedPart] = needs.compactMap {
            switch $0.kind {
            case .link: NeedPart.link($0)
            case .place: $0.placeBlock != nil ? NeedPart.place($0) : nil
            case .event: NeedPart.event($0.rows)
            case .call: $0.call.map(NeedPart.call)
            case .admin: $0.adminCommand.map(NeedPart.command)
            case .text where group == .fix:
                $0.codeNeed.map { NeedPart.code(text: $0.text, label: $0.label, canCopy: $0.canCopy) }
            default: nil
            }
        }
        let rows = needs.filter {
            ![.link, .event].contains($0.kind) && $0.placeBlock == nil && $0.call == nil && $0.adminCommand == nil
                && $0.captchaSite == nil
                && $0.browserPageSite == nil
                && !(group == .fix && $0.codeNeed != nil)
        }.flatMap(\.rows)
        let others = rows.filter { $0.glyph != .amount }
        let amounts = rows.filter { $0.glyph == .amount }.map(NeedPart.amount)
        return specials + amounts + (others.isEmpty ? [] : [.rows(others)])
    }
}
