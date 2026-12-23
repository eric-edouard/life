import Foundation

/// The phone's push token, kept until the paired server has it. iOS hands it over at every launch, often before pairing
/// or offline; runs send it (`Driver.run`) until a server says yes, then again after the next launch (the server drops
/// a token APNs refuses, and can't ask for it), for a new token, or for another server.
public enum PushToken {
    private static let tokenKey = "pushToken"
    /// "<server> <token>" the server confirmed: naming the server, pairing another one sends again with no reset.
    private static let sentKey = "pushTokenSent"
    private static let sentAtKey = "pushTokenSentAt"
    /// Re-confirm periodically so a second paired phone recovers if its token was dropped while another phone stayed healthy.
    public static let refreshInterval: TimeInterval = 6 * 3600

    /// Keeps iOS's newest token (hex) for the next run to send, even one the server had.
    public static func keep(_ token: Data, in defaults: UserDefaults = .standard) {
        defaults.set(token.map { String(format: "%02x", $0) }.joined(), forKey: tokenKey)
        defaults.removeObject(forKey: sentKey)
        defaults.removeObject(forKey: sentAtKey)
    }

    /// The kept token, nil until iOS hands one over.
    public static func kept(in defaults: UserDefaults = .standard) -> String? {
        defaults.string(forKey: tokenKey)
    }

    /// Whether this server said yes to iOS's newest token.
    public static func isSent(to server: URL?, in defaults: UserDefaults = .standard) -> Bool {
        guard let token = kept(in: defaults), let server else { return false }
        return defaults.string(forKey: sentKey) == "\(server.absoluteString) \(token)"
    }

    /// Clears the server-confirmed mark so the next run re-uploads the token (after the server dropped a dead one).
    public static func markUnsent(in defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: sentKey)
        defaults.removeObject(forKey: sentAtKey)
    }

    /// Sends the kept token unless this server already confirmed it recently. Returns the `push.device_token` event's
    /// fields when it tried (the outcome and the token's first characters, as the server's `apns.sent` shows them), nil
    /// when nothing was due. A failure is sent again by the next run.
    public static func send(
        with client: ServerClient,
        in defaults: UserDefaults = .standard,
        now: Date = .now
    ) async -> [String: String]? {
        guard let token = defaults.string(forKey: tokenKey), let server = client.server() else { return nil }
        let sent = "\(server.absoluteString) \(token)"
        let lastSentAt = defaults.double(forKey: sentAtKey)
        let fresh = lastSentAt > 0 && now.timeIntervalSince1970 - lastSentAt < refreshInterval
        guard defaults.string(forKey: sentKey) != sent || !fresh else { return nil }
        let ok: Bool
        do {
            try await client.setNotificationPushToken(token)
            ok = true
        } catch {
            ok = false
        }
        if ok {
            defaults.set(sent, forKey: sentKey)
            defaults.set(now.timeIntervalSince1970, forKey: sentAtKey)
        }
        return ["outcome": ok ? "sent" : "failed", "token": String(token.prefix(8))]
    }
}
