import LifeActions
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeWire
import Foundation
import Observation
import Wire

/// Chat or merged conversation. Keep only the newest page on close. Sends belong to ChatSends.
@MainActor @Observable
public final class ChatPageStore {
    public let target: ChatPageTarget
    /// The latest read's answer: the head (`chat`), the draft. Its `messages` are only that read's. The display
    /// rebuilds only when what it draws from the head changes: a read starting or failing redraws nothing.
    public private(set) var read = ReadState<ChatPage>() {
        didSet {
            let (was, now) = (oldValue.value?.chat, read.value?.chat)
            if was?.isGroup != now?.isGroup || was?.languages != now?.languages { rebuildDisplay() }
        }
    }
    /// The page carries reach for its first member only. A network-only update refreshes the list.
    public var networkReach: NetworkReach? {
        guard let chat = read.value?.chat else { return nil }
        if let source = chat.ref?.source ?? chat.merged?.first?.ref.source, let listedAt = list.read.loadedAt,
            listedAt >= (read.loadedAt ?? .distantPast), let listed = listedReach(source)
        {
            return listed
        }
        return chat.networkReach
    }

    private func listedReach(_ source: String) -> NetworkReach? {
        list.read.value?.networkReach.first { $0.source == source }?.reach
    }

    /// Show each affected network once, including quieter chats merged under the same person.
    public var networkNotices: [(source: String, title: String, reach: NetworkReach)] {
        guard let chat = read.value?.chat else { return [] }
        let head = chat.ref?.source ?? chat.merged?.first?.ref.source
        return chat.networks.compactMap { source in
            guard let reach = source == head ? networkReach : listedReach(source),
                let title = reach.notice(NetworkName.name(source))
            else { return nil }
            return (source, title, reach)
        }
    }

    /// Show hidden messages until the page closes.
    public var showsHidden = false { didSet { rebuildDisplay() } }
    public private(set) var isReadingEarlier = false
    public private(set) var isReadingLater = false
    private var loops: [LoopKey: URL] = [:]
    private var unreadLoops: Set<LoopKey> = []
    private struct LoopKey: Hashable {
        let page: UUID
        let token: String
    }
    /// The ticks' bounds, per chat: the newest of his messages the other side read, and received (1:1 only).
    private var theirs: [ChatRef: MessageRef] = [:]
    private var delivered: [ChatRef: MessageRef] = [:]

    /// Oldest page first, each oldest message first, with the cursor of what comes before it. Every page read stays
    /// held while the page is open: scrolling back down never meets a hole.
    private struct HeldPage {
        var messages: [ChatMessage]
        var earlier: String?
        init(_ messages: some Sequence<ChatMessage>, _ earlier: String?) {
            self.messages = Array(messages)
            self.earlier = earlier
        }
    }
    private var pages: [HeldPage] = [] { didSet { rebuildDisplay() } }
    /// Where the page last grew: true for above or in place (an earlier page, an arrival), false below the newest held
    /// (a later page of a page opened around an older message). The view keeps that edge still.
    public private(set) var keepsBottomOnGrowth = true
    private var later: String?
    private var resume: String?
    private var isStart = false
    private var holdsNewest = true
    /// True while any view has this page open.
    public private(set) var isOpen = false
    /// Each open's number: an answer to an earlier open applies nothing.
    private var opening = 0
    private var seeded: ChatPage?
    /// Remember the opened message on reconnect. Place unread dividers at the newest page.
    private var around: MessageRef?
    private var isAround: Bool { around != nil }
    /// Each chat's `readThrough.mine` when this open read its first page, before read on open moved it.
    private var mineAtOpen: [ChatRef: MessageRef] = [:]
    /// The messages the view has on screen, as each bubble reports it: read on open waits for the newest drawn among them.
    @ObservationIgnored private var onScreen: Set<MessageRef> = []
    private var advancedThrough: MessageRef?
    /// His newest mark tap here, shown until a read of the chat's marks after it settles.
    private var marked: ChatMarks? {
        get { list.marked[target] }
        set { list.marked[target] = newValue }
    }
    @ObservationIgnored private var window: Task<Void, Never>?
    @ObservationIgnored private let list: ChatListStore
    @ObservationIgnored private let archived: ChatListStore
    @ObservationIgnored private let api: any LifeAPI
    /// The thumbs asked ahead while open (`warmThumbs`): every one queued, those still waiting, and the one run asking
    /// them; all end on close.
    @ObservationIgnored private var warmed: Set<String> = []
    @ObservationIgnored private var thumbsToWarm: [String] = []
    @ObservationIgnored private var warming: Task<Void, Never>?
    @ObservationIgnored private let reads: LatestRead
    @ObservationIgnored private let calendar: Calendar
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
    /// The app is active with Messaging selected: read on open marks nothing he hasn't seen.
    @ObservationIgnored private let isInFront: () -> Bool

