/// Where this process's app events go: the app sets it to its own `appEvent` at launch (`HealthReporter`), so the
/// library records what only it sees — a read Life did not answer, a Mac link the Mac dropped and the dial that
/// replaced it. Unset, nothing is recorded. Ids, states and counts only, never content.
public enum AppEvents {
    /// Set once at launch, before any store sends (`LifelogApp`'s `AppDelegate.init`).
    public nonisolated(unsafe) static var sink: @Sendable (String, [String: String]) -> Void = { _, _ in }

    /// One event of a chain the owner relies on: `EventReporter` caps and sends it.
    public static func record(_ name: String, _ fields: [String: String] = [:]) { sink(name, fields) }
}
