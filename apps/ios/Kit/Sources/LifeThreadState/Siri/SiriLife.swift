import Foundation
import LifeTransport
import LifeWire

/// Someone he is close to, as Siri may know them: `standing` only for the one person he asks to see.
public struct SiriPerson: Equatable, Sendable {
    public let party: Party
    /// "Close · last exchange Tue 17 Nov".
    public let standing: String?
}

/// Life as Siri reaches it on this phone (the owner's yes of 17 Dec 2026): his ask (Life's main session, as in the
/// app, his ruling of 19 Dec 2026), two things to keep, and the people he is close to. Every line it returns is one Siri may read aloud.
/// Privacy: Apple's software handles what goes in and out, its private cloud included. Only while `phone.siri` is on.
public struct SiriLife: Sendable {
    /// Siri gives an intent 30 s; past this, Life's answer goes to the thread alone.
    public static let wait: Duration = .seconds(20)
    /// The most people Siri may list.
    public static let mostPeople = 100

    static let off = "Siri is off in Life’s settings."
    static let stillOnIt = "Life is still on it. The answer will be in Life."
    static let answeredInLife = "The answer is in Life."
    static let unsure = "Life did not confirm it. Check in Life before you say it again."

    private let api: any LifeThreadAPI & LifeSettingsAPI
    private let wait: Duration

    public init(api: any LifeThreadAPI & LifeSettingsAPI, wait: Duration = Self.wait) {
        (self.api, self.wait) = (api, wait)
    }

    // MARK: Ask

    /// Life's answer to `words`, as Siri gave them; one taken into the turn already running is answered there, in Life. `isHeard`, read when the answer comes: whether the pendant would
    /// record Siri reading it, so it is kept for the thread.
    @preconcurrency
    public func ask(_ words: String, isHeard: @Sendable () async -> Bool) async -> String {
        let key = UUID().uuidString
        let answer = await withTaskGroup(
            of: MainSessionResult?.self, returning: MainSessionResult?.self
        ) { group in
            group.addTask { [api] in
                do {
                    return MainSessionResult(
                        try await api.askLife(.siri(words), answerKey: key) { _ in /* Siri says only the answer. */ })
                } catch {
                    switch MCPError.of(error) {
                    // Life may have the question: it answers in the thread.
                    case .streamDropped, .timedOut, .cancelled: return .working
                    case let failure: return .error(what: Self.why(failure), entry: nil, code: nil)
                    }
                }
            }
            group.addTask { [wait] in
                try? await Task.sleep(for: wait)
                return nil
            }
            guard let first = await group.next() else { return nil }
            // Only the phone stops waiting: the Mac goes on.
            group.cancelAll()
            return first
        }
        switch answer {
        case .reply(_, _, let text, _, _, _):
            if text.isEmpty { return Self.answeredInLife }  // a steered ask: the turn it joined answers in Life
            return await isHeard() ? Self.answeredInLife : text
        case .error(let what, _, _, _): return what
        case .working, nil: return Self.stillOnIt
        }
    }

    // MARK: Tell

    /// Keeps `words` in Life's memory once `confirm` returned; nothing goes when it throws (he said no).
    public func remember(_ words: String, confirm: (String) async throws -> Void) async throws -> String {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return "Say what Life should remember." }
        return try await tell(shown: words, confirm: confirm) {
            _ = try await api.saveOwnerWordsToMemory(words)
            return "Life will remember it."
        }
    }

    /// Adds `reminder` to his to-do list once `confirm` returned; nothing goes when it throws (he said no).
    public func remind(_ reminder: SiriReminder, confirm: (String) async throws -> Void) async throws -> String {
        try await tell(shown: reminder.line, confirm: confirm) {
            let done = try await api.addTodoItem(
                TodoItemAdded(title: reminder.title, due: reminder.due, said: reminder.line))
            // An unreadable reply throws: the to-do may have been added, so he hears `unsure`, never "Added".
            return try TodoItemChanged.parse(done).result == "duplicate"
                ? "“\(reminder.title)” is already on your list. Life changed nothing." : "Added to your list."
        }
    }

    private func tell(
        shown: String, confirm: (String) async throws -> Void, write: () async throws -> String
    ) async throws -> String {
        if let why = await whyOff() { return why }
        try await confirm(shown)
        // He may have taken his time: the switch is read again before anything goes.
        if let why = await whyOff() { return why }
        do {
            return try await write()
        } catch {
            switch MCPError.of(error) {
            // Nothing ran. Anything else may have: never sent twice.
            case .offline, .notPaired, .unknownPhone, .refused, .invalidArguments, .alreadyRemoved:
                return Self.why(MCPError.of(error))
            default: return Self.unsure
            }
        }
    }

    // MARK: People

    /// The people he is close to, by name alone, in Life's order: Siri reads this whole list to find whom he named.
    /// None while Siri is off or the Mac can't say.
    public func people() async -> [SiriPerson] { await rows().map { SiriPerson(party: $0.party, standing: nil) } }

    /// The one person he asks to see, with how close they are and their last exchange.
    public func person(_ ref: String) async -> SiriPerson? {
        await rows().first { $0.id == ref }.map { SiriPerson(party: $0.party, standing: $0.standing()) }
    }

    private func rows() async -> [PersonRow] {
        guard await whyOff() == nil, case .value(let list, _)? = try? await api.readPeople(ifNot: nil) else {
            return []
        }
        return Self.shown(of: list.people)
    }

    static func shown(of rows: [PersonRow]) -> [PersonRow] {
        Array(
            rows.filter {
                $0.party.kind == .person && !$0.party.isOwner && ($0.level == .inner || $0.level == .regular)
            }
            .prefix(mostPeople))
    }

    /// Nil while `phone.siri` is on, read from the Mac each time; a Mac that can't be reached counts as off.
    func whyOff() async -> String? {
        do {
            guard case .value(let settings, _) = try await api.readSettings(ifNot: nil) else { return Self.off }
            return settings.isSiriOn ? nil : Self.off
        } catch {
            return Self.why(MCPError.of(error))
        }
    }

    /// The failure in words, with the way on when this phone has no pairing: the only cause opening Life surely solves.
    private static func why(_ failure: MCPError) -> String {
        failure == .notPaired ? "\(failure.reason) Open Life to pair it." : failure.reason
    }
}
