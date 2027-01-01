/// A relayed connection can become direct while the sheet stays open.
public enum EncryptionWindow: Sendable {
    case checking, local, remote

    /// A remote Mac needs another check even when no move is in progress.
    public func shouldRefresh(mac: Bool, busy: Bool, state: String?) -> Bool {
        (mac && self != .local) || busy || state == "waiting" || state == "encrypting"
    }
}
