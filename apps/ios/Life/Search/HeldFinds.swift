import ContextMarkdown
import Foundation
import LifeNavigation
import LifeThreadState
import LifeWire

/// What this phone holds of his life, looked through away from the main thread, so no letter he types ever waits for it.
/// Each of Life's answers is read and folded once, and again only when it changed.
actor HeldFinds {
    /// All there is to look through, as it stands when he types.
    nonisolated struct Shelf: Sendable {
        var people: [Party] = []
        var settings: [Setting] = []
        /// The thread, oldest first.
        var entries: [ThreadEntry] = []
    }

    /// A setting's row and every name it is found by.
    nonisolated struct Setting: Sendable {
        let find: SearchFind
        let names: [String]
    }

    private struct Turn {
        let answer: String?
        let plain: String
        let folded: String
    }

    private var turns: [UUID: Turn] = [:]

    /// Nothing once cancelled: he typed past `words`.
    func find(_ words: String, in shelf: Shelf) -> [SearchFind] {
        let tokens = GlobalSearch.tokens(of: words)
        guard !tokens.isEmpty else { return [] }
        return people(shelf.people, tokens) + settings(shelf.settings, tokens) + turns(shelf.entries, tokens)
    }

    /// Someone he names comes before someone whose line mentions the word.
    private func people(_ everyone: [Party], _ tokens: [String]) -> [SearchFind] {
        var named: [SearchFind] = []
        var mentioned: [SearchFind] = []
        for party in everyone {
            let line = party.line ?? ""
            guard !Task.isCancelled, GlobalSearch.matches("\(party.name) \(line)", tokens: tokens) else { continue }
            let find = SearchFind(
                id: party.ref, kind: .people, title: party.name, detail: line, opens: .person(party.ref),
                personRef: party.ref)
            if GlobalSearch.matches(party.name, tokens: tokens) { named.append(find) } else { mentioned.append(find) }
        }
        return named + mentioned
    }

    private func settings(_ all: [Setting], _ tokens: [String]) -> [SearchFind] {
        let found = all.filter { $0.names.contains { GlobalSearch.matches($0, tokens: tokens) } }.map(\.find)
        let isNamed = { (find: SearchFind) in GlobalSearch.matches(find.title, tokens: tokens) }
        return found.filter(isNamed) + found.filter { !isNamed($0) }
    }

    private func turns(_ entries: [ThreadEntry], _ tokens: [String]) -> [SearchFind] {
        let found = entries.reversed().compactMap { entry -> SearchFind? in
            guard !Task.isCancelled else { return nil }
            let turn = read(entry)
            guard GlobalSearch.matches(folded: turn.folded, tokens: tokens) else { return nil }
            return SearchFind(
                id: entry.entry.map(SearchFind.turnID) ?? entry.id.uuidString, kind: .askedLife, title: entry.words,
                detail: GlobalSearch.excerpt(of: turn.plain, tokens: tokens), at: entry.at,
                opens: .turn(entry: entry.entry, local: entry.id))
        }
        // Nothing of an answer that is gone stays.
        if turns.count > entries.count, !Task.isCancelled {
            let ids = Set(entries.map(\.id))
            turns = turns.filter { ids.contains($0.key) }
        }
        return found
    }

    private func read(_ entry: ThreadEntry) -> Turn {
        if let kept = turns[entry.id], kept.answer == entry.answer { return kept }
        let plain = GlobalSearch.flat(
            entry.answer.map { answer in
                AnswerPart.plainText(of: AnswerPart.parts(of: answer)) { ContextMarkdown.plainText($0) }
            } ?? "")
        let turn = Turn(answer: entry.answer, plain: plain, folded: GlobalSearch.folded("\(entry.words) \(plain)"))
        turns[entry.id] = turn
        return turn
    }
}
