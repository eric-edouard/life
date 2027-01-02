import LifeWire

/// The one button under an ask that found Ask Life not set up, paused or with no account chosen (Android's
/// `FailedAskSetupStep`). Each opens a place; only his tap there changes anything.
public enum FailedAskSetupStep: Sendable, Equatable {
    /// The computer's own AI setup.
    case setUpAI
    /// Where he turned Ask Life off.
    case automation
    /// Where he picks Ask Life's account.
    case aiUsage
    /// The same ask again, or what the pendant heard, his to read first.
    case askAgain, edit

    /// Whether `ask` stopped on one of these. An older ask keeps only its way to AI usage.
    public static func isFor(_ ask: ThreadEntry, isLatest: Bool) -> Bool {
        switch ask.failureAction {
        case .setUpAI: isLatest
        case .openAgentsSettings: true
        case nil: isLatest && ask.code == .agentServiceOff
        case .openAIAccounts, .signInOnComputer, .unknown: false
        }
    }

    /// `wasMissing`: a read since this ask failed showed what it lacked. Ready alone proves no repair: the ask may have
    /// failed for something else. Nil: nothing to offer.
    public init?(_ ask: ThreadEntry, readiness: AskLifeReadiness, wasMissing: Bool, isLatest: Bool) {
        guard Self.isFor(ask, isLatest: isLatest) else { return nil }
        let isRepaired = isLatest && wasMissing && readiness == .ready
        let step: Self? =
            switch ask.failureAction {
            case .setUpAI: isRepaired ? ask.again : .setUpAI
            case .openAgentsSettings: isRepaired ? ask.again ?? .aiUsage : .aiUsage
            // An older computer says off for both, so only a known pause names its setting.
            default: readiness == .paused ? .automation : ask.again
            }
        guard let step else { return nil }
        self = step
    }
}

extension ThreadEntry {
    /// His way to ask a failed ask again.
    fileprivate var again: FailedAskSetupStep? {
        guard phase == .failed, follows == nil, !isInterrupted, !isBlocked,
            !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { return nil }
        return spoken == nil && pressId == nil ? .askAgain : .edit
    }

    /// Whether a guess at why it failed may stand under it: never beside a cause Life already named, nor one only a
    /// newer app knows.
    public func mayBeDiagnosed(_ readiness: AskLifeReadiness) -> Bool {
        if code == .agentServiceOff || code == .agentServiceUnreachable { return false }
        if failureAction == .setUpAI || failureAction == .unknown { return false }
        return ![.needsSetup, .paused, .needsAccount].contains(readiness)
    }
}
