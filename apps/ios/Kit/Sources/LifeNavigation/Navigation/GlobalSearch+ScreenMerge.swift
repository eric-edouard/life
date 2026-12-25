import Foundation
import LifeWire
import Wire

extension GlobalSearch {
    /// Merges deep semantic screen hits into fast lexical hits, skipping duplicates by id, ref, or same
    /// `(appName, title)` within a 10-minute stint window.
    public static func mergeScreenHits(fast: [PhoneSearchHit], deep: [PhoneSearchHit]) -> [PhoneSearchHit] {
        var merged = fast
        for hit in deep where !merged.contains(where: { isSameScreenStint($0, hit) }) {
            merged.append(hit)
        }
        return merged
    }

    private static let screenStintWindowSeconds: TimeInterval = 10 * 60

    private static func isSameScreenStint(_ a: PhoneSearchHit, _ b: PhoneSearchHit) -> Bool {
        if a.id == b.id { return true }
        if let refA = a.screenRef, let refB = b.screenRef, refA == refB { return true }
        let titleA = a.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let titleB = b.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !titleA.isEmpty, titleA == titleB else { return false }
        let appA = (a.appName ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let appB = (b.appName ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard appA == appB else { return false }
        guard let dateA = Date(wire: a.at), let dateB = Date(wire: b.at) else {
            return !a.at.isEmpty && a.at == b.at
        }
        return abs(dateA.timeIntervalSince(dateB)) <= screenStintWindowSeconds
    }
}
