/// His computer's screen opened for one card (`showsComputer`): what to frame there, and the one answer that ends it.
public struct ComputerScreenPresentation: Sendable, Equatable {
    /// The card as he saw it: Done answers this version.
    public let card: RequestForOwner
    /// The part of the screen to frame; nil: the whole screen.
    public let focus: RequestForOwner.Option.ComputerFocus?
    /// The answer Done gives; nil when the card's own page must take it.
    public let done: RequestForOwner.Option?

    /// `option`: the `showsComputer` option he tapped; nil: the card's first.
    public init(card: RequestForOwner, option: String? = nil) {
        self.card = card
        let shows = card.options.first { $0.showsComputer == true && (option == nil || $0.id == option) }
        focus = shows?.computerFocus.flatMap { $0.isValid ? $0 : nil }
        done = card.computerScreenDone
    }

    public var cardRef: String { card.ref }
    public var title: String { card.title.wordsOrNil ?? card.question }
    public var doneOptionId: String? { done?.id }
    public var doneLabel: String { done?.label ?? "Done" }
}

/// How the card behind his computer's screen left while he was there.
public enum ComputerScreenCardEnd: Sendable, Equatable {
    /// Its agent saw the step done and took the card back.
    case solved(why: String?)
    /// Its time ran out: never shown as solved.
    case expired
    /// Answered somewhere else, or another card took its place: nothing to say.
    case elsewhere
}

extension RequestForOwner {
    /// The one answer his tap may give over the screen: plain, with nothing its page must show or ask first. Nil when the
    /// card has none, or more than one.
    var computerScreenDone: Option? {
        guard draft == nil, !isMultiSelect, !takesNoWords else { return nil }
        let plain = options.filter(isPlainAnswer)
        return plain.count == 1 ? plain[0] : nil
    }

    /// A plain yes, with nothing its page must show or ask first: never a decline, a send or an answer that opens something.
    func isPlainAnswer(_ option: Option) -> Bool {
        let marks = [
            option.showsComputer, option.outgoing, option.adds, option.looks, option.signsIn, option.runsAdmin,
            option.pays, option.verifiesOwner, option.unlocksHost, option.plainNo, option.discards,
        ]
        return !marks.contains(true) && option.role == nil && option.takes == nil && option.ends == nil
            && option.closes == nil && option.icon != .drop && option.icon != .no
            && !requiresProofReview(forOption: option.id)
    }

    fileprivate func isDecline(_ option: Option) -> Bool {
        option.plainNo == true || option.isPutOff || option.role == .notYet || option.role == .decline
            || option.icon == .drop || option.icon == .no
    }

    /// Something only the card's page shows or takes.
    fileprivate var needsItsPage: Bool {
        !(needs ?? []).isEmpty || !(reviewFiles ?? []).isEmpty || !clips.isEmpty || activeVisual != nil
            || isPlan == true || !planSteps.isEmpty || isRecipientGuessed || replacedBy != nil
    }
}

extension RequestThreadItem {
    /// The screen a tap on this card opens straight away: only when seeing his computer and saying it is done are all it
    /// asks, and his computer is in reach. Nil: the card's page.
    public func computerScreen(isOutOfReach: Bool) -> ComputerScreenPresentation? {
        guard isAnswerable, !isOutOfReach, let card = requestForOwner, card.group == .agentQuestion, !card.needsItsPage,
            let done = card.computerScreenDone, card.options.count(where: { $0.showsComputer == true }) == 1,
            card.options.allSatisfy({ $0.showsComputer == true || $0.id == done.id || card.isDecline($0) })
        else { return nil }
        return ComputerScreenPresentation(card: card)
    }

    /// How it ended, for the screen opened from it; nil while it is still open, put off included.
    public var computerScreenEnd: ComputerScreenCardEnd? {
        if let withdrawn = closed?.withdrawn, withdrawn.ownMessage == nil {
            return withdrawn.replacedBy == nil ? .solved(why: withdrawn.why?.wordsOrNil) : .elsewhere
        }
        if closed?.answer != nil || state == .settled { return .elsewhere }
        // Closed with neither an answer nor a withdrawal: it lapsed.
        if state == .outdated { return .expired }
        return closed == nil ? nil : .elsewhere
    }
}
