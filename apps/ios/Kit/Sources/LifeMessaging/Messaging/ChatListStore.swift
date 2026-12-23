import LifeCache
import LifeActions
import LifeReadState
import LifeTransport
import LifeWire
import Foundation
import Observation

/// The chat list (`read_chat_list`), the archived one, or what one chat filter keeps out (`filterId`): its pages in list order, merged and deduped, the next asked
/// as he scrolls; its filter and row shape; others' typing from the held poll; the tab badge's and "Archived (N)"'s
/// counts, always the server's (never counted from the rows loaded).
@MainActor @Observable
public final class ChatListStore {
    /// What the list reads: changing either drops every page and its version (the shapes never share one).
    struct Shape: Equatable {
        var rows: MessagingRows
        /// Only these networks; nil: all.
        var sources: [String]?
    }

    public let isArchived: Bool
    /// Only the chats this chat filter keeps out of his list; nil: every chat.
    public let filterId: String?
    /// Page one's read: the networks, the counts, the version, and what the list shows (`shown`).
    public private(set) var read = ReadState<ChatList>()
    /// Every page's rows in list order, each chat once.
    public private(set) var rows: [ChatRow] = []
    /// A next page is being read.
    public private(set) var isReadingEarlier = false
    public var rowsBy: MessagingRows { shape.rows }
    public var sources: [String]? { shape.sources }

    @ObservationIgnored var cache: ReadCache?
    private var shape: Shape
    private var pages: [(rows: [ChatRow], earlier: String?)] = []
    private var cursorsAsked: Set<String> = []
    /// Page one's read in flight, and the shape it reads.
    @ObservationIgnored private var reading: (shape: Shape, task: Task<Void, Never>)?
    /// Chats read here since the last list read, their unread 0 until it lands.
    private var chatsReadHere: Set<ChatRef> = []
    private var typing: [ChatRef: (names: [String], stamp: Int)] = [:]
    private var typingStamps = 0
    /// His marks' taps on this list, each with its `ActionState` (`ChatMarking.swift`).
    public var markRuns: ActionRuns<ChatMarkKey> { marksStore.runs }
    let marksStore: ChatMarksStore
    /// Marks he tapped, shown before Life's next list read: what each row shows until it lands, or until Life refuses.
    var marked: [ChatPageTarget: ChatMarks] {
        get { marksStore.values }
        set { marksStore.values = newValue }
    }
    /// His notify picks on a person or a network here (a nil inside: back to the default), shown like `marked` until
    /// the read that carries the scope lands once its run settled: a network's the list's, a person's a page's
    /// (`settlePick`).
    var notified: [NotifyScope: ChatNotify?] = [:]
    /// His signals switches here (`ChatMarkKey.signal`), shown until the list's next read once each run settled
    /// (`settleSettings`).
    var signalled: [ChatMarkKey: Bool] = [:]
    /// What Life answered it kept of each network's switch, until a list read says so too.
    @ObservationIgnored var signalsKept: [ChatMarkKey: Bool] = [:]
    @ObservationIgnored let signalSaves = SettingSaves()
    /// His chat filters turned on or off here, by id, shown until the list's next read once each run settled
    /// (`settleSettings`).
    var filtersTurned: [String: Bool] = [:]
    /// Whether Life is out of reach now (`MessagingStore.isOutOfReach`): every mark asks it before any call.
    @ObservationIgnored var isOutOfReach: () -> Bool = { false }
    @ObservationIgnored var isUnpairedToSend: () -> Bool = { false }
    @ObservationIgnored var isPolling: () -> Bool = { false }
    @ObservationIgnored var didRead: () -> Void = {}
    /// A change of his chat filters was recorded: the other lists (the archived one, a filter's) are read again too.
    @ObservationIgnored var didChangeFilters: (() async -> Void)?
    @ObservationIgnored let api: any LifeAPI
    @ObservationIgnored let actions: LifeActions
    /// His calendar, in his zone: a week's mute ends at this hour 7 days on.
    @ObservationIgnored let calendar: Calendar
    @ObservationIgnored private let reads: LatestRead
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void

    /// The next page is asked when this row from the end appears.
    static let earlierFromEnd = 15
    /// Others' typing clears this long after the last fact naming it.
    static let typingLasts: Duration = .seconds(15)