    static let advanceEvery: Duration = .seconds(2)
    /// A run of one sender ends after this much quiet.
    static let runGap: TimeInterval = 120

    init(
        target: ChatPageTarget, list: ChatListStore, archived: ChatListStore, api: any LifeAPI, reads: LatestRead,
        calendar: Calendar, sleep: @escaping @Sendable (Duration) async throws -> Void, isInFront: @escaping () -> Bool
    ) {
        (self.target, self.list, self.archived, self.api, self.reads) = (target, list, archived, api, reads)
        self.calendar = calendar
        (self.sleep, self.isInFront) = (sleep, isInFront)
    }

    // MARK: What the page shows

    /// Every message held, oldest first, hidden ones included.
    public private(set) var messages: [ChatMessage] = []
    public private(set) var shown: [(message: ChatMessage, look: ChatMessage.Look)] = []
    public private(set) var places: [ChatRuns.Place] = []
    public private(set) var days: [ChatDisplayDay] = []
    public private(set) var language: String?
    /// Each held message's place in `messages`: a row's ticks compare places without scanning the page. Observed, so
    /// a row redraws its ticks when a message its receipt names arrives after the receipt.
    private var positions: [MessageRef: Int] = [:]

    @ObservationIgnored var reconcileSends: ([ChatMessage]) -> Void = { _ in }
    private func rebuildDisplay() {
        // Held pages are already in time order, which the run-detecting sort passes through in one scan.
        messages = pages.flatMap(\.messages).sorted { $0.at < $1.at }
        positions = Dictionary(messages.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { a, _ in a })
        reconcileSends(messages)
        shown = messages.compactMap { m in m.look(showsHidden: showsHidden).map { (m, $0) } }
        places = ChatRuns.of(
            shown.map(\.message), gap: Self.runGap,
            showsNames: read.value?.chat.isGroup == true, calendar: calendar)
        var grouped: [ChatDisplayDay] = []
        for (i, pair) in shown.enumerated() {
            let item = ChatDisplayItem(message: pair.message, look: pair.look, place: places[i], index: i)
            if let day = places[i].newDay ?? (grouped.isEmpty ? calendar.startOfDay(for: pair.message.at) : nil) {
                grouped.append(ChatDisplayDay(day: day, items: [item]))
            } else {
                grouped[grouped.count - 1].items.append(item)
            }
        }
        days = grouped
        language = ChatLanguage.of(
            theirs: messages.reversed().filter { !$0.fromMe && !$0.text.isEmpty }.prefix(30).map(\.text),
            languages: read.value?.chat.languages)
    }

    /// Whether he is at the newest drawn (the view says so as he scrolls): an arrival keeps the bottom still only then,
    /// so above it nothing he reads moves.
    public var isAtNewest = true

    /// He scrolled: with the chat's newest held, nothing will grow below him unasked, so growth keeps the bottom still
    /// again (an earlier page, a row measured above).
    public func scrolled() {
        if later == nil, !keepsBottomOnGrowth { keepsBottomOnGrowth = true }
    }

    /// Asks to show the foot (he started something there): the view scrolls down on each.
    public private(set) var footAsks = 0
    public func goToFoot() {
        (isAtNewest, keepsBottomOnGrowth) = (true, true)
        footAsks += 1
    }

