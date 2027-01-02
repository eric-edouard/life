import LifeCache
import LifeActions
import LifeReadState
import LifeSettingsCore
import LifeTransport
import LifeWire
import Foundation
import Observation

/// The chat list (`read_chat_list`), the archived one, or what one chat filter keeps out (`filterId`): its pages in list order, merged and deduped, the next asked
/// as he scrolls; its filter and row shape; others' typing from the held poll; the tab badge's and "Archived (N)"'s
/// counts, always the server's (never counted from the rows loaded).
@MainActor @Observable
public final class ChatListStore {
    /// What the list reads: the shapes never share a version or a cursor.
    struct Shape: Equatable {
        var rows: MessagingRows
        /// Only these networks; nil: all.
        var sources: [String]?
    }

    @ObservationIgnored var vaultHide: ((Set<String>) async -> Void)?
    @ObservationIgnored var vaultCapture: ((ChatPage) -> Void)?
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
    /// Life answered for this shape, or its first page was kept from the last launch: only then is "no chats" a fact.
    public var isShapeRead: Bool { readShape == shape }
    /// Out of reach left this shape without its answer: it is read again once Life is back.
    var needsRead: Bool { read.isUnreachable || (read.value != nil && !isShapeRead) }

    @ObservationIgnored var cache: ReadCache?
    private var shape: Shape
    private var pages: [(rows: [ChatRow], earlier: String?)] = []
    /// The shape `read` and the pages' cursors answer; nil since a shape change, until its read lands.
    private var readShape: Shape?
    /// Each row mode's rows over every network, what a filter or a mode picked shows until its read lands. Never the
    /// archived list's: its shape changes only before it shows.
    @ObservationIgnored private var base: [MessagingRows: [ChatRow]] = [:]
    /// No held row matched the shape picked: the rows before it stay up until its read lands.
    @ObservationIgnored private var isStandingIn = false
    /// The last row that appeared before this shape's read landed: it may be near enough the end to ask the next page.
    @ObservationIgnored private var appearedEarly: ChatRow?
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
    /// Temporary UI reveal ("Show hidden" in Settings → Privacy → Hidden): never persisted to disk cache.
    @ObservationIgnored public var showsHiddenInLife: () -> Bool = { false }
    @ObservationIgnored var didRead: () -> Void = {}
    /// A change of his chat filters was recorded: the other lists (the archived one, a filter's) are read again too.
    @ObservationIgnored var didChangeFilters: (() async -> Void)?
    @ObservationIgnored let api: any LifeMessagingAPI & OwnerRequestAnswerLifeAPI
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
        isArchived: Bool, rows: MessagingRows, api: any LifeMessagingAPI & OwnerRequestAnswerLifeAPI,
        reads: LatestRead, calendar: Calendar,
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

    /// The last launch's list as the phone kept it, and when it was read; nil when none, or an older build's.
    private func heldList() -> (list: ChatList, at: Date)? {
        guard let held = cache?.load(cacheKey), let list = try? ChatList.parsed(held.text) else { return nil }
        return (list, held.at)
    }

    private func hydrateFromCache() {
        guard let (list, at) = heldList() else { return }
        read.apply(.succeeded(list, at))
        read.apply(.failed(.unreachable))
        readShape = shape
        pages = [(list.chats, list.earlier)]
        settle()
        keepBase()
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
        let includeHidden = showsHiddenInLife()
        let ifNot = isWhole || !isShapeRead ? nil : read.value?.version
        read.apply(.started)
        guard
            let (answer, asked) = await reads.answer(
                slot,
                { [api, isArchived, filterId, includeHidden] in
                    try await api.readChatList(
                        archived: isArchived, before: nil, filter: filterId, ifNot: ifNot,
                        merged: shape.rows == .person, sources: shape.sources, includeHidden: includeHidden)
                }), shape == self.shape, includeHidden == showsHiddenInLife()
        else { return }
        switch answer {
        case .failure(let error):
            read.apply(.failed(error))
            endStandIn()
        case .success(.unchanged(let version, _)):
            if let held = read.value, held.version == version {
                read.apply(.succeeded(held, asked)); keepBase(); didRead()
            } else {
                read.apply(.failed(.unreadable))
            }
            return
        case .success(.value(let list, let text)):
            // Never persist temporarily revealed hidden items to disk cache.
            let persistGate = shape.sources == nil && !includeHidden && !showsHiddenInLife() ? cache?.writeGate() : nil
            let persistKey = cacheKey
            read.apply(.succeeded(list, asked))
            let page = (rows: list.chats, earlier: list.earlier)
            if isWhole || pages.isEmpty || !isShapeRead {
                (pages, cursorsAsked) = ([page], [])
            } else {
                let fresh = Set(list.chats.map(\.target))
                for i in pages.indices.dropFirst() { pages[i].rows.removeAll { fresh.contains($0.target) } }
                pages[0] = page
            }
            (readShape, isStandingIn) = (shape, false)
            chatsReadHere = []
            marked = marked.filter {
                marksStore.pageOwned.contains($0.key) || markRuns[.row($0.key)]?.isRunning == true
            }
            settle()
            keepBase()
            await settleSettings(list)
            if let row = appearedEarly {
                appearedEarly = nil
                Task { await appeared(row) }
            }
            await persistGate?.store(text, key: persistKey, asked: asked)
            didRead()
        }
    }

