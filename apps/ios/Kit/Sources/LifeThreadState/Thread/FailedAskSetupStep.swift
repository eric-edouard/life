import Foundation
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

    /// Whether `ask` stopped on one of these. An older one has nothing to offer here.
    public static func isFor(_ ask: ThreadEntry, isLatest: Bool) -> Bool {
        switch ask.failureAction {
        case .setUpAI: true
        case .openAgentsSettings: isLatest
        case nil: isLatest && ask.code == .agentServiceOff
        case .openAIAccounts, .signInOnComputer, .unknown: false
        }
    }

    /// `wasMissing`: a read since this ask failed showed its account missing. Ready alone proves no repair of a missing
    /// choice, which may have failed for something else; `setUpAI` itself says setup was missing. Nil: nothing to offer.
    public init?(_ ask: ThreadEntry, readiness: AskLifeReadiness, wasMissing: Bool, hasRead: Bool, isLatest: Bool) {
        guard isLatest, Self.isFor(ask, isLatest: isLatest) else { return nil }
        let step: Self? =
            switch ask.failureAction {
            case _ where Self.isPausedSince(ask, readiness: readiness, hasRead: hasRead): .automation
            case .setUpAI: readiness == .ready ? ask.again : .setUpAI
            case .openAgentsSettings: wasMissing && readiness == .ready ? ask.again ?? .aiUsage : .aiUsage
            // An older computer says off for both, so only a known pause names its setting.
            default: readiness == .paused ? .automation : ask.again
            }
        guard let step else { return nil }
        self = step
    }

    /// Whether why `ask` failed is known to be over. `hasRead`: the computer answered since it failed; what was held from
    /// before proves nothing.
    public static func isRepaired(_ ask: ThreadEntry, readiness: AskLifeReadiness, wasMissing: Bool, hasRead: Bool)
        -> Bool
    {
        hasRead && readiness == .ready && (wasMissing || ask.failureAction != .openAgentsSettings)
    }

    /// Whether `ask` failed for something else, and he is known to have turned Automatic work off since: what it lacked
    /// is no longer what stops Life. `hasRead` as in `isRepaired`.
    public static func isPausedSince(_ ask: ThreadEntry, readiness: AskLifeReadiness, hasRead: Bool) -> Bool {
        hasRead && readiness == .paused && ask.failureAction != nil
    }

    public static let pausedWords = "Automatic work is off, so Life can’t answer."

    /// What he can do now, in place of why `ask` failed, once that is over.
    public static func repairedWords(_ ask: ThreadEntry) -> String {
        switch ask.failureAction {
        case .setUpAI: "AI is set up now. You can ask again."
        case .openAgentsSettings: "Ask Life has an AI account now. You can ask again."
        default: "Automatic work is on now. You can ask again."
        }
    }
}

extension ThreadEntry {
    /// His way to ask a failed ask again.
    fileprivate var again: FailedAskSetupStep? {
        guard phase == .failed, follows == nil, !isInterrupted, !isBlocked, hasWhatToAsk else { return nil }
        return spoken == nil && pressId == nil ? .askAgain : .edit
    }

    /// Whether there is something to ask again: his words or files, and for what the pendant heard, its words.
    public var hasWhatToAsk: Bool {
        !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || (spoken == nil && pressId == nil && files?.isEmpty == false)
    }

    /// Whether a guess at why it failed may stand under it: never beside a cause Life already named, nor one only a
    /// newer app knows.
    public func mayBeDiagnosed(_ readiness: AskLifeReadiness) -> Bool {
        if code == .agentServiceOff || code == .agentServiceUnreachable { return false }
        if failureAction == .setUpAI || failureAction == .unknown { return false }
        return ![.needsSetup, .paused, .needsAccount].contains(readiness)
    }
}