    /// Called before anything at the foot grows (a draft being written): at the newest it stays in view, above it nothing
    /// he reads moves.
    public func footWillGrow() { keepsBottomOnGrowth = isAtNewest }

    /// Count messages below the visible anchor for the new messages pill. A missing anchor counts as zero.
    public func shownCount(after id: MessageRef) -> Int {
        let ids = shown.map(\.message.id)
        return ids.firstIndex(of: id).map { ids.count - $0 - 1 } ?? 0
    }

    /// The newest message of `chat` drawn: what a send into it has seen up to.
    public func newest(in chat: ChatRef) -> MessageRef? { shown.last { $0.message.chat == chat }?.message.id }

    /// The other messages drawn stamped in `id`'s second, as refs: a typed card's `sameSecond`.
    public func sameSecond(as id: MessageRef) -> [String] {
        guard let seen = messages.first(where: { $0.id == id }) else { return [] }
        let second = seen.at.timeIntervalSince1970.rounded(.down)
        return shown.map(\.message)
            .filter { $0.id != id && $0.chat == seen.chat && $0.at.timeIntervalSince1970.rounded(.down) == second }
            .map(\.id.description)
    }

    public var holdsStart: Bool { isStart }
    public var hasEarlier: Bool { earlierCursor != nil }
    /// Where the page before what is held starts; it moves on each earlier page read.
    public var earlierCursor: String? { pages.first?.earlier }
    public var hasLater: Bool { later != nil }

    public var chats: [ChatRef] {
        target.chatRef.map { [$0] } ?? read.value?.chat.merged?.map(\.ref) ?? []
    }

    /// Send receipts only for eligible chats, each through its newest incoming message.
    public var readReceiptSources: [String] { receipts().map(\.chat.source) }

    /// Typing indicators expire 15 seconds after the latest update.
    public var typing: [String] { list.typing(inChats: chats) }

    /// Show the first held incoming message after each chat’s opening read position once caught up.
    public var unreadDividers: Set<MessageRef> {
        var dividers: Set<MessageRef> = []
        for (chat, mine) in mineAtOpen {
            // Hidden ones included: his read-through point may be a message he hid since.
            let own = messages.filter { $0.chat == chat }
            let after: ArraySlice<ChatMessage>
            if let i = own.firstIndex(where: { $0.id == mine }) {
                after = own[(i + 1)...]
            } else if later == nil, !isAround, !isStart {
                after = own[...]
            } else {
                continue
            }
            let first = after.first { !$0.fromMe && $0.look(showsHidden: showsHidden) != nil }
            if let first { dividers.insert(first.id) }
        }
        return dividers
    }

    /// Read and delivery ticks use the bounds of the original chat.
    public func delivery(of message: ChatMessage) -> ChatMessage.Delivery? {
        guard message.fromMe else { return nil }
        // A chat's bounds are its own messages, so their places in the whole page order them as in the chat.
        guard let i = positions[message.id] else { return message.delivery }
        let isBy = { [self] (bound: MessageRef?) in
            bound.flatMap { positions[$0] }.map { i <= $0 && messages[$0].chat == message.chat } ?? false
        }
        if isBy(theirs[message.chat]) { return .read }
        if isBy(delivered[message.chat]) { return .delivered }
        return message.delivery ?? .sent
    }

    // MARK: Drafts

    /// Every visible draft card of the page (a person page: every network's), whole, oldest first per chat; his own
    /// typed cards stand in through his Sends instead.
    public var drafts: [ChatPage.DraftCard] { (read.value?.drafts ?? []).filter { !$0.typed && $0.draft != nil } }

    /// The page's draft card `ref`, as the page has it now.
    public func draftCard(_ ref: String) -> ChatPage.DraftCard? { drafts.first { $0.requestForOwner == ref } }

    // MARK: Reads

    internal func refreshDraftState() async {
        seeded = nil
        if isOpen { resume = nil; await readNewest() }
    }