    /// A row appeared: once it is `earlierFromEnd` from the end, the next page is read, once per cursor.
    public func appeared(_ row: ChatRow) async {
        guard isShapeRead else {
            appearedEarly = row
            return
        }
        guard let index = rows.firstIndex(where: { $0.target == row.target }),
            index >= rows.count - Self.earlierFromEnd, let cursor = pages.last?.earlier,
            !cursorsAsked.contains(cursor)
        else { return }
        let shape = shape
        cursorsAsked.insert(cursor)
        isReadingEarlier = true
        defer { if shape == self.shape { isReadingEarlier = false } }
        let includeHidden = showsHiddenInLife()
        guard
            let (answer, _) = await reads.answer(
                "\(slot) \(cursor)",
                { [api, isArchived, filterId, includeHidden] in
                    try await api.readChatList(
                        archived: isArchived, before: cursor, filter: filterId, ifNot: nil,
                        merged: shape.rows == .person, sources: shape.sources, includeHidden: includeHidden)
                }), shape == self.shape, includeHidden == showsHiddenInLife()
        else { return }
        guard case .success(.value(let list, _)) = answer else {
            cursorsAsked.remove(cursor)  // asked again when a row next appears
            return
        }
        guard pages.last?.earlier == cursor else { return }
        pages.append((list.chats, list.earlier))
        settle()
        keepBase()
    }

    /// Only these networks (nil: all; one: "Only this one"): their rows held here at once, then page one read in that
    /// shape.
    public func filter(_ sources: [String]?) async {
        await reshape(Shape(rows: shape.rows, sources: sources))
    }

    /// His "By person" or "By app": the same, in the other row mode; an open chat page stays.
    public func show(by rows: MessagingRows) async {
        await reshape(Shape(rows: rows, sources: shape.sources))
    }

    private func reshape(_ new: Shape) async {
        guard new != shape else { return }
        shape = new
        (readShape, cursorsAsked, isReadingEarlier, appearedEarly) = (nil, [], false, nil)
        showHeld()
        await refresh()
    }

    /// The new shape's rows as far as they are held, with no cursor: the mode's base (this session's, else the last
    /// launch's), else what is on screen. When none of them match, what is on screen stays until the read lands.
    private func showHeld() {
        if !isArchived, base[shape.rows] == nil, let (list, _) = heldList() { base[shape.rows] = list.chats }
        let held = (base[shape.rows] ?? pages.flatMap(\.rows)).filter(isAsked)
        isStandingIn = held.isEmpty
        guard !held.isEmpty else { return }
        pages = [(held, nil)]
        settle()
    }

    /// The read failed with other networks' rows still up: they leave, for they are not what he picked.
    private func endStandIn() {
        guard isStandingIn else { return }
        isStandingIn = false
        pages = [(pages.flatMap(\.rows).filter(isAsked), nil)]
        settle()
    }

    /// Whether the shape's networks take `row`, as Life's list decides it (`isAsked`, `chat-list.ts`: a merged row by any
    /// of its chats), so its answer never takes back a row shown here.
    private func isAsked(_ row: ChatRow) -> Bool {
        guard let sources = shape.sources else { return true }
        return sources.contains(row.source) || row.merged?.contains { sources.contains($0.ref.source) } == true
    }

    /// What a read of this shape says about the mode's base: every network's rows replace it; some networks' rows update
    /// theirs in place and take out those gone.
    private func keepBase() {
        guard !isArchived, isShapeRead else { return }
        let fresh = pages.flatMap(\.rows)
        guard shape.sources != nil else {
            base[shape.rows] = fresh
            return
        }
        let byTarget = Dictionary(fresh.map { ($0.target, $0) }, uniquingKeysWith: { first, _ in first })
        base[shape.rows] = base[shape.rows]?.compactMap { isAsked($0) ? byTarget[$0.target] : $0 }
    }

    /// Drops the first page kept on disk and the rows held for a filter: a hidden or deleted chat never comes back from
    /// either.
    public func dropHeld() {
        cache?.clear()
        base = [:]
    }

    /// Cancels in-flight reads and clears both in-memory rows/read state and disk cache (keeping the user's shape).
    public func purgeInMemoryAndDisk() {
        reading?.task.cancel()
        reading = nil
        dropHeld()
        (read, rows, pages, cursorsAsked, chatsReadHere, typing, isReadingEarlier) = (
            ReadState(), [], [], [], [], [:], false
        )
        (readShape, isStandingIn, appearedEarly) = (nil, false, nil)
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

    /// Nothing of this list stays, his filter included (a pairing change).
    func empty() {
        (read, rows, pages, cursorsAsked, chatsReadHere, typing, isReadingEarlier, marked) = (
            ReadState(), [], [], [], [], [:], false, [:]
        )
        (notified, signalled, signalsKept, filtersTurned, reading) = ([:], [:], [:], [:], nil)
        (shape.sources, readShape, base, isStandingIn, appearedEarly) = (nil, nil, [:], false, nil)
    }

    /// The pictures the rows show: people's and groups' own.
    public var pictureIDs: [String] { rows.flatMap(\.pictureIDs) }

    private var cacheKey: String {
        "chat-list-\(isArchived)-\(shape.rows.rawValue)-"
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
