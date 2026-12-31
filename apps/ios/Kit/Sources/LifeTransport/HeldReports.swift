import Foundation

/// Reports of failed dictations until Life answers: they fail most when the computer is out of reach. Closed categories
/// only, the newest 20, for the pairing they happened under. Nothing here grants permission: they go once a live
/// answer says Share error reports is on, and Life drops those from before he turned it on.
public struct HeldReports {
    private struct Held: Codable {
        let client: String
        var reports: [PhoneReport.Submission]
    }

    private static let key = "reporting.heldDictationFailures"
    private static let most = 20
    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func reports(for client: String) -> [PhoneReport.Submission] {
        guard let data = defaults.data(forKey: Self.key) else { return [] }
        do {
            let held = try JSONDecoder().decode(Held.self, from: data)
            return held.client == client ? held.reports : []
        } catch { return [] }  // Kept by another version of the app: nothing to send.
    }

    public func add(_ reports: [PhoneReport.Submission], for client: String) {
        let all = Array((self.reports(for: client) + reports).suffix(Self.most))
        do {
            defaults.set(try JSONEncoder().encode(Held(client: client, reports: all)), forKey: Self.key)
        } catch { clear() }
    }

    public func clear() { defaults.removeObject(forKey: Self.key) }
}
