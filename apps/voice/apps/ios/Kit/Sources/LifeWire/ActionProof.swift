import Foundation
import Wire

/// What an action proves when it succeeds.
public enum ActionProof: Sendable, Equatable {
    case answered(AnswerResult)
    /// A change recorded (an appointment removed or restored).
    case recorded
}

extension AnswerRequest {
    /// This answer tapped again after `state`: on a bubble run that stopped with its remainder, the remainder card (the
    /// unsent bubbles alone), never the card whose first bubbles went; any other answer as it is.
    public func retried(after state: ActionState<ActionProof>) -> Self {
        guard case .failed(let failure, _) = state, let remainder = failure.stopped?.remainder, !leavesOpen else {
            return self
        }
        var again = self
        again.ref = remainder
        again.cardVersion = failure.stopped?.remainderCardVersion
        return again
    }
}
