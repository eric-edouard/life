import Foundation
import LifeNavigation
import LifeTransport
import LifeWire
import Observation

/// What opens inside global search (`OutsideThread.search`).
struct SearchPresentation: Hashable {
    let origin: AppTab
}

/// Coordinates progressive tiered search on the Mac (Tier 1: `search_chat_messages` + `search_phone(fast)`;
/// Tier 2: `search_phone(deep)` transcripts) with debounce and stale-query cancellation.
@MainActor @Observable
final class SearchStore {
    private static let debounce: Duration = .milliseconds(180)
    private static let fastLimit = 12
    private static let deepLimit = 8

    private(set) var chatHits: [ChatMessageSearchReply.Hit] = []
    private(set) var lifeHits: [PhoneSearchHit] = []
    private(set) var transcriptHits: [PhoneSearchHit] = []
    private(set) var notices: [String] = []
    private(set) var isSearchingFast = false
    private(set) var isSearchingDeep = false
    private(set) var failedRemote = false

    private var activeQuery = ""
    private var task: Task<Void, Never>?

    func update(query raw: String, api: any LifeAPI, isOutOfReach: Bool) {
        let query = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard query != activeQuery else { return }
        activeQuery = query
        task?.cancel()
        task = nil

        guard !query.isEmpty else {
            clearRemote()
            return
        }
        if isOutOfReach {
            clearRemote()
            failedRemote = true
            return
        }

        failedRemote = false
        isSearchingFast = true
        isSearchingDeep = false
        notices = []

        task = Task { [weak self] in
            do {
                try await Task.sleep(for: Self.debounce)
            } catch {
                return
            }
            guard let self, !Task.isCancelled, self.activeQuery == query else { return }
            await self.runTiers(query: query, api: api)
        }
    }

    func retry(api: any LifeAPI, isOutOfReach: Bool) {
        let q = activeQuery
        activeQuery = ""
        update(query: q, api: api, isOutOfReach: isOutOfReach)
    }

    func cancel() {
        task?.cancel()
        task = nil
    }

    private func clearRemote() {
        chatHits = []
        lifeHits = []
        transcriptHits = []
        notices = []
        isSearchingFast = false
        isSearchingDeep = false
        failedRemote = false
    }

    private func runTiers(query: String, api: any LifeAPI) async {
        // Tier 1: Mac fast keyword FTS (chat messages + full Life thread history) in parallel.
        async let chatsTask: ChatMessageSearchReply? = try? api.searchChatMessages(q: query, limit: Self.fastLimit)
        async let lifeTask: PhoneSearchReply? = try? api.searchPhone(query: query, tier: .fast, limit: Self.fastLimit)
        let (chatsReply, lifeReply) = await (chatsTask, lifeTask)
        guard !Task.isCancelled, activeQuery == query else { return }

        isSearchingFast = false
        if chatsReply == nil, lifeReply == nil {
            failedRemote = true
            chatHits = []
            lifeHits = []
            transcriptHits = []
            return
        }
        failedRemote = false
        chatHits = chatsReply?.hits ?? []
        lifeHits = lifeReply?.hits ?? []

        // Tier 2: Deep background search (pendant spoken transcripts).
        isSearchingDeep = true
        let deepReply = try? await api.searchPhone(query: query, tier: .deep, limit: Self.deepLimit)
        guard !Task.isCancelled, activeQuery == query else { return }
        isSearchingDeep = false
        transcriptHits = deepReply?.hits ?? []
        notices = deepReply?.notices ?? []
    }
}
