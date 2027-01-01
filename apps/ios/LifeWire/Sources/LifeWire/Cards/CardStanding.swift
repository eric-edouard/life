import Foundation

extension RequestThreadItem {
    /// Where the ask stands, under its title on the Ask screen, from the state Life gave it: nil while it needs him.
    /// `recipient`: who its draft went to; `waitingOn`: whom it waits on, when the card names one person.
    public func standingLine(now: Date, recipient: String?, waitingOn: String?) -> String? {
        if let ownMessage {
            return [ownMessageLine, ownMessage.at.relativeDay(now: now, withTime: true)].compactMap(\.self)
                .joined(separator: " · ")
        }
        return switch state {
        // A scheduled one says when under its own draft.
        case .needsYou, .scheduled, .unknown: nil
        case .later: later.map { LaterWords.backLine($0, now: now) } ?? "Later"
        case .waitingOnSomeone:
            [waitingOn.map { "Waiting on \($0)" } ?? "Waiting for a reply", at.map { $0.relativeDay(now: now) }]
                .compactMap(\.self).joined(separator: " · ")
        case .settled:
            closed?.sent != nil
                ? recipient.map { "Sent to \($0)" } ?? "Sent"
                : ended(now: now).map { [$0.label, $0.when].compactMap(\.self).joined(separator: " · ") }
        case .outdated: closed?.withdrawn?.why ?? "Out of date"
        case .underWay: "Under way"
        }
    }

    /// A settled ask that sent nothing: what his answer did ("Done", "Dropped") and when, when the phone knows it.
    /// `card`: the card as he answered it, once Life's read gives only its closed copy.
    public func ended(now: Date, card: RequestForOwner? = nil) -> Ended? {
        guard state == .settled, closed?.sent == nil, ownMessage == nil else { return nil }
        let picked = ((requestForOwner ?? card)?.options ?? closed?.options)?.first {
            closed?.answer?.options.contains($0.id) == true
        }
        return Ended(
            label: picked?.doneLabel ?? "Done",
            when: closed?.answer?.at.map { $0.relativeDay(now: now, withTime: true) },
            isDropped: picked?.icon == .drop)
    }

    /// How a step he ended reads: "Done" or "Dropped", and when.
    public struct Ended: Sendable, Equatable {
        public let label: String
        public var when: String?
        public let isDropped: Bool
    }
}

extension RequestForOwner {
    /// What its context says beyond its title and question: the paragraphs left once any that only repeats one of
    /// `shown` (the lines already on screen) goes; nil when nothing is left.
    public func contextBeyond(_ shown: [String]) -> String? { Self.context(context, beyond: shown) }

    /// `context`'s paragraphs beyond `shown`, for a card or its closed copy.
    public static func context(_ context: String?, beyond shown: [String]) -> String? {
        let shown = Set(shown.map(Self.plain).filter { !$0.isEmpty })
        let paragraphs = (context ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            .components(separatedBy: "\n\n")
            .filter { !Self.plain($0).isEmpty && !shown.contains(Self.plain($0)) }
        return paragraphs.isEmpty ? nil : paragraphs.joined(separator: "\n\n")
    }

    private static func plain(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }
}
