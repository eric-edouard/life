import Synchronization

/// The device token kept in memory after the Keychain's first answer. Every client (`SyncStore.client`, each report
/// delivery) reads the token, and a Keychain read is a synchronous call to securityd whose reply buffer libdispatch puts
/// on the calling thread's stack: from a Swift concurrency thread it ran into the stack's guard page (MetricKit
/// `badAccess` in `mach_msg2_internal` / `___chkstk_darwin` under `HealthReporter.deliver`, Dec 2026). Only this app
/// writes the item, through `save` and `clear`, so the kept copy stays right. A miss is not kept: before the first
/// unlock the Keychain answers nothing, and the token must still be found once it does.
internal final class KeptToken: Sendable {
    private let token = Mutex<String?>(nil)

    /// The kept token, or `load`'s answer, kept when there is one. Loads run one at a time, so a `forget` racing a load
    /// is never undone by it.
    internal func read(_ load: () -> String?) -> String? {
        token.withLock { kept in
            if let kept { return kept }
            kept = load()
            return kept
        }
    }

    internal func keep(_ value: String) { token.withLock { $0 = value } }

    internal func forget() { token.withLock { $0 = nil } }
}