    init(
        isArchived: Bool, rows: MessagingRows, api: any LifeAPI, reads: LatestRead, calendar: Calendar,
        sleep: @escaping @Sendable (Duration) async throws -> Void, cache: ReadCache? = nil,
        marks: ChatMarksStore? = nil, filterId: String? = nil
    ) {
        self.filterId = filterId
        self.cache = cache
        shape = Shape(rows: rows)
        (self.isArchived, self.api, self.reads, self.calendar, self.sleep) = (isArchived, api, reads, calendar, sleep)
        actions = LifeActions(api: api, now: reads.now)
        marksStore = marks ?? ChatMarksStore(now: reads.now)
        hydrateFromCache()
    }

    /// Attaches `cache` when none was available at launch (before first unlock) and hydrates the initial cached page.
    public func restoreCacheIfNeeded(_ cache: ReadCache?) {
        guard self.cache == nil, let cache else { return }
        self.cache = cache
        guard read.value == nil, pages.isEmpty, reading == nil else { return }
        hydrateFromCache()
    }

    private func hydrateFromCache() {
        guard let held = cache?.load(cacheKey), let list = try? ChatList.parsed(held.text) else { return }
        read.apply(.succeeded(list, held.at))
        read.apply(.failed(.unreachable))
        pages = [(list.chats, list.earlier)]
        settle()
    }

    /// The stores' clock: what a row's time and a mute's end are read against.
    public var now: Date { reads.now() }

    // MARK: Counts

    /// The Messaging tab's badge: chats with unread, over every listed chat, while a list is held (out of reach too).
    /// No list read, or no messaging source: none, whatever the count says.
    public var unreadChats: Int? {
        guard let held = read.value, !held.networkReach.isEmpty else { return nil }
        return held.unreadChats
    }
    /// "Archived (N)"'s N.
    public var archivedCount: Int? { read.value?.archivedCount }
    /// No messaging source is on: "Connect your chats".
    public var hasNoSource: Bool { read.value?.networkReach.isEmpty == true }

    /// A row's unread: a merged row's the sum of its chats', each read here since counting 0.
    public func unread(of row: ChatRow) -> Int {
        if let merged = row.merged {
            return merged.filter { !chatsReadHere.contains($0.ref) }.reduce(0) { $0 + $1.unread }
        }
        return row.ref.map(chatsReadHere.contains) == true ? 0 : row.unread
    }

    /// Who is typing in a row's chat (a merged row: in any of its chats), from the held poll.
    public func typing(in row: ChatRow) -> [String] {
        typing(inChats: row.merged?.map(\.ref) ?? row.ref.map { [$0] } ?? [])
    }

    /// Who is typing in any of `chats` (a chat page's), from the held poll.
    func typing(inChats chats: [ChatRef]) -> [String] { chats.flatMap { typing[$0]?.names ?? [] } }

    // MARK: Reads

    /// Page one, asked `ifNot` the version held: while nothing changed, the list stays as it is. `isWhole` (a `reread`
    /// fact): asked without it. Every later page is dropped when it lands, unless page one ends where it did.
    /// One read of a shape at a time: a refresh joins the one in flight, unless it follows a change (`isAfterChange`:
    /// news, his mark, a card's push), which a read asked before it may miss, or is whole. The read runs in its own task,
    /// so a caller going away (the badge loop on a tab switch) never cancels it.
    public func refresh(isWhole: Bool = false, isAfterChange: Bool = false) async {
        if !isWhole, !isAfterChange, let reading, reading.shape == shape { await reading.task.value; return }
        let (shape, pairing) = (shape, reads.generation.current)
        let task = Task {
            guard reads.generation.current == pairing else { return }
            await readPageOne(shape: shape, isWhole: isWhole)
        }
        reading = (shape, task)
        await task.value
        if reading?.task == task { reading = nil }
    }

    private func readPageOne(shape: Shape, isWhole: Bool) async {
        guard shape == self.shape else { return }
        let ifNot = isWhole ? nil : read.value?.version
        read.apply(.started)
        guard
            let (answer, asked) = await reads.answer(
                slot,
                { [api, isArchived, filterId] in
                    try await api.readChatList(
                        archived: isArchived, before: nil, filter: filterId, ifNot: ifNot,
                        merged: shape.rows == .person, sources: shape.sources)
                }), shape == self.shape
        else { return }
        switch answer {
        case .failure(let error): read.apply(.failed(error))
        case .success(.unchanged(let version, _)):
            if let held = read.value, held.version == version {
                read.apply(.succeeded(held, asked)); didRead()
            } else {
                read.apply(.failed(.unreadable))
            }
            return
        case .success(.value(let list, let text)):
            let persistKey = cacheKey
            let persistGate = cache?.writeGate()
            read.apply(.succeeded(list, asked))
            let page = (rows: list.chats, earlier: list.earlier)
            if isWhole || pages.isEmpty {
                (pages, cursorsAsked) = ([page], [])
            } else {
                let fresh = Set(list.chats.map(\.target))
                for i in pages.indices.dropFirst() { pages[i].rows.removeAll { fresh.contains($0.target) } }
                pages[0] = page
            }
            chatsReadHere = []
            marked = marked.filter {
                marksStore.pageOwned.contains($0.key) || markRuns[.row($0.key)]?.isRunning == true
            }
            await settleSettings(list)
            settle()
            await persistGate?.store(text, key: persistKey, asked: asked)
            didRead()
        }
    }

