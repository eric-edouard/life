import Foundation

/// Reports of failed dictations until Life answers: they fail most when the computer is out of reach. Closed categories
/// only, the newest 20, for the pairing they happened under. Nothing here grants permission: they go once a live
/// answer says Share error reports is on, and Life drops those from before he turned it on.
public struct HeldReports {
    private struct Held: Codable {
        let client: String
        var reports: [PhoneReport.Submission]
        /// When an older Life last refused one: nothing is offered again for an hour.
        var refusedAt: Date?
    }

    private static let key = "reporting.heldDictationFailures"
    private static let most = 20
    private static let refusedFor: TimeInterval = 3_600
    /// One refused all this time is no computer waiting for its update.
    private static let keptFor: TimeInterval = 7 * 86_400
    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    private func held(for client: String) -> Held {
        let none = Held(client: client, reports: [])
        guard let data = defaults.data(forKey: Self.key) else { return none }
        do {
            let held = try JSONDecoder().decode(Held.self, from: data)
            return held.client == client ? held : none
        } catch { return none }  // Kept by another version of the app: nothing to send.
    }

    public func reports(for client: String) -> [PhoneReport.Submission] { held(for: client).reports }

    /// Those to offer now: none within an hour of a refusal.
    public func due(for client: String, now: Date = .now) -> [PhoneReport.Submission] {
        let held = held(for: client)
        if let refusedAt = held.refusedAt, now.timeIntervalSince(refusedAt) < Self.refusedFor { return [] }
        return held.reports
    }

    public func add(_ reports: [PhoneReport.Submission], for client: String) {
        keep(reports, for: client, refusedAt: held(for: client).refusedAt)
    }

    /// Life is too old to know this report: it waits for the update, without the part added last.
    public func refused(_ report: PhoneReport.Submission, for client: String, now: Date = .now) {
        let isOld = now.timeIntervalSince1970 - Double(report.at) / 1000 > Self.keptFor
        keep(isOld ? [] : [report.withoutAppleError], for: client, refusedAt: now)
    }

    private func keep(_ reports: [PhoneReport.Submission], for client: String, refusedAt: Date?) {
        let all = Array((self.reports(for: client) + reports).suffix(Self.most))
        do {
            defaults.set(
                try JSONEncoder().encode(Held(client: client, reports: all, refusedAt: refusedAt)), forKey: Self.key)
        } catch { clear() }
    }

    public func clear() { defaults.removeObject(forKey: Self.key) }
}
