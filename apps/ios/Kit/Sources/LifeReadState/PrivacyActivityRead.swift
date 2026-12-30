/// Settings survive a scene change. Permission to show the computer's recent attempts does not.
public struct PrivacyActivityRead {
    public private(set) var attempt = 0
    public private(set) var refreshedClient: String?
    private var reading = false

    public init() {}

    public mutating func invalidate() {
        attempt += 1
        disconnect()
    }

    public mutating func disconnect() {
        refreshedClient = nil
        reading = false
    }

    public mutating func reconnect() {
        // A successful settings read can itself restore the connection.
        if !reading && refreshedClient == nil { invalidate() }
    }

    public mutating func begin() -> Int {
        refreshedClient = nil
        reading = true
        return attempt
    }

    public mutating func finish(_ started: Int, client: String?, current: String?, succeeded: Bool) {
        guard reading, started == attempt else { return }
        reading = false
        refreshedClient = succeeded && client == current ? client : nil
    }
}
