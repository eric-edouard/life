/// Where this process's app events go: the app sets it to its own `appEvent` at launch (`HealthReporter`), the one writer
/// of what the library records (`MCPClient`, `MacLinkDialer` take it at init, so a test passes its own). Ids, states and
/// counts only, never content.
public enum AppEvents {
    /// Set once at launch, before any store sends (`LifelogApp`'s `AppDelegate.init`).
    public nonisolated(unsafe) static var sink: @Sendable (String, [String: String]) -> Void = { _, _ in }

    /// One event of a chain the owner relies on: `EventReporter` caps and sends it.
    public static func record(_ name: String, _ fields: [String: String] = [:]) { sink(name, fields) }
}
