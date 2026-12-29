/// Only app controls use the reserved `life.` prefix. An agent's "skip" is an answer.
public enum AppPillID {
    /// Move to the next card without answering.
    public static let skip = "life.skip"
    /// Accept the suggested person on a contacts card.
    public static let guess = "life.guess"
    /// Submit the selected options together.
    public static let donePicks = "life.done-picks"
    /// Open this phone's reconnect page for a sign-in fix's network (`RequestForOwner.signInNetwork`).
    public static let signInHere: String = "life.sign-in-here"
    /// Free words to an agent's question (`options: []`, `note` in the composer).
    public static let somethingElse: String = "life.something-else"
}
