import Foundation
import LifeCache
import LifeNavigation
import LifeThreadState
import Observation

/// What the Search tab remembers and searches. Stays on this phone, and clears on pairing change or hidden/deleted items.
@MainActor @Observable
final class SearchHistoryStore {
    private static let searchHistoryKey = "search_history"

    /// The Search tab's live query and result board.
    @ObservationIgnored let search = SearchStore()
    /// What he opened and searched last, on this phone alone.
    var recents = SearchRecents()

    @ObservationIgnored private let cache: ReadCache
    @ObservationIgnored private let isShowingHidden: @MainActor () -> Bool

    init(cache: ReadCache, isShowingHidden: @escaping @MainActor () -> Bool) {
        self.cache = cache
        self.isShowingHidden = isShowingHidden
    }

    func load() {
        guard let kept = cache.load(Self.searchHistoryKey) else { return }
        do {
            recents = try JSONDecoder().decode(SearchRecents.self, from: Data(kept.text.utf8))
        } catch {
            // Kept by another version: a list of shortcuts, begun again.
            recents = SearchRecents()
        }
    }

    /// He searched `words`, and opened `find` when there is one.
    func note(_ words: String, opening find: SearchFind? = nil) {
        guard !isShowingHidden() else { return }
        if let find { recents.note(find, words: words) } else { recents.note(words: words) }
        keep()
    }

    func forgetHistory() {
        guard !recents.isEmpty else { return }
        recents = SearchRecents()
        keep()
    }

    /// The results on screen and the history both: he hid or deleted something, or it is another Life.
    func forgetAll() {
        search.startOver()
        forgetHistory()
    }

    private func keep() {
        do {
            let data = try JSONEncoder().encode(recents)
            cache.store(String(decoding: data, as: UTF8.self), key: Self.searchHistoryKey)
        } catch {
            // Unsaved, it lasts until the app closes.
        }
    }
}