    /// Open at the newest message or a link target, resetting hidden messages and the unread divider.
    public func open(around message: MessageRef? = nil) async {
        opening += 1
        let mine = opening
        (isOpen, showsHidden, around, onScreen, mineAtOpen, marked) = (true, false, message, [], [:], nil)
        advancedThrough = nil  // each open reads the chat again: he may have marked it unread since
        if let row = list.rows.first(where: { $0.target == target }), seeded?.messages.first?.id != row.last.id {
            seeded = nil
        }
        await openPage(around: message, opening: mine)
    }

    /// A prefetched newest page stays in memory only, and never marks a chat read.
    func seed(_ page: ChatPage) {
        guard !isOpen else { return }
        seeded = page
        read.apply(.succeeded(page, reads.now()))
        pages = [HeldPage(page.messages.reversed(), page.earlier)]
    }

    func needsPrefetch(newest: MessageRef) -> Bool {
        guard !isOpen else { return false }
        if seeded?.messages.first?.id == newest { return false }
        seeded = nil
        return true
    }

    private func openPage(around message: MessageRef?, opening mine: Int) async {
        holdsNewest = message == nil
        if message == nil, let seeded {
            // Shown at once, then read again: the prefetch may predate a draft or an arrival.
            self.seeded = nil
            await showOpened(seeded, asked: reads.now())
            await readNewest()
            return
        }
        read.apply(.started)
        guard
            let (answer, asked) = await reads.answer(
                slot,
                { [api, target] in
                    try await api.readMessagingChatPage(target, before: nil, after: nil, around: message, limit: nil)
                }), mine == opening
        else { return }
        guard let page = parsed(answer) else { return }
        await showOpened(page, asked: asked)
    }

    private func showOpened(_ page: ChatPage, asked: Date) async {
        warmThumbs(of: page)  // a prefetched page's own, now that it is open
        read.apply(.succeeded(page, asked))
        if let person = page.chat.personNotify { await list.settlePick(.person(person.person), read: person.notify) }
        keepsBottomOnGrowth = true
        pages = [HeldPage(page.messages.reversed(), page.earlier)]
        resume = page.resume
        (later, isStart, theirs, delivered) = (page.later, page.isStart, [:], [:])
        receive(page.readThrough.theirs, page.readThrough.delivered, in: chats.first)
        if let merged = page.chat.merged {
            for member in merged { mineAtOpen[member.ref] = member.mine }
        } else if let chat = chats.first, let mine = page.readThrough.mine {
            mineAtOpen[chat] = mine
        }
        await advanceIfDue()
    }

    /// Retry an empty open when the poll reconnects.
    func openIfUnreached() async {
        guard isOpen, read.isUnreachable else { return }
        await open(around: around)
    }

    /// The page before the oldest held, asked when the top comes near; once per cursor.
    public func readEarlier() async {
        guard isOpen, !isReadingEarlier, let cursor = pages.first?.earlier else { return }
        let mine = opening
        isReadingEarlier = true
        defer { if mine == opening { isReadingEarlier = false } }
        guard
            let (answer, _) = await reads.answer(
                "\(slot) earlier",
                { [api, target] in
                    try await api.readMessagingChatPage(target, before: cursor, after: nil, around: nil, limit: nil)
                }), mine == opening, pages.first?.earlier == cursor, let page = parsed(answer)
        else { return }
        let held = Set(messages.map(\.id))
        keepsBottomOnGrowth = true
        pages.insert(HeldPage(page.messages.reversed().filter { !held.contains($0.id) }, page.earlier), at: 0)
        isStart = page.isStart
    }

