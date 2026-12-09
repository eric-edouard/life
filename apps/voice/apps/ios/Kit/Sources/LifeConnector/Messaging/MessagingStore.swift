import Foundation
import Observation

/// The Messaging tab's reads: the chat list and the archived one, the chat pages and search, and the held poll that keeps
/// them live while Messaging is in front. The one thing `LifeStore` builds and empties. It reaches the app's one `LifeConnection` only
/// through the two closures `LifeStore` injects (the reach seam): its reads note how they ended (`noteRead`), and every
/// write asks `isOutOfReach` first. `readChatFile` is the one read never noted: a slow file is not a sleeping Mac.
@MainActor @Observable
public final class MessagingStore {
    public let list: ChatListStore
    /// `.archivedChats`' list (`read_chat_list {archived: true}`), read each time that page opens.
    public let archived: ChatListStore
    public let search: ChatSearchStore
    /// Group chats' own pictures, held in memory only (S1); people's faces keep the app's `PictureCache`.
    public let chatPictures: PictureCache
    /// How each of its reads ended, as of when it was asked: `LifeStore.recordConnection`.
    @ObservationIgnored public var noteRead: (Result<Void, MCPError>, Date) -> Void {
        get { reads.noteRead }
        set { reads.noteRead = newValue }
    }
    /// Whether Life is out of reach now (`LifeStore.isOutOfReach`): every write asks it before any call.
    @ObservationIgnored public var isOutOfReach: () -> Bool {
        get { list.isOutOfReach }
        set { (list.isOutOfReach, archived.isOutOfReach) = (newValue, newValue) }
    }

    @ObservationIgnored private let api: any LifeAPI
    @ObservationIgnored private let reads: LatestRead
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private let calendar: Calendar
    /// Every chat page opened under this pairing, each keeping its newest page while closed.
    @ObservationIgnored private var pages: [ChatPageTarget: ChatPageStore] = [:]
    @ObservationIgnored private var poll: Task<Void, Never>?
    @ObservationIgnored private var badge: Task<Void, Never>?
    /// Where the held poll goes on from; nil: from now.
    @ObservationIgnored private var cursor: String?
    /// Whether the app is in front, and its tab: what `follow` last saw.
    @ObservationIgnored private var front: (isActive: Bool, tab: AppTab) = (false, .life)

    /// How long a held poll waits for news.
    static let pollWait: Duration = .milliseconds(50_000)
    /// How long after a failed poll the next one goes.
    static let pollRetry: Duration = .seconds(5)
    /// How often the tab badge is read while Life is selected.
    static let badgeEvery: Duration = .seconds(60)

    public init(
        api: any LifeAPI, generation: PairingGeneration, rows: MessagingRows = .chat,
        now: @escaping @Sendable () -> Date = { Date() }, calendar: Calendar = .autoupdatingCurrent,
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        let reads = LatestRead(generation: generation, now: now)
        (self.api, self.reads, self.sleep, self.calendar) = (api, reads, sleep, calendar)
        list = ChatListStore(isArchived: false, rows: rows, api: api, reads: reads, calendar: calendar, sleep: sleep)
        archived = ChatListStore(isArchived: true, rows: rows, api: api, reads: reads, calendar: calendar, sleep: sleep)
        chatPictures = PictureCache(directory: nil, api: api)
        search = ChatSearchStore(list: list, api: api, reads: reads, sleep: sleep)
    }

    /// The chat page of `target`, the same one each time: open it with `open`, and `close` it when he leaves.
    public func page(_ target: ChatPageTarget) -> ChatPageStore {
        if let page = pages[target] { return page }
        let page = ChatPageStore(
            target: target, list: list, archived: archived, api: api, reads: reads, calendar: calendar, sleep: sleep,
            isInFront: { [weak self] in self.map { $0.front == (true, .messaging) } ?? false })
        pages[target] = page
        return page
    }

    /// Messaging's path changed: every open chat page whose target no page on it shows closes. Two pages of one chat
    /// share its store, so one of them leaving never closes the other's.
    public func closePages(notIn shown: Set<ChatPageTarget>) {
        for (target, page) in pages where page.isOpen && !shown.contains(target) { page.close() }
    }

