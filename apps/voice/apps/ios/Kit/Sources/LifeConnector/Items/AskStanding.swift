import Foundation

extension ThreadAsk {
    /// Where the ask stands, under its title on the Ask screen, from the state Life gave it: nil while it needs him.
    /// `recipient`: who its draft went to; `waitingOn`: whom it waits on, when the card names one person.
    public func standingLine(now: Date, recipient: String?, waitingOn: String?) -> String? {
        switch state {
        case .needsYou, .unknown: nil
        case .later: later.map { "Back \($0.relativeDay(now: now, withTime: true))" } ?? "Later"
        case .waitingOnSomeone:
            [waitingOn.map { "Waiting on \($0)" } ?? "Waiting for a reply", at.map { $0.relativeDay(now: now) }]
                .compactMap(\.self).joined(separator: " · ")
        case .settled: closed?.sent == nil ? "Done" : recipient.map { "Sent to \($0)" } ?? "Sent"
        case .outdated: closed?.withdrawn?.why ?? "Out of date"
        case .underWay: "Under way"
        }
    }
}

extension Decision {
    /// What its context says beyond its title and question: the paragraphs left once any that only repeats one of
    /// `shown` (the lines already on screen) goes; nil when nothing is left.
    public func contextBeyond(_ shown: [String]) -> String? {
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