    /// The page after the newest held (opened around an older message), asked when the bottom comes near.
    public func readLater() async {
        guard isOpen, !isReadingLater, let cursor = later else { return }
        let mine = opening
        isReadingLater = true
        defer { if mine == opening { isReadingLater = false } }
        guard
            let (answer, _) = await reads.answer(
                "\(slot) later",
                { [api, target] in
                    try await api.readMessagingChatPage(target, before: nil, after: cursor, around: nil, limit: nil)
                }), mine == opening, later == cursor, let page = parsed(answer)
        else { return }
        let held = Set(messages.map(\.id))
        keepsBottomOnGrowth = false
        pages.append(HeldPage(page.messages.reversed().filter { !held.contains($0.id) }, page.earlier))
        later = page.later
        holdsNewest = later == nil
        await advanceIfDue()
    }

    /// He left the page: the newest page stays for the next open, and only when it holds the chat's newest.
    public func close() {
        opening += 1
        (isOpen, onScreen, isReadingEarlier, isReadingLater) = (false, [], false, false)
        window?.cancel()
        window = nil
        warming?.cancel()
        (warming, warmed, thumbsToWarm) = (nil, [], [])
        (loops, unreadLoops) = ([:], [])
        (reacting, actFailures, unsending) = ([:], [:], [:])
        if pages.count > 1 { isStart = false }  // only the newest page stays: the chat's start is no longer held
        pages = later == nil && holdsNewest ? Array(pages.suffix(1)) : []
        if pages.isEmpty { later = nil }
    }

    // MARK: Read on open

    /// An offscreen arrival must become visible before the page can advance its read position.
    public func shows(_ message: MessageRef, _ isShown: Bool) async {
        if isShown { onScreen.insert(message) } else { onScreen.remove(message) }
        await advanceIfDue()
    }

    /// Read on open (D7, §10.4): with the chat's newest on screen and Messaging in front, each chat is read in Life
    /// through its newest, at most once per `advanceEvery`. The quiet write of `ChatListStore.readOnOpen`: no
    /// `ActionState`, a failure silent, and out of reach no call; the next poll that returns asks again.
    func advanceIfDue() async {
        guard isOpen, let drawn = shown.last?.message.id, onScreen.contains(drawn), later == nil, isInFront(),
            let newest = messages.last,
            newest.id != advancedThrough, window == nil
        else { return }
        window = Task { [weak self, sleep] in
            do { try await sleep(Self.advanceEvery) } catch { return }
            guard let self else { return }
            window = nil
            await advanceIfDue()
        }
        let was = advancedThrough
        advancedThrough = newest.id
        guard await list.readOnOpen(target, through: readThrough(), receipts: receipts()) else {
            if advancedThrough == newest.id { advancedThrough = was }
            window?.cancel()
            window = nil
            return
        }
    }

    private func receipts() -> [ChatAct] {
        guard let chat = read.value?.chat else { return [] }
        if let merged = chat.merged { return merged.compactMap(\.receipt) }
        guard let ref = chat.ref else { return [] }
        let incoming = messages.last { !$0.fromMe && $0.chat == ref && $0.id.source == ref.source }
        let receipt = ChatAct.read(
            incoming?.id, in: ref, isOn: chat.signals?.readReceipts, isTaken: chat.takes?.readReceipts)
        return receipt.map { [$0] } ?? []
    }

    /// Each chat through its own newest: held here, or (a merged page's member with none held) its `merged[].last`.
    /// Only a message of the chat's own source: a call from the phone's call log is shown in it but is not its message.
    private func readThrough() -> [ChatMarksChange.Chat] {
        let held = messages
        let newest = { (chat: ChatRef) in held.last { $0.chat == chat && $0.id.source == chat.source } }
        guard let merged = read.value?.chat.merged else {
            return chats.compactMap { chat in newest(chat).map { ChatMarksChange.Chat(chat, readInLifeThrough: $0.id) }
            }
        }
        return merged.sorted { $0.last.at > $1.last.at }.map { member in
            let newest = newest(member.ref)
            let through = newest.map { $0.at >= member.last.at ? $0.id : member.last.id } ?? member.last.id
            return ChatMarksChange.Chat(member.ref, readInLifeThrough: through)
        }
    }

