import LifeActions
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeWire
import Foundation
import Observation
import Wire

/// Chat or merged conversation. Keep only the newest page once closed. Sends belong to ChatSends.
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
    /// Whether this page draws `chat` among a person's chats.
    public func merges(_ chat: ChatPageTarget) -> Bool {
        guard let chat = chat.chatRef else { return false }
        return read.value?.chat.merged?.contains { $0.ref == chat } == true
    }
    /// The network whose reach the page itself carries: its chat, or its first merged member.
    public var networkReachSource: String? {
        read.value?.chat.ref?.source ?? read.value?.chat.merged?.first?.ref.source
    }

    /// The page carries reach for its first member only. A network-only update refreshes the list.
    public var networkReach: NetworkReach? {
        guard let chat = read.value?.chat else { return nil }
        if let source = networkReachSource, let listedAt = list.read.loadedAt,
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
    private var later: String?
    private var resume: String?
    private var isStart = false
    /// True while any view has this page open.
    public private(set) var isOpen = false
    /// Each open's number: an answer to an earlier open applies nothing.
    private var opening = 0
    /// This open's first read has not landed: what is held shows meanwhile, and nothing is marked read through it.
    private var isOpening = false
    /// Goes up when other messages took the held ones' place with none in common: the view starts its list anew at
    /// the bottom, never at the old one's offset.
    public private(set) var replacements = 0
    /// The newest message of a prefetch still good to open on.
    @ObservationIgnored private var prefetched: MessageRef?
    /// Lets go of what a closed page no longer needs, once its pop has drawn its last frame.
    @ObservationIgnored private var trimming: Task<Void, Never>?
    /// Remember the opened message on reconnect. Place unread dividers at the newest page.
    private var around: MessageRef?
    private var isAround: Bool { around != nil }
    /// Each chat's `readThrough.mine` when this open read its first page, before read on open moved it.
    private var mineAtOpen: [ChatRef: MessageRef] = [:]
    /// The messages the view has on screen, as each bubble reports it: read on open waits for the newest drawn among them.
    @ObservationIgnored private var onScreen: Set<MessageRef> = []
    /// Optional O(1) visibility check supplied by `ScrollPlace` so only the newest/reacted rows need scroll-visibility observers.
    @ObservationIgnored public var isMessageVisible: ((MessageRef) -> Bool)?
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
    /// Longer than a pop, swiped or tapped.
    static let popLasts: Duration = .seconds(1)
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
    /// Precomputed set of every shown message ID so layout callbacks never rebuild a `Set` per row.
    public private(set) var shownIDs: Set<MessageRef> = []
    /// Precomputed group sender picture IDs so `ChatPage` never scans `messages` on every body pass.
    public private(set) var groupSenderPictureIDs: [String] = []
    public private(set) var places: [ChatRuns.Place] = []
    public private(set) var days: [ChatDisplayDay] = []
    /// The messages that follow an hour or more of quiet the same day: a line over each says when (the owner, 23 Dec 2026:
    /// no time in the bubbles; as Instagram does). Precomputed in `rebuildDisplay` so scrolling never rescans `days`.
    public private(set) var pauses: Set<MessageRef> = []
    private static let quiet: TimeInterval = 3600
    /// Whether what he sends at `date` comes under a date line of its own, as its message will: his bubble has it from
    /// his tap, so nothing moves as the message takes its place. `sent`: when what he sent just before it went.
    public func opensLine(at date: Date, after sent: Date? = nil) -> Bool {
        if let sent {
            return calendar.dayOf(sent) != calendar.dayOf(date) || date.timeIntervalSince(sent) >= Self.quiet
        }
        guard !hasLater else { return false }
        guard let last = shown.last?.message else { return true }
        return calendar.dayOf(last.at, zone: last.timeZone) != calendar.dayOf(date)
            || date.timeIntervalSince(last.at) >= Self.quiet
    }
    public private(set) var language: String?
    /// Each held message's place in `messages`: a row's ticks compare places without scanning the page. Observed, so
    /// a row redraws its ticks when a message its receipt names arrives after the receipt.
    private var positions: [MessageRef: Int] = [:]

    @ObservationIgnored var reconcileSends: ([ChatMessage]) -> Void = { _ in }
    /// A read of the page's drafts landed, asked then.
    @ObservationIgnored var draftsRead: (Date) -> Void = { _ in }
    /// His Send still rising from the field is this message (`ChatSends.standsIn(for:)`).
    @ObservationIgnored var isRising: (ChatMessage) -> Bool = { _ in false }
    func rebuildDisplay() {
        // Held pages are already in time order, which the run-detecting sort passes through in one scan.
        messages = pages.flatMap(\.messages).sorted { $0.at < $1.at }
        positions = Dictionary(messages.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { a, _ in a })
        reconcileSends(messages)
        shown = messages.compactMap { m in isRising(m) ? nil : m.look(showsHidden: showsHidden).map { (m, $0) } }
        shownIDs = Set(shown.map(\.message.id))
        let isGroup = read.value?.chat.isGroup == true
        groupSenderPictureIDs =
            isGroup ? Set(messages.compactMap { $0.sender?.picture?.oneID }).sorted() : []
        places = ChatRuns.of(
            shown.map(\.message), gap: Self.runGap,
            showsNames: isGroup, calendar: calendar)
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
        var builtPauses: Set<MessageRef> = []
        for day in grouped {
            for (prev, next) in zip(day.items, day.items.dropFirst())
            where next.message.at.timeIntervalSince(prev.message.at) >= Self.quiet {
                builtPauses.insert(next.id)
            }
        }
        pauses = builtPauses
        language = ChatLanguage.of(
            theirs: messages.reversed().filter { !$0.fromMe && !$0.text.isEmpty }.prefix(30).map(\.text),
            languages: read.value?.chat.languages)
    }

    /// Whether what is held is a new view's to draw: once it opened, anything held; before, the newest page, never one
    /// left around an older message, nor the newest when he comes for another message Life can still read.
    public func canDraw(around message: MessageRef?, hasOpened: Bool) -> Bool {
        !pages.isEmpty && (hasOpened || later == nil && (message == nil || list.isOutOfReach()))
    }

    /// The read for `message` answered and the page can't show it: deleted, gone or hidden since it was named.
    public func isMissing(_ message: MessageRef) -> Bool {
        read.phase == .loaded && !shown.contains { $0.message.id == message }
    }

    /// Whether he is at the newest drawn, as the view says: there, growth keeps the bottom still; above it the top, so
    /// nothing he reads moves.
    public var isAtNewest = true

    /// Asks to show the foot (he started something there): the view scrolls down on each.
    public private(set) var footAsks = 0
    public func goToFoot() {
        isAtNewest = true
        footAsks += 1
        if later != nil, !isGoingToNewest { Task { await goToNewest() } }
    }

    /// Reading the newest page itself, whatever lies between it and the older message he opened at.
    public private(set) var isGoingToNewest = false

    /// One read however far up he was. Scrolled away meanwhile, or no answer: the page stays as it is.
    private func goToNewest() async {
        guard isOpen, !isOpening else { return }
        let mine = opening
        isGoingToNewest = true
        let includeHidden = list.showsHiddenInLife()
        let capture = !includeHidden && !showsHidden ? list.vaultCapture : nil
        let read = await reads.answer(
            "\(slot) newest",
            { [api, target, includeHidden] in
                try await api.readMessagingChatPage(
                    target, before: nil, after: nil, around: nil, limit: nil, includeHidden: includeHidden)
            })
        if mine == opening { isGoingToNewest = false }
        guard mine == opening, isOpen, later != nil, isAtNewest else { return }
        guard let (answer, asked) = read, let page = parsed(answer) else {
            await readLater()
            return
        }
        if !showsHidden && !list.showsHiddenInLife() { capture?(page) }
        self.read.apply(.succeeded(page, asked))
        resume = page.resume
        hold(page)
        receive(page.readThrough.theirs, page.readThrough.delivered, in: chats.first)
        footAsks += 1
        await advanceIfDue()
    }

    /// Someone else's reaction to one of his messages, as it lands on the open page.
    public struct LandedReaction: Equatable, Sendable {
        public let message: MessageRef
        public let key: String
    }

    /// Others' messages that came while he was at the newest: each comes in with its arrival, never one a page brought.
    public private(set) var arrivals: Set<MessageRef> = []
    /// How many reactions landed on a message of his in his sight: a light tap each.
    public private(set) var reactionsInSight = 0
    /// The newest one that landed out of his sight, until he sees its message.
    public private(set) var reactionOutOfSight: LandedReaction?
    /// Past this many at once he was away: they are simply there.
    static let arrivesOneByOne = 3

    /// What a read of the newest brings while he looks: compared with what is held, before it is.
    private func notice(_ page: ChatPage) {
        guard !isOpening, isInFront(), isTouching(page) else { return }
        let held = Dictionary(messages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let last = messages.last?.at ?? .distantPast
        let came = page.messages.filter { held[$0.id] == nil && !$0.fromMe && $0.at >= last }
        if isAtNewest, came.count <= Self.arrivesOneByOne { arrivals.formUnion(came.map(\.id)) }
        // Newest message first, as the page gives them.
        for message in page.messages.reversed() where message.fromMe {
            guard let before = held[message.id], let key = message.newReaction(since: before) else { continue }
            if onScreen.contains(message.id) || isMessageVisible?(message.id) == true {
                reactionsInSight += 1
            } else {
                reactionOutOfSight = LandedReaction(message: message.id, key: key)
            }
        }
    }

    /// Others' messages below the visible anchor, for the new messages pill: his own, sent from another device, are not
    /// new to him.
    public func newCount(after id: MessageRef) -> Int {
        shown.suffix(shownCount(after: id)).count { !$0.message.fromMe }
    }

    /// Count messages below the visible anchor. A missing anchor counts as zero.
    public func shownCount(after id: MessageRef) -> Int {
        let ids = shown.map(\.message.id)
        return ids.firstIndex(of: id).map { ids.count - $0 - 1 } ?? 0
    }

    /// The newest message of `chat` drawn: what a send into it has seen up to. On a merged page none of a quieter chat's
    /// may be read yet: then its last one, as the page names it.
    public func newest(in chat: ChatRef) -> MessageRef? {
        shown.last { $0.message.chat == chat }?.message.id
            ?? read.value?.chat.merged?.first { $0.ref == chat }?.last.id
    }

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

    /// Show the first held incoming message after each chat’s opening read position once caught up; none over a message
    /// he watched land, as other chat apps do.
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
            if let first, !arrivals.contains(first.id) { dividers.insert(first.id) }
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

    /// Every visible draft card of the page (a person page: every network's), whole, oldest first per chat.
    public var drafts: [ChatPage.DraftCard] { (read.value?.drafts ?? []).filter { $0.draft != nil } }

    /// The page's draft card `ref`, as the page has it now.
    public func draftCard(_ ref: String) -> ChatPage.DraftCard? { drafts.first { $0.requestForOwner == ref } }

    // MARK: Reads

    internal func refreshDraftState() async {
        prefetched = nil
        if isOpen { resume = nil; await readNewest() }
    }

    /// Open at the newest message or a link target, resetting hidden messages. What is held shows until the read lands
    /// into it; `isJump`: from a page he is reading, which stays until the messages around `message` are here.
    public func open(around message: MessageRef? = nil, isJump: Bool = false) async {
        opening += 1
        isGoingToNewest = false
        if let trimming {
            trimming.cancel()
            self.trimming = nil
            forgetActs()
        }
        if !isJump {
            if later != nil || (message != nil && !list.isOutOfReach()) { drop() }
            isAtNewest = true
        }
        (isOpen, isOpening, around, marked, prefetched, resume) = (true, true, message, nil, nil, nil)
        advancedThrough = nil  // each open reads the chat again: he may have marked it unread since
        if showsHidden { showsHidden = false }
        // Its own task: a tab switch mid-read ends the view's wait, never the read, which nothing would ask again.
        await Task { await readOpening(isJump: isJump) }.value
    }

    private func readOpening(isJump: Bool = false) async {
        read.apply(.started)
        guard let around else {
            await readNewest()
            return
        }
        let mine = opening
        let includeHidden = list.showsHiddenInLife()
        let capture = isOpen && !includeHidden && !showsHidden ? list.vaultCapture : nil
        guard
            let (answer, asked) = await reads.answer(
                slot,
                { [api, target, includeHidden] in
                    try await api.readMessagingChatPage(
                        target, before: nil, after: nil, around: around, limit: nil, includeHidden: includeHidden)
                }), mine == opening
        else { return }
        // A jump whose answer lacks its message found nothing either: never the wrong messages in place of his.
        guard let page = parsed(answer), !isJump || page.messages.contains(where: { $0.id == around }) else {
            // A jump that found nothing leaves the page he was reading, live again.
            if isJump {
                (isOpening, self.around) = (false, nil)
                await readNewest()
            }
            return
        }
        if isOpen && !showsHidden && !list.showsHiddenInLife() { capture?(page) }
        read.apply(.succeeded(page, asked))
        draftsRead(asked)
        resume = page.resume
        replace(with: page, isTouching: isTouching(page))
        receive(page.readThrough.theirs, page.readThrough.delivered, in: chats.first)
        await landed(page)
        await advanceIfDue()
    }

    /// This open's first read is held: where he had read to, before this open moves it.
    private func landed(_ page: ChatPage) async {
        isOpening = false
        mineAtOpen = readPoints(page)
        if let person = page.chat.personNotify { await list.settlePick(.person(person.person), read: person.notify) }
    }

    private func readPoints(_ page: ChatPage) -> [ChatRef: MessageRef] {
        var points: [ChatRef: MessageRef] = [:]
        if let merged = page.chat.merged {
            for member in merged { points[member.ref] = member.mine }
        } else if let chat = chats.first {
            points[chat] = page.readThrough.mine
        }
        // What he answered he had read, in the network's own app: no line over a message older than his last one there.
        guard page.later == nil else { return points }
        for (chat, mine) in points {
            for message in page.messages where message.chat == chat {
                if message.id == mine { break }
                if message.fromMe { points[chat] = message.id; break }
            }
        }
        return points
    }

    /// A prefetched newest page stays in memory only, and never marks a chat read.
    func seed(_ page: ChatPage) {
        guard !isOpen else { return }
        if later != nil { drop() }
        read.apply(.succeeded(page, reads.now()))
        hold(page)
        receive(page.readThrough.theirs, page.readThrough.delivered, in: chats.first)
        (mineAtOpen, prefetched) = (readPoints(page), page.messages.first?.id)
    }

    func needsPrefetch(newest: MessageRef) -> Bool {
        guard !isOpen else { return false }
        if prefetched == newest { return false }
        prefetched = nil
        return true
    }

    private func isTouching(_ page: ChatPage) -> Bool {
        let fresh = Set(page.messages.map(\.id))
        return messages.contains { fresh.contains($0.id) }
    }

    /// A whole read of the newest, over what is held: what its range covers is as it says (one erased since goes), what
    /// is older stays, and with nothing in common it takes the place of all, so no hole is kept.
    private func hold(_ page: ChatPage) {
        let isTouching = self.isTouching(page)
        let fresh = Set(page.messages.map(\.id))
        // Several can share the range's first second, some of them on the page before it.
        let start: Date = page.earlier == nil ? .distantPast : page.messages.map(\.at).min() ?? .distantFuture
        var kept = isTouching ? pages : []
        for p in kept.indices { kept[p].messages.removeAll { fresh.contains($0.id) || $0.at > start } }
        guard kept.contains(where: { !$0.messages.isEmpty }) else {
            replace(with: page, isTouching: isTouching)
            return
        }
        // The fresh ones join the newest held page, so a close keeps them with it.
        kept[kept.count - 1].messages += page.messages.reversed()
        pages = kept
        later = page.later
    }

    private func replace(with page: ChatPage, isTouching: Bool) {
        if !isTouching {
            if !messages.isEmpty { (replacements, onScreen) = (replacements + 1, []) }
            isAtNewest = true
        }
        pages = [HeldPage(page.messages.reversed(), page.earlier)]
        (later, isStart) = (page.later, page.isStart)
    }

    /// Read again an open that found no way to Life, whatever it shows meanwhile.
    func openIfUnreached() async {
        guard isOpen, isOpening, read.phase == .unreachable else { return }
        await readOpening()
    }

    /// The page before the oldest held, asked when the top comes near; once per cursor.
    public func readEarlier() async {
        guard isOpen, !isReadingEarlier, let cursor = pages.first?.earlier else { return }
        let mine = opening
        isReadingEarlier = true
        defer { if mine == opening { isReadingEarlier = false } }
        let includeHidden = list.showsHiddenInLife()
        let capture = isOpen && !includeHidden && !showsHidden ? list.vaultCapture : nil
        guard
            let (answer, _) = await reads.answer(
                "\(slot) earlier",
                { [api, target, includeHidden] in
                    try await api.readMessagingChatPage(
                        target, before: cursor, after: nil, around: nil, limit: nil, includeHidden: includeHidden)
                }), mine == opening, pages.first?.earlier == cursor, let page = parsed(answer)
        else { return }
        if isOpen && !showsHidden && !list.showsHiddenInLife() { capture?(page) }
        let held = Set(messages.map(\.id))
        pages.insert(HeldPage(page.messages.reversed().filter { !held.contains($0.id) }, page.earlier), at: 0)
        isStart = page.isStart
    }

    /// The page after the newest held (opened around an older message), asked when the bottom comes near.
    public func readLater() async {
        guard isOpen, !isReadingLater, !isGoingToNewest, let cursor = later else { return }
        let mine = opening
        isReadingLater = true
        defer { if mine == opening { isReadingLater = false } }
        let includeHidden = list.showsHiddenInLife()
        let capture = isOpen && !includeHidden && !showsHidden ? list.vaultCapture : nil
        guard
            let (answer, _) = await reads.answer(
                "\(slot) later",
                { [api, target, includeHidden] in
                    try await api.readMessagingChatPage(
                        target, before: nil, after: cursor, around: nil, limit: nil, includeHidden: includeHidden)
                }), mine == opening, later == cursor, !isGoingToNewest, let page = parsed(answer)
        else { return }
        if isOpen && !showsHidden && !list.showsHiddenInLife() { capture?(page) }
        let held = Set(messages.map(\.id))
        let added = page.messages.reversed().filter { !held.contains($0.id) }
        if !added.isEmpty { isAtNewest = false }  // it lands under him
        pages.append(HeldPage(added, page.earlier))
        later = page.later
        await advanceIfDue()
    }

    /// He left the page. What it draws stays for its pop; then only the newest page does, for the next open.
    public func close() {
        opening += 1
        (isOpen, isOpening, onScreen, isReadingEarlier, isReadingLater) = (false, false, [], false, false)
        isGoingToNewest = false
        isAtNewest = true  // the next open starts at the bottom, wherever he left
        window?.cancel()
        window = nil
        warming?.cancel()
        (warming, warmed, thumbsToWarm) = (nil, [], [])
        trimming?.cancel()
        trimming = Task { [weak self, sleep] in
            do { try await sleep(Self.popLasts) } catch { return }
            guard let self, !Task.isCancelled else { return }
            trimming = nil
            trim()
        }
    }

    private func trim() {
        forgetActs()
        if showsHidden { showsHidden = false }
        if prefetched == nil { mineAtOpen = [:] }
        if later != nil {
            drop()
        } else if pages.count > 1 {
            isStart = false  // only the newest page stays: the chat's start is no longer held
            pages = Array(pages.suffix(1))
        }
    }

    private func forgetActs() {
        (loops, unreadLoops) = ([:], [])
        (reacting, actFailures, unsending) = ([:], [:], [:])
        (arrivals, reactionOutOfSight) = ([], nil)
    }

    private func drop() { (pages, later, isStart) = ([], nil, false) }

    // MARK: Read on open

    @discardableResult
    private func recordShown(_ message: MessageRef, _ isShown: Bool) -> Bool {
        if isShown { onScreen.insert(message) } else { onScreen.remove(message) }
        if isShown, reactionOutOfSight?.message == message { reactionOutOfSight = nil }
        return isShown && shown.last?.message.id == message
    }

    /// Synchronous visibility update for scroll performance: avoids spawning a `Task` per message unless the newest
    /// message just came into view and may advance read-on-open.
    public func noteShown(_ message: MessageRef, _ isShown: Bool) {
        if recordShown(message, isShown) {
            Task { await advanceIfDue() }
        }
    }

    /// An offscreen arrival must become visible before the page can advance its read position.
    public func shows(_ message: MessageRef, _ isShown: Bool) async {
        recordShown(message, isShown)
        await advanceIfDue()
    }

    /// Read on open (D7, §10.4): with the chat's newest on screen and Messaging in front, each chat is read in Life
    /// through its newest, at most once per `advanceEvery`. The quiet write of `ChatListStore.readOnOpen`: no
    /// `ActionState`, a failure silent, and out of reach no call; the next poll that returns asks again.
    func advanceIfDue() async {
        guard isOpen, !isOpening, let drawn = shown.last?.message.id, onScreen.contains(drawn), later == nil,
            isInFront(),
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
        for fact in facts
        where fact.changes.contains(.reread) || fact.changes.contains(.annotations)
            || fact.chat.map(chats.contains) == true
        {
            if isOpen, let receipt = fact.readThrough, fact.changes.contains(.receipt) {
                receive(receipt.theirs, receipt.delivered, in: fact.chat)
            }
            // A message held already changed (an edit, a reaction, a voice note's words): behind the cursor.
            let isHeld: Bool = fact.changes.contains(.message) && fact.newest.map { positions[$0.id] != nil } ?? false
            if isHeld || !Set(fact.changes).isDisjoint(with: [.annotations, .draft, .edit, .reread]) { resume = nil }
            reads = reads || fact.changes.contains { ![.typing, .receipt, .networkReach].contains($0) }
        }
        guard reads else { return }
        prefetched = nil
        if isOpen { await readNewest() }
        if isOpen, facts.contains(where: { $0.changes.contains(.edit) }) { await readPendingTranslations() }
    }

    /// Reads again the older messages whose translation was still coming: a read of the newest never reaches them.
    private func readPendingTranslations() async {
        let mine = opening
        var asked = Set(pages.last?.messages.map(\.id) ?? [])
        while let next = messages.last(where: { $0.translation?.pending == true && !asked.contains($0.id) }) {
            asked.insert(next.id)
            let includeHidden = list.showsHiddenInLife()
            guard
                let (answer, _) = await reads.answer(
                    "\(slot) translations",
                    { [api, target, includeHidden] in
                        try await api.readMessagingChatPage(
                            target, before: nil, after: nil, around: next.id, limit: nil, includeHidden: includeHidden)
                    }), mine == opening, let page = parsed(answer)
            else { return }
            let fresh = Dictionary(page.messages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            asked.formUnion(fresh.keys)
            pages = pages.map { held in
                var held = held
                held.messages = held.messages.map { fresh[$0.id] ?? $0 }
                return held
            }
        }
    }

    /// The newest page again, folded into what is held: each message it holds replaced, the new ones placed by time
    /// (one stamped before the newest held, a group member's sent offline or a merged member's late source, included).
    private func readNewest() async {
        // Opened around an older message: the later pages bring it.
        guard isOpening ? around == nil : later == nil else { return }
        let resume = resume
        let mine = opening
        let includeHidden = list.showsHiddenInLife()
        let capture = isOpen && !includeHidden && !showsHidden ? list.vaultCapture : nil
        guard
            let (answer, asked) = await reads.answer(
                "\(slot) newest",
                { [api, target, includeHidden] in
                    try await api.readMessagingChatPage(
                        target, before: nil, after: resume, around: nil, limit: nil, includeHidden: includeHidden)
                }), mine == opening, isOpening || later == nil
        else { return }
        if resume != nil, case .failure(let error) = answer, error.isRefusal {
            self.resume = nil
            await readNewest()
            return
        }
        guard let page = parsed(answer)
        else { return }
        if isOpen && !showsHidden && !list.showsHiddenInLife() { capture?(page) }
        self.resume = page.resume ?? self.resume
        read.apply(.succeeded(page, asked))
        draftsRead(asked)
        // His settled tap gives way to the marks just read.
        if markRun?.isRunning != true {
            marked = nil
            list.marksStore.pageOwned.remove(target)
        }
        notice(page)
        if resume == nil { hold(page) } else { add(page) }
        receive(page.readThrough.theirs, page.readThrough.delivered, in: chats.first)
        if isOpening { await landed(page) }
        await advanceIfDue()
    }

    /// What changed since the last read: each held message it names replaced, the new ones in the newest held page.
    private func add(_ page: ChatPage) {
        var fresh = Dictionary(page.messages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        // One write, one rebuild.
        var changed = pages
        for p in changed.indices {
            changed[p].messages = changed[p].messages.map { fresh.removeValue(forKey: $0.id) ?? $0 }
        }
        let added = page.messages.reversed().filter { fresh[$0.id] != nil }
        if !added.isEmpty, !changed.isEmpty {
            changed[changed.count - 1].messages += added
        }
        pages = changed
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
        if isHidden { await list.vaultHide?([message.id.description]) }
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
        trimming?.cancel()
        trimming = nil
        forgetActs()
        drop()
        (read, mineAtOpen, prefetched, advancedThrough, theirs, delivered, marked) = (
            ReadState(), [:], nil, nil, [:], [:], nil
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
