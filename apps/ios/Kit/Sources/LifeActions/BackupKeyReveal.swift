import LifeWire

/// One tap authorizes one read, on the same pairing. A system prompt may briefly take the app out of the foreground.
public struct BackupKeyReveal: Sendable {
    public enum Failure: Sendable { case refused, unreadable }

    private let canKeep: Bool
    private var active = false
    private var attempt = 0
    private var checking: (id: String, pairing: PairedLife?)?
    private var approved = false
    public private(set) var shown: (id: String, key: String)?
    public private(set) var failure: (id: String, reason: Failure)?

    public init(canKeep: Bool) { self.canKeep = canKeep }

    public mutating func begin(_ id: String, pairing: PairedLife?) -> Int? {
        guard canKeep, active else { return nil }
        reset()
        checking = (id, pairing)
        return attempt
    }

    public mutating func finish(
        _ token: Int, passed: Bool, pairing: PairedLife?, read: (String) -> String?
    ) {
        guard token == attempt, let check = checking else { return }
        guard check.pairing == pairing else {
            reset()
            return
        }
        guard passed else {
            checking = nil
            failure = (check.id, .refused)
            return
        }
        approved = true
        readIfReady(pairing: pairing, read: read)
    }

    public mutating func resume(pairing: PairedLife?, read: (String) -> String?) {
        active = true
        readIfReady(pairing: pairing, read: read)
    }

    public mutating func pause(background: Bool) {
        active = false
        shown = nil
        if background { reset() }
    }

    /// The view left, its pairing changed, or another tap superseded the previous check.
    public mutating func reset() {
        attempt += 1
        checking = nil
        approved = false
        shown = nil
        failure = nil
    }

    private mutating func readIfReady(pairing: PairedLife?, read: (String) -> String?) {
        guard active, approved, let check = checking else { return }
        reset()
        guard pairing == check.pairing else { return }
        if let key = read(check.id) {
            shown = (check.id, key)
        } else {
            failure = (check.id, .unreadable)
        }
    }
}
