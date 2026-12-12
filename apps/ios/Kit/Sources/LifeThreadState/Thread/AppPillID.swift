/// Only app controls use the reserved `life.` prefix. An agent's "skip" is an answer.
public enum AppPillID {
    /// Move to the next card without answering.
    public static let skip = "life.skip"
    /// Accept the suggested person on a contacts card.
    public static let guess = "life.guess"
    /// Submit the selected options together.
    public static let donePicks = "life.done-picks"
}
