import Foundation
import LifeNavigation
import LifeTransport
import LifeUI
import LifeWire
import Observation

/// What opens global search (`OutsideThread.search`): the tab it is opened from, whose own things come first.
struct SearchPresentation: Hashable {
    let origin: AppTab
}

/// What his computer finds, in two steps: his messages, Life's answers and the words seen on its screen
/// (`search_chat_messages`, `search_phone` `fast`), then what was said aloud and the screen by meaning (`search_phone`
/// `deep`). While he types, what an earlier read found
/// stays up as long as it still matches, so nothing blinks; a read he typed past applies nothing. His typing shows at
/// once; only what arrives eases in.
@MainActor @Observable
final class SearchStore {
    private static let debounce: Duration = .milliseconds(180)
    private static let fastLimit = 12
    private static let deepLimit = 8
    private static let maxQueryLength = 500

    private(set) var messages: [ChatMessageSearchReply.Hit] = []
    private(set) var turns: [PhoneSearchHit] = []
    private(set) var screens: [PhoneSearchHit] = []
    private(set) var transcripts: [PhoneSearchHit] = []
    private(set) var notices: [String] = []
    private(set) var isSearching = false
    /// His computer gave no answer: what shows is this phone's alone.
    private(set) var hasFailed = false

    private var activeQuery = ""
    private var task: Task<Void, Never>?

    /// Searches `raw`; `isRetry` searches the same words again.
    func update(query raw: String, api: any LifeAPI, isOutOfReach: Bool, isRetry: Bool = false) {
        let query = String(raw.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Self.maxQueryLength))
        guard query != activeQuery || isRetry else { return }
        activeQuery = query
        task?.cancel()
        notices = []
        hasFailed = !query.isEmpty && isOutOfReach
        isSearching = !query.isEmpty && !isOutOfReach
        if hasFailed { forgetComputersHits() } else { keepWhatStillMatches(GlobalSearch.tokens(of: query)) }
        guard isSearching else { return }
        task = Task { [weak self] in
            do { try await Task.sleep(for: Self.debounce) } catch { return }
            await self?.search(query, api: api)
        }
    }

    /// The page then says what shows is this phone's alone.
    private func forgetComputersHits() { (messages, turns, screens, transcripts) = ([], [], [], []) }

    private func keepWhatStillMatches(_ tokens: [String]) {
        messages.removeAll {
            !GlobalSearch.matches(GlobalSearch.plainSnippet($0.message.snippet), tokens: tokens)
        }
        turns.removeAll { !GlobalSearch.matches("\($0.title) \($0.snippet)", tokens: tokens) }
        screens.removeAll { !GlobalSearch.matches("\($0.title) \($0.snippet)", tokens: tokens) }
        transcripts.removeAll { !GlobalSearch.matches("\($0.title) \($0.snippet)", tokens: tokens) }
    }

    private func search(_ query: String, api: any LifeAPI) async {
        async let messagesRead = searchMessages(query, api: api)
        async let turnsRead = searchPhone(query, tier: .fast, limit: Self.fastLimit, api: api)
        let (foundMessages, foundTurns) = await (messagesRead, turnsRead)
        guard !Task.isCancelled else { return }
        guard foundMessages != nil || foundTurns != nil else {
            Motion.animate {
                (hasFailed, isSearching) = (true, false)
                forgetComputersHits()
            }
            return
        }
        Motion.animate {
            if let foundMessages { messages = foundMessages.hits }
            if let foundTurns {
                turns = foundTurns.hits(of: .lifeTurn)
                screens = GlobalSearch.merged(foundTurns.hits(of: .screen), with: screens)
            }
        }
        let foundDeep = await searchPhone(query, tier: .deep, limit: Self.deepLimit, api: api)
        guard !Task.isCancelled else { return }
        Motion.animate {
            if let foundDeep {
                transcripts = foundDeep.hits(of: .transcript)
                screens = GlobalSearch.merged(foundTurns?.hits(of: .screen) ?? [], with: foundDeep.hits(of: .screen))
                notices = foundDeep.notices ?? []
            }
            isSearching = false
        }
    }

    private func searchMessages(_ query: String, api: any LifeAPI) async -> ChatMessageSearchReply? {
        do { return try await api.searchChatMessages(q: query, limit: Self.fastLimit) } catch { return nil }
    }

    private func searchPhone(
        _ query: String, tier: PhoneSearchReply.Tier, limit: Int, api: any LifeAPI
    ) async -> PhoneSearchReply? {
        do { return try await api.searchPhone(query: query, tier: tier, limit: limit) } catch { return nil }
    }
}
