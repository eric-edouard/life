import Foundation

/// How one of his answers to an ask goes, decided as he gives it: refused, kept for when Life is back, or sent now. Never
/// two sends of one card at once: an answer running there is never replaced or queued over.
public enum AnswerRoute: Equatable, Sendable {
    /// No Life paired and nothing running on the card: refused on the card, as not paired, before anything leaves.
    case refused
    /// Decided for no Life while one runs on the card, or for a pairing that is gone: not paired, the card untouched.
    case notPaired
    /// The same answer already runs on the card: its state, sent once.
    case sameAnswerRunning
    /// Another answer runs on the card (a Later while Send runs).
    case anotherAnswerRunning
    /// Life out of reach: kept, for the Mac `clientID` at `life`, and sent when it is back.
    case queued(PairedLife, clientID: String)
    /// Sent now to `life`, the Life it was decided for.
    case sendNow(PairedLife)

    /// The route of `request`, decided for `target` (nil: no Life paired) while pairing `pairing` holds. `running` is the
    /// answer running on its card, if any is known (`isRunning`: the card's action runs). Only an answer with `.queueIfOutOfReach`
    /// (a tap on a screen, not a notification's) and is not an Undo is kept while Life is out of reach, and only for a
    /// Mac it can name.
    public static func of(
        _ request: AnswerRequest, for target: PairedLife?, pairing: Int, isRunning: Bool, running: AnswerRequest?,
        delivery: DeliveryMode, isOutOfReach: Bool
    ) -> Self {
        guard let target else { return isRunning ? .notPaired : .refused }
        guard target.generation == pairing else { return .notPaired }
        if isRunning { return running == request ? .sameAnswerRunning : .anotherAnswerRunning }
        if delivery == .queueIfOutOfReach, isOutOfReach, let clientID = target.clientID, !clientID.isEmpty,
            !request.isUndo
        {
            return .queued(target, clientID: clientID)
        }
        return .sendNow(target)
    }
}

/// Whether this tap may wait durably for its captured pairing or must be attempted live.
public enum DeliveryMode: Sendable {
    case sendNow, queueIfOutOfReach
}