    /// A row appeared: once it is `earlierFromEnd` from the end, the next page is read, once per cursor.
    public func appeared(_ row: ChatRow) async {
        guard let index = rows.firstIndex(where: { $0.target == row.target }),
            index >= rows.count - Self.earlierFromEnd, let cursor = pages.last?.earlier,
            !cursorsAsked.contains(cursor)
        else { return }
        let shape = shape
        cursorsAsked.insert(cursor)
        isReadingEarlier = true
        defer { if shape == self.shape { isReadingEarlier = false } }
        guard
            let (answer, _) = await reads.answer(
                "\(slot) \(cursor)",
                { [api, isArchived, filterId] in
                    try await api.readChatList(
                        archived: isArchived, before: cursor, filter: filterId, ifNot: nil,
                        merged: shape.rows == .person, sources: shape.sources)
                }), shape == self.shape
        else { return }
        guard case .success(.value(let list, _)) = answer else {
            cursorsAsked.remove(cursor)  // asked again when a row next appears
            return
        }
        guard pages.last?.earlier == cursor else { return }
        pages.append((list.chats, list.earlier))
        settle()
    }

    /// Only these networks (nil: all; one: "Only this one"): page one read again in that shape.
    public func filter(_ sources: [String]?) async {
        await reshape(Shape(rows: shape.rows, sources: sources))
    }

    /// His "Show chats by": the list read again in that shape, with no version; an open chat page stays.
    public func show(by rows: MessagingRows) async {
        await reshape(Shape(rows: rows, sources: shape.sources))
    }

    private func reshape(_ new: Shape) async {
        guard new != shape else { return }
        shape = new
        empty()
        await refresh()
    }

    // MARK: Changes

    /// He read `chat` here (read on open): its count is 0 until the next list read, a merged row's other chats unchanged.
    public func readHere(_ chat: ChatRef) { chatsReadHere.insert(chat) }

    /// Puts back what `readHere` changed, for a read Life refused.
    func unreadHere(_ chats: Set<ChatRef>) { chatsReadHere.subtract(chats) }

    func isReadHere(_ chat: ChatRef) -> Bool { chatsReadHere.contains(chat) }

    /// Who is typing in `chat` now (empty: no one), from a `chat.changed` fact; it clears `typingLasts` after the last.
    func noteTyping(_ names: [String], in chat: ChatRef) {
        typingStamps += 1
        let stamp = typingStamps
        typing[chat] = names.isEmpty ? nil : (names, stamp)
        guard !names.isEmpty else { return }
        Task { [weak self, sleep] in
            guard (try? await sleep(Self.typingLasts)) != nil, let self, typing[chat]?.stamp == stamp else { return }
            typing[chat] = nil
        }
    }

    /// Nothing of this list stays (a pairing change, a new shape).
    func empty() {
        (read, rows, pages, cursorsAsked, chatsReadHere, typing, isReadingEarlier, marked) = (
            ReadState(), [], [], [], [], [:], false, [:]
        )
        (notified, signalled, signalsKept, filtersTurned, reading) = ([:], [:], [:], [:], nil)
    }

    private var cacheKey: String {
        "chat-list-\(isArchived)-\(shape.rows.rawValue)-\((shape.sources ?? []).sorted().joined(separator: ","))"
    }

    private var slot: String { filterId.map { "chats of \($0)" } ?? (isArchived ? "archived chats" : "chats") }

    /// The pages' rows, each once, as his marks show them before Life's next read: a row he archived (or, here, brought
    /// back) leaves, and one he pinned goes on top.
    /// ponytail: an unpinned row keeps its place until the read after the mark, which comes at once.
    func settle() {
        var seen = Set<ChatPageTarget>()
        let shown = pages.flatMap(\.rows).filter {
            seen.insert($0.target).inserted && marks(of: $0).archived == isArchived
        }
        let pinnedHere = shown.filter { $0.marks.pinned == nil && marks(of: $0).pinned != nil }
        rows = pinnedHere + shown.filter { !($0.marks.pinned == nil && marks(of: $0).pinned != nil) }
    }
}