    /// The app came forward or went away, or the tab changed. Active with Messaging selected: the held poll, and no
    /// badge reads (the list is live). Active with Life selected: the badge read now and every `badgeEvery`, no poll.
    /// In the background: neither.
    public func follow(isActive: Bool, tab: AppTab) {
        front = (isActive, tab)
        let polls = isActive && tab == .messaging
        let badges = isActive && tab == .life
        if !polls {
            poll?.cancel()
            poll = nil
        } else if poll == nil {
            poll = Task { [weak self] in await self?.pollWhileInFront() }
        }
        if polls { Task { await advancePages() } }  // back in Messaging: read on open where the newest is on screen
        if !badges {
            badge?.cancel()
            badge = nil
        } else if badge == nil {
            badge = Task { [weak self] in await self?.readBadgeWhileActive() }
        }
    }

    /// His "Show chats by": both lists read again in that shape; an open chat page stays.
    public func show(by rows: MessagingRows) async {
        await list.show(by: rows)
        await archived.show(by: rows)
    }

    /// A card's push came: the badge read again (Messaging, in front, is already live).
    public func cardPushed() async {
        guard front == (true, .life) else { return }
        await list.refresh()
    }

    /// A chat file's bytes in one form. Never noted in `LifeConnection`: a slow `playable` is not a sleeping Mac.
    public func readChatFile(token: String, form: ChatFileForm) async throws -> Data {
        try await api.readChatFile(token: token, form: form)
    }

    /// An edited message's versions (`read_message_versions`), oldest first; nil when another pairing began meanwhile.
    public func versions(of message: MessageRef) async -> Result<MessageVersions, MCPError>? {
        guard
            let (answer, _) = await reads.answer(
                "versions \(message)",
                { [api] in
                    try await api.readMessageVersions(message: message)
                })
        else { return nil }
        return answer.flatMap { text in Result { try MessageVersions.parsed(text) }.mapError { _ in .unreadable } }
    }

    /// Another pairing, or none: every list empties, and the loops start again under the new one.
    public func startOver() {
        poll?.cancel()
        badge?.cancel()
        (poll, badge, cursor) = (nil, nil, nil)
        for store in [list, archived] {
            store.empty()
            store.markRuns.startOver(pairing: reads.generation.current)
        }
        pages.values.forEach { $0.empty() }
        pages = [:]
        search.empty()
        chatPictures.forgetAsked()
        follow(isActive: front.isActive, tab: front.tab)
    }

    // MARK: Loops

    private func readBadgeWhileActive() async {
        while !Task.isCancelled {
            await list.refresh()
            do { try await sleep(Self.badgeEvery) } catch { return }
        }
    }

    /// One held poll at a time: news applied and polled again at once; a failure noted, polled again after `pollRetry`.
    /// Any failure but the way there (a refused cursor after a Life.app update, an answer not understood) drops the
    /// cursor and reads the list whole, as a `reread` does: else the same refused cursor is asked forever.
    private func pollWhileInFront() async {
        while !Task.isCancelled {
            let cursor = cursor
            guard
                let (answer, _) = await reads.answer(
                    "chat.changed",
                    { [api] in
                        try await api.pollChatChanges(cursor: cursor, wait: Self.pollWait)
                    })
            else { continue }  // another pairing began: poll it from now
            guard !Task.isCancelled else { return }
            let news: ChatChangedPoll
            do { news = try ChatChangedPoll.parsed(answer.get()) } catch {
                if ![.unreachable, .offline, .cancelled].contains(error as? MCPError) {
                    self.cursor = nil
                    await list.refresh(isWhole: true)
                }
                do { try await sleep(Self.pollRetry) } catch { return }
                continue
            }
            self.cursor = news.cursor
            await apply(news.events.map(\.data))
            // Life answered: a list, page or search asked out of reach is asked again; a read on open refused out of
            // reach goes now.
            for store in [list, archived] where store.read.isUnreachable { await store.refresh() }
            for page in pages.values { await page.openIfUnreached() }
            await search.searchIfUnreached()
            await advancePages()
        }
    }

    private func advancePages() async {
        for page in pages.values { await page.advanceIfDue() }
    }

    /// `chat.changed` facts: typing redrawn from the payload alone; each open chat page takes its own; a `reread` reads
    /// the list whole; any other fact (a receipt included: it carries his unread count) reads page one `ifNot`, once per
    /// batch.
    func apply(_ facts: [ChatChanged]) async {
        var (readsList, isWhole) = (false, false)
        for fact in facts {
            if let chat = fact.chat, fact.changes.contains(.typing) {
                list.noteTyping(fact.typing ?? [], in: chat)
            }
            isWhole = isWhole || fact.changes.contains(.reread)
            readsList = readsList || fact.changes.contains { $0 != .typing }
        }
        for page in pages.values { await page.apply(facts) }
        if readsList { await list.refresh(isWhole: isWhole) }
    }
}

extension ChatChangedPoll: ParsedRead {}
