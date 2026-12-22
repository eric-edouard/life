import Synchronization

/// Where this process's app events go: the app sets it to its own `appEvent` at launch (`HealthReporter`), the one writer
/// of what the library records (`MCPClient`, `MacLinkDialer` take it at init, so a test passes its own). Ids, states and
/// counts only, never content.
public enum AppEvents {
    public typealias Sink = @Sendable (String, [String: String]) -> Void
    /// Boxed: a bare closure read out of a `Mutex` comes back wrapped once more on each read, until calling it
    /// overflows the stack.
    private struct Installed: Sendable { let sink: Sink }
    private static let installed = Mutex(Installed { _, _ in })

    /// Set at launch, before any store sends (`LifeApp`'s `AppDelegate.init`, each `NotificationService`'s init).
    public static var sink: Sink {
        get { installed.withLock { $0 }.sink }
        set { installed.withLock { $0 = Installed(sink: newValue) } }
    }

    /// One event of a chain the owner relies on: `EventReporter` caps and sends it.
    public static func record(_ name: String, _ fields: [String: String] = [:]) { sink(name, fields) }
}
