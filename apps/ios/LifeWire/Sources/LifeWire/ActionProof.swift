/// What an action proves when it succeeds.
public enum ActionProof: Sendable, Equatable {
    case answered(AnswerResult)
    /// A change recorded (an appointment removed or restored).
    case recorded
}
