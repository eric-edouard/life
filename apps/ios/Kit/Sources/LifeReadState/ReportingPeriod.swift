import Foundation

/// Only a live answer grants permission. Remember an unconfirmed stop across launches.
@preconcurrency @MainActor
public final class ReportingPeriod {
    private let key: String
    private let defaults: UserDefaults
    private var saving = false
    public private(set) var version = 0
    public private(set) var since: Int64?
    public private(set) var client: String?

    public init(_ key: String, defaults: UserDefaults = .standard) {
        self.key = key
        self.defaults = defaults
    }

    private func stopKey(_ client: String) -> String { "paused.\(key).\(client)" }

    public func begin(client: String, on: Bool) -> Int {
        version += 1
        saving = true
        if !on {
            let name = stopKey(client)
            if let since, self.client == client {
                defaults.set(since, forKey: name)
            } else if defaults.object(forKey: name) == nil {
                defaults.set(Int64.max, forKey: name)
            }
            since = nil
        }
        return version
    }

    public func finish(_ pick: Int, client: String, enabled: Bool) {
        guard version == pick else { return }
        if enabled { defaults.removeObject(forKey: stopKey(client)) }
        version += 1
        saving = false
    }

    public func read(_ token: Int, client: String, on: Bool?, start: Int64?) {
        guard token == version, !saving else { return }
        let name = stopKey(client)
        let stopped = (defaults.object(forKey: name) as? NSNumber)?.int64Value
        let valid = on == true && (start ?? 0) > (stopped ?? 0)
        if stopped != nil && (on == false || valid) { defaults.removeObject(forKey: name) }
        self.client = client
        since = valid ? start : nil
    }

    public func reset() {
        version += 1
        saving = false
        since = nil
        client = nil
    }
}
