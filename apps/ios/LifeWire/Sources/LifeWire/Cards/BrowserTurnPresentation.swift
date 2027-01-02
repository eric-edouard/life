/// A handed-over browser turn opened full-screen for a card (`kind: "browser", mode: "page"`):
/// checkout, 3-D Secure bank check, or any page the owner completes while the computer may be locked.
public struct BrowserTurnPresentation: Sendable, Equatable {
    /// The card as he saw it: the bottom-bar answer (e.g. `I paid`) answers this version.
    public let card: RequestForOwner
    /// The initial site named on the card's browser need.
    public let site: String
    /// The single plain non-decline answer on the card (e.g. `I paid`), if unambiguous.
    public let done: RequestForOwner.Option?
    /// Whether the turn opens in Life's clean in-app checkout web view (Tier 2) before falling back to the computer.
    public var startsInApp: Bool

    public init(card: RequestForOwner, site: String, startsInApp: Bool = false) {
        self.card = card
        self.site = site
        self.startsInApp = startsInApp
        done = card.browserPageDone
    }

    public var cardRef: String { card.ref }
    public var cardVersion: String { card.cardVersion }

    /// What his answer did, in its own words and never as a fact about the site: "I paid" reads "Marked as paid".
    public var doneTitle: String {
        guard let label = done?.label.wordsOrNil else { return "Done" }
        let words = label.split(separator: " ").drop { $0 == "I" }
        guard let first = words.first else { return "Done" }
        return (["Marked as", first.lowercased()] + words.dropFirst().map(String.init)).joined(separator: " ")
    }
}

extension RequestForOwner {
    /// The single plain completion answer on a `mode: "page"` card (e.g. `I paid`), ignoring decline options and the
    /// `See my computer` fallback.
    var browserPageDone: Option? {
        guard draft == nil, !isMultiSelect else { return nil }
        let plain = options.filter(isPlainAnswer)
        return plain.count == 1 ? plain[0] : nil
    }
}
