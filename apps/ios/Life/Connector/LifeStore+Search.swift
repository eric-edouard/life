import LifeThreadState
import Foundation
import LifeNavigation

/// What the Search tab remembers. It stays on this phone, and goes with the pairing and with anything he hides or deletes.
extension LifeStore {
    private static let searchHistoryKey = "search_history"

    func loadSearchHistory() {
        guard let kept = cache.load(Self.searchHistoryKey) else { return }
        do {
            searchRecents = try JSONDecoder().decode(SearchRecents.self, from: Data(kept.text.utf8))
        } catch {
            // Kept by another version: a list of shortcuts, begun again.
            searchRecents = SearchRecents()
        }
    }

    /// He searched `words`, and opened `find` when there is one.
    func noteSearch(_ words: String, opening find: SearchFind? = nil) {
        guard !showsHiddenInLife else { return }
        if let find { searchRecents.note(find, words: words) } else { searchRecents.note(words: words) }
        keepSearchHistory()
    }

    func forgetSearchHistory() {
        guard !searchRecents.isEmpty else { return }
        searchRecents = SearchRecents()
        keepSearchHistory()
    }

    /// The results on screen and the history both: he hid or deleted something, or it is another Life.
    func forgetSearch() {
        search.startOver()
        forgetSearchHistory()
    }

    private func keepSearchHistory() {
        do {
            let data = try JSONEncoder().encode(searchRecents)
            cache.store(String(decoding: data, as: UTF8.self), key: Self.searchHistoryKey)
        } catch {
            // Unsaved, it lasts until the app closes.
        }
    }
}
