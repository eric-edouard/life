import Foundation
import Observation

/// Messaging's search across every chat (`search_chat_messages`, D28): one read per pause in his typing, the newest
/// asked applying alone; the chats named like the words, then the messages holding them, newest first, earlier hits
/// appended as he scrolls. Each opens its chat page.
@MainActor @Observable
public final class ChatSearchStore {
    /// The words searched now, trimmed; empty: no search.
    public private(set) var query = ""
    public private(set) var read = ReadState<ChatSearch>()
    /// Every page's hits, newest first, each message once.
    public private(set) var hits: [ChatSearch.Hit] = []
    public private(set) var isReadingEarlier = false

    private var earlier: String?
    @ObservationIgnored private var pause: Task<Void, Never>?
    @ObservationIgnored private let list: ChatListStore
    @ObservationIgnored private let api: any LifeAPI
    @ObservationIgnored private let reads: LatestRead
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void

    /// How long his typing pauses before the words are searched.
    static let pauseFor: Duration = .milliseconds(150)

    init(
        list: ChatListStore, api: any LifeAPI, reads: LatestRead,
        sleep: @escaping @Sendable (Duration) async throws -> Void
    ) {
        (self.list, self.api, self.reads, self.sleep) = (list, api, reads, sleep)
    }

    /// The chats named like the words (at most 5).
    public var chats: [ChatSearch.Chat] {
        guard !query.isEmpty else { return [] }
        let local = list.rows.filter { $0.name.localizedCaseInsensitiveContains(query) }.flatMap { row in
            (row.merged?.map(\.ref) ?? row.ref.map { [$0] } ?? []).map {
                ChatSearch.Chat(ref: $0, name: row.name, source: $0.source, picture: row.picture)
            }
        }
        var seen: Set<ChatRef> = []
        return Array((local + (read.value?.chats ?? [])).filter { seen.insert($0.ref).inserted }.prefix(5))
    }

    /// He typed: the old words' hits go, and the new ones are searched once he pauses.
    public func type(_ words: String) {
        let q = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q != query else { return }  // a space more: the same search
        pause?.cancel()
        query = q
        (read, hits, earlier, isReadingEarlier) = (ReadState(), [], nil, false)
        guard !q.isEmpty else { return }
        pause = Task { [weak self, sleep] in
            guard (try? await sleep(Self.pauseFor)) != nil, !Task.isCancelled else { return }
            await self?.search(q)
        }
    }

    /// The same words searched again at once (after a read that failed).
    public func again() async {
        guard !query.isEmpty else { return }
        pause?.cancel()
        let q = query
        let task = Task { await search(q) }
        pause = task
        await task.value
    }

    /// The words searched again once Life answers, when their search found it out of reach: never left blank.
    func searchIfUnreached() async {
        guard !query.isEmpty, read.isUnreachable else { return }
        await again()
    }

    /// The hits before the oldest shown, asked when the end comes near; once per cursor.
    public func readEarlier() async {
        guard !isReadingEarlier, let cursor = earlier else { return }
        let q = query
        isReadingEarlier = true
        defer { if q == query { isReadingEarlier = false } }
        guard
            let (answer, _) = await reads.answer(
                "search \(q) \(cursor)",
                { [api] in
                    try await api.searchChatMessages(q: q, before: cursor, sources: nil)
                }), q == query, earlier == cursor, case .success(let text) = answer,
            let found = try? ChatSearch.parsed(text)
        else { return }
        let shown = Set(hits.map(\.message.id))
        hits += found.hits.filter { !shown.contains($0.message.id) }
        earlier = found.earlier
    }

    /// The page a hit opens: its own chat around it, merged rows or not.
    public func opening(_ hit: ChatSearch.Hit) -> (target: ChatPageTarget, around: MessageRef) {
        (.chat(hit.chat.ref), hit.message.id)
    }

    /// The page a name match opens: with chats shown by person, the merged page holding it; else (or a chat no merged
    /// row holds) the chat.
    /// ponytail: the person is found on the list's loaded rows; a chat further down opens alone until the wire names it.
    public func opening(_ chat: ChatSearch.Chat) -> ChatPageTarget {
        guard list.rowsBy == .person,
            let person = list.rows.first(where: { $0.merged?.contains { $0.ref == chat.ref } == true })?.person
        else { return .chat(chat.ref) }
        return .person(person)
    }

    /// Nothing of the search stays (a pairing change).
    func empty() {
        pause?.cancel()
        (query, read, hits, earlier, isReadingEarlier) = ("", ReadState(), [], nil, false)
    }

    private func search(_ q: String) async {
        guard !Task.isCancelled, q == query else { return }
        read.apply(.started)
        guard
            let (answer, asked) = await reads.answer(
                "search",
                { [api] in
                    try await api.searchChatMessages(q: q, before: nil, sources: nil)
                }), q == query
        else { return }
        switch answer {
        case .failure(let error): read.apply(.failed(error))
        case .success(let text):
            guard let found = try? ChatSearch.parsed(text) else {
                read.apply(.failed(.unreadable))
                return
            }
            read.apply(.succeeded(found, asked))
            (hits, earlier) = (found.hits, found.earlier)
        }
    }
}