    /// Draft and reread events can tag a message already behind the cursor. Keep the cursor
    /// invalid until a newest-page read succeeds, even when a newer request cancels this one.
    func apply(_ facts: [ChatChanged]) async {
        let chats = Set(chats)
        var reads = false
        for fact in facts where fact.changes.contains(.reread) || fact.chat.map(chats.contains) == true {
            if isOpen, let receipt = fact.readThrough, fact.changes.contains(.receipt) {
                receive(receipt.theirs, receipt.delivered, in: fact.chat)
            }
            if fact.changes.contains(.draft) || fact.changes.contains(.reread) { resume = nil }
            reads = reads || fact.changes.contains { ![.typing, .receipt, .networkReach].contains($0) }
        }
        guard reads else { return }
        seeded = nil
        if isOpen { await readNewest() }
    }

    /// The newest page again, folded into what is held: each message it holds replaced, the new ones placed by time
    /// (one stamped before the newest held, a group member's sent offline or a merged member's late source, included).
    private func readNewest() async {
        guard later == nil else { return }  // opened around an older message: the later pages bring it
        let resume = resume
        let mine = opening
        guard
            let (answer, asked) = await reads.answer(
                "\(slot) newest",
                { [api, target] in
                    try await api.readMessagingChatPage(target, before: nil, after: resume, around: nil, limit: nil)
                }), mine == opening, later == nil, !pages.isEmpty
        else { return }
        if resume != nil, case .failure(let error) = answer, error.isRefusal {
            self.resume = nil
            await readNewest()
            return
        }
        guard let page = parsed(answer)
        else { return }
        self.resume = page.resume ?? self.resume
        read.apply(.succeeded(page, asked))
        // His settled tap gives way to the marks just read.
        if markRun?.isRunning != true {
            marked = nil
            list.marksStore.pageOwned.remove(target)
        }
        let held = Set(messages.map(\.id))
        var fresh = Dictionary(page.messages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        // One write, one rebuild.
        pages = pages.map { kept in
            var kept = kept
            kept.messages = kept.messages.map { m in fresh.removeValue(forKey: m.id) ?? m }
            return kept
        }
        if resume == nil, page.earlier != nil, !page.messages.contains(where: { held.contains($0.id) }) {
            // More arrived than one page holds: nothing overlaps, so the fresh page starts again from its own cursor.
            keepsBottomOnGrowth = true
            pages = [HeldPage(page.messages.reversed(), page.earlier)]
            isStart = page.isStart
        } else {
            // Arrivals join the newest held page, so a close keeps them with it.
            let added = page.messages.reversed().filter { fresh[$0.id] != nil }
            if !added.isEmpty, !pages.isEmpty {
                keepsBottomOnGrowth = isAtNewest
                pages[pages.count - 1].messages += added
            }
        }
        receive(page.readThrough.theirs, page.readThrough.delivered, in: chats.first)
        await advanceIfDue()
    }

    /// One chat's read-through bounds, kept for that chat alone: a merged page's receipts never cross its members.
    private func receive(_ read: MessageRef?, _ received: MessageRef?, in chat: ChatRef?) {
        guard let chat else { return }
        theirs[chat] = read ?? theirs[chat]
        delivered[chat] = received ?? delivered[chat]
    }

    /// "Hide in Life" (`isHidden`) or Show in Life again: the bubble leaves (or draws as any) at once, back if Life refuses.
    @discardableResult
    public func hide(_ message: ChatMessage, isHidden: Bool = true) async -> Bool {
        set(message.id, hidden: isHidden)
        guard await list.hide(message, isHidden: isHidden) else {
            set(message.id, hidden: !isHidden)
            return false
        }
        return true
    }

    // MARK: Marks

    /// The chat's Life-only marks as its info sheet shows them: his newest tap's here, else its read's (a merged page's
    /// folded as its row's). Nil before the first read.
    public var marks: ChatMarks? { marked ?? read.value?.chat.marks }

    /// How his newest mark tap here went, under Messaging's list's `markRuns`.
    public var markRun: ActionState<ActionProof>? { list.markRuns[.row(target)] }

    /// His tap of `mark` on this chat (its info sheet): each chat marked once, by its read act or the marks writer, through
    /// Messaging's list whether or not either list has loaded a row of it. The page and both lists' rows show it at
    /// once (archived, it leaves Messaging's list for the archived one) and go back if Life refuses. True once Life
    /// recorded it.
    @discardableResult
    public func mark(_ mark: ChatMarkTap) async -> Bool {
        guard let was = marks else { return false }
        let through = readThrough()
        let chats = through.isEmpty ? self.chats.map { ChatMarksChange.Chat($0) } : through
        list.marksStore.pageOwned.insert(target)
        return await list.mark(target, chats: chats, shown: was, mark, receipts: receipts()) { shown in
            archived.settle()
            return { [self] in archived.settle() }
        }
    }

    /// Nothing of this page stays (a pairing change).
    func empty() {
        close()
        seeded = nil
        (pages, later, read, mineAtOpen, advancedThrough, theirs, delivered, marked) = (
            [], nil, ReadState(), [:], nil, [:], [:], nil
        )
    }

    private func set(_ id: MessageRef, hidden: Bool) {
        for p in pages.indices {
            if let i = pages[p].messages.firstIndex(where: { $0.id == id }) { pages[p].messages[i].hidden = hidden }
        }
    }

    // MARK: His acts on a message

    /// His reaction on its way, by message: drawn at half strength until it went, then solid until the page reads it.
    public enum ReactionChange: Equatable, Sendable {
        case adding(String, isSent: Bool)
        case removing(isSent: Bool)
    }

    /// His reactions on their way, by message.
    public private(set) var reacting: [MessageRef: ReactionChange] = [:]
    /// Why his last act on a message didn't go ("Reaction not sent: …"), under it until his next.
    public private(set) var actFailures: [MessageRef: String] = [:]
    /// His Unsend, by message: true while it goes, false once gone; drawn at once, before the page reads it again.
    public private(set) var unsending: [MessageRef: Bool] = [:]
    /// Each message's last act: the next one goes once it ended, so two taps on one message never cross.
    @ObservationIgnored private var acting: [MessageRef: Task<String?, Never>] = [:]

    /// His reaction `key` on `message`: pending at once, sent or taken back as `send` says (its failure's line, or nil
    /// once it went). `animate` draws the outcome.
    public func react(
        _ key: String, on message: MessageRef, animate: @escaping (() -> Void) -> Void,
        send: @escaping () async -> String?
    ) {
        actFailures[message] = nil
        reacting[message] = .adding(key, isSent: false)
        after(message, send) { [self] failure in
            animate {
                reacting[message] = failure == nil ? .adding(key, isSent: true) : nil
                actFailures[message] = failure
            }
        }
    }

    /// His reaction on `message` taken back, as `react`.
    public func unreact(
        on message: MessageRef, animate: @escaping (() -> Void) -> Void, send: @escaping () async -> String?
    ) {
        actFailures[message] = nil
        reacting[message] = .removing(isSent: false)
        after(message, send) { [self] failure in
            animate {
                reacting[message] = failure == nil ? .removing(isSent: true) : nil
                actFailures[message] = failure
            }
        }
    }

    /// His Unsend of `message`, after his yes: "Unsending…" at once, then gone, or back with Life's reason.
    public func unsend(
        _ message: MessageRef, animate: @escaping (() -> Void) -> Void, send: @escaping () async -> String?
    ) {
        actFailures[message] = nil
        animate { [self] in unsending[message] = true }
        after(message, send) { [self] failure in
            animate {
                unsending[message] = failure == nil ? false : nil
                actFailures[message] = failure
            }
        }
    }

    /// The page read `message`'s reactions again: his sent change is in them now.
    public func reactionsRead(on message: MessageRef) {
        switch reacting[message] {
        case .removing(isSent: true), .adding(_, isSent: true): reacting[message] = nil
        default: break
        }
    }

    /// Runs `send` once the message's act before it ended, then `ended` with its outcome, only while it is still the
    /// message's latest act on the same open page: a later act's optimistic state and a closed page are never overwritten.
    private func after(
        _ message: MessageRef, _ send: @escaping () async -> String?, ended: @escaping (String?) -> Void
    ) {
        let before = acting[message]
        let generation = opening
        let act = Task {
            _ = await before?.value
            return await send()
        }
        acting[message] = act
        Task { [self] in
            let failure = await act.value
            guard acting[message] == act else { return }
            acting[message] = nil
            if opening == generation { ended(failure) }
        }
    }

    // MARK: Files

    /// A file's bytes in `form` (`read_chat_file`): a sticker, a voice note, a photo copied whole.
    public func readFile(token: String, form: ChatFileForm) async throws -> Data {
        try await api.readChatFile(token: token, form: form)
    }

    /// A GIF's loop on `page`, once read (`keepLoop`).
    public func loop(of token: String, on page: UUID) -> URL? { loops[LoopKey(page: page, token: token)] }

    /// Whether `token`'s loop could not be read on `page`.
    public func isLoopUnread(_ token: String, on page: UUID) -> Bool {
        unreadLoops.contains(LoopKey(page: page, token: token))
    }

    /// A file that needs a URL (a GIF's loop), into `page`'s own temp files. A page left mid-read tries again next time.
    public func keepLoop(_ file: ChatFile, form: ChatFileForm, named name: String, on page: UUID) async {
        let key = LoopKey(page: page, token: file.token)
        guard file.present, loops[key] == nil, !unreadLoops.contains(key) else { return }
        do {
            loops[key] = try await PageTempFiles.shared.file("\(file.token)-\(form)", named: name, page: page) {
                [api] in try await api.readChatFile(token: file.token, form: form)
            }
        } catch {
            if !Task.isCancelled { unreadLoops.insert(key) }
        }
    }

    private var slot: String { "page \(target)" }

    private func parsed(_ answer: Result<ChatPage, MCPError>) -> ChatPage? {
        switch answer {
        case .failure(let error):
            read.apply(.failed(error))
            return nil
        case .success(let page):
            warmThumbs(of: page)
            return page
        }
    }

    /// Thumbs read at once in a row, so many at a time.
    static let thumbsAtOnce = 4

    /// The thumbs a page brings (its photos, videos and links' pictures), read as soon as it comes so a row scrolling in
    /// finds its picture already here (`MCPClient.readChatFile` keeps the bytes in memory and shares a read under way).
    /// One run per page store, `thumbsAtOnce` at a time; the newest page's first, as the page he is heading to. Each token
    /// once; a failure is the row's own read to show.
    private func warmThumbs(of page: ChatPage) {
        guard isOpen else { return }  // a prefetched page waits for its open
        let tokens = page.messages.flatMap(Self.thumbTokens).filter { warmed.insert($0).inserted }
        guard !tokens.isEmpty else { return }
        thumbsToWarm.insert(contentsOf: tokens, at: 0)
        guard warming == nil else { return }
        warming = Task { @MainActor [weak self, api] in
            await withTaskGroup(of: Void.self) { group in
                var running = 0
                while true {
                    while running < ChatPageStore.thumbsAtOnce, !Task.isCancelled,
                        let token = self?.nextThumbToWarm()
                    {
                        running += 1
                        group.addTask {
                            // Only the cache matters here: a thumb that failed is read and shown by its row.
                            do { _ = try await api.readChatFile(token: token, form: .thumb) } catch {}
                        }
                    }
                    // Done once nothing runs or waits, in the same main-actor turn: a page coming now starts a new run.
                    guard running > 0 else {
                        if !Task.isCancelled { self?.warming = nil }
                        break
                    }
                    await group.next()
                    running -= 1
                }
            }
        }
    }

    private func nextThumbToWarm() -> String? { thumbsToWarm.isEmpty ? nil : thumbsToWarm.removeFirst() }

    static func thumbTokens(of message: ChatMessage) -> [String] {
        message.files.filter { $0.present && ($0.kind == .photo || $0.kind == .video) }.map(\.token)
            + [message.link?.image].compactMap(\.self)
    }
}
