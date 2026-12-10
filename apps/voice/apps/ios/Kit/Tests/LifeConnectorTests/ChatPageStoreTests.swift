import Foundation
import Synchronization
import Testing

@testable import LifeConnector

// A chat page (§10.4): its pages, read on open, the "Unread" divider, ticks, typing and his hidden messages.

private let ben = ChatRef(source: "whatsapp", key: "33600000001@s.whatsapp.net")
private let telegram = ChatRef(source: "telegram", key: "4400000001")

private func msg(_ n: Int, in chat: ChatRef = ben) -> MessageRef {
    MessageRef("msg:\(chat.source)|\(chat.source):\(chat.key)/\(n)")!
}

/// A wire fixture with `change` applied to its JSON.
func edited(_ fixture: String, _ change: (inout [String: Any]) throws -> Void) throws -> String {
    var json = try #require(
        try JSONSerialization.jsonObject(with: Data(wireText("life/\(fixture).json").utf8)) as? [String: Any])
    try change(&json)
    return String(decoding: try JSONSerialization.data(withJSONObject: json), as: UTF8.self)
}

/// Ben's page holding messages `ids` (his own those in `mine`), a minute apart, newest first as the wire gives them.
private func pageText(
    _ ids: [Int], fromMe: Set<Int> = [], earlier: String? = nil, later: String? = nil, readMine: Int? = nil,
    theirs: Int? = nil, isGroup: Bool = false, receipts: Bool = false,
    change: (Int, inout [String: Any]) -> Void = { _, _ in }
) throws -> String {
    try edited("read_chat_page") { page in
        let template = try #require((page["messages"] as? [[String: Any]])?.last)
        page["messages"] = ids.sorted(by: >).map { n in
            var m = template
            m["id"] = msg(n).description
            m["at"] = Date(timeIntervalSince1970: 1_800_000_000 + Double(n) * 60).formatted(.iso8601)
            m["fromMe"] = fromMe.contains(n)
            m["sender"] = fromMe.contains(n) ? NSNull() : ["name": "Ben", "ref": "person:ben"]
            m["text"] = "Message \(n)"
            change(n, &m)
            return m
        }
        (page["earlier"], page["later"], page["isStart"]) = (earlier ?? NSNull(), later ?? NSNull(), earlier == nil)
        var chat = try #require(page["chat"] as? [String: Any])
        chat["isGroup"] = isGroup
        chat["signals"] = ["readReceipts": receipts, "typing": false]
        page["chat"] = chat
        page["readThrough"] = [
            "mine": readMine.map { msg($0).description as Any } ?? NSNull(),
            "theirs": theirs.map { msg($0).description as Any } ?? NSNull(), "delivered": NSNull(),
        ]
    }
}

/// The view has the newest drawn bubble on screen.
@MainActor private func showsNewest(_ page: ChatPageStore) async {
    if let newest = page.shown.last?.message.id { await page.shows(newest, true) }
}

private func fact(_ changes: String, chat: ChatRef = ben, extra: String = "") throws -> [ChatChanged] {
    try facts(#"[{"at":"2026-12-09T10:00:00Z","changes":[\#(changes)],"chat":"\#(chat)"\#(extra)}]"#)
}

/// A Messaging store whose held poll waits for good: the page tests drive its facts by hand.
@MainActor private func quietMessaging(_ life: FakeLife, clock: FakeClock = FakeClock()) -> MessagingStore {
    let hold = Held<String>()
    life.polled = { try await hold.wait() }
    return messaging(life, clock: clock)
}

// MARK: Pages

@Test @MainActor func pagesHaveNoCapWhileOpenAndCloseKeepsTheNewest() async throws {
    let life = FakeLife()
    // 40 pages of 50: page k holds 2000 - 50k ... and its earlier cursor names page k + 1.
    life.paged = { ask in
        let k = ask.before.flatMap { Int($0.dropFirst()) } ?? 0
        let ids = Array((2000 - 50 * (k + 1) + 1)...(2000 - 50 * k))
        return try pageText(ids, earlier: k < 39 ? "c\(k + 1)" : nil)
    }
    let page = quietMessaging(life).page(.chat(ben))
    await page.open()
    while page.hasEarlier { await page.readEarlier() }
    #expect(page.messages.count == 2000)
    #expect(Set(page.messages.map(\.id)).count == 2000)
    #expect(page.messages.first?.id == msg(1) && page.holdsStart)

    page.close()
    #expect(page.messages.map(\.id) == (1951...2000).map { msg($0) })
    #expect(page.hasEarlier)

    // Opened around an older message, nothing stays: the newest page was never held.
    life.paged = { _ in try wireText("life/read_chat_page_around.json") }
    await page.open(around: msg(3))
    #expect(page.hasLater)
    page.close()
    #expect(page.messages.isEmpty)
}

/// A late answer for a page no longer open applies nothing.
@Test @MainActor func aLatePageAnswerAppliesNothing() async throws {
    let life = FakeLife()
    let slow = Held<String>()
    life.paged = { _ in try await slow.wait() }
    let page = quietMessaging(life).page(.chat(ben))
    let opening = Task { await page.open() }
    try await until { slow.waiting == 1 }
    page.close()
    slow.give(.success(try pageText([1, 2])))
    await opening.value
    #expect(page.messages.isEmpty)
    #expect(page.read.value == nil)
}

/// Two pages of one chat on the path share its store: the top one leaving keeps the one under it open, and only a chat
/// no page shows closes.
@Test @MainActor func aChatPageClosesOnlyOnceNoPageShowsIt() async throws {
    let life = FakeLife()
    life.paged = { _ in try pageText([1, 2]) }
    let messaging = quietMessaging(life)
    let page = messaging.page(.chat(ben)), other = messaging.page(.chat(telegram))
    await page.open()
    await other.open()
    messaging.closePages(notIn: [.chat(ben)])
    #expect(page.isOpen)
    #expect(page.messages.map(\.id) == [msg(1), msg(2)])
    #expect(!other.isOpen)
    messaging.closePages(notIn: [])
    #expect(!page.isOpen)
}

// MARK: Read on open

/// Case `opening-chat-reads-it`.
@Test @MainActor func openingChatReadsIt() async throws {
    let life = FakeLife()
    let clock = FakeClock()
    life.listed = { _ in
        try edited("read_chat_list") { list in
            var chats = try #require(list["chats"] as? [[String: Any]])
            chats[0]["unread"] = 2
            list["chats"] = chats
        }
    }
    let newest = Mutex(try pageText([1, 2, 3], fromMe: [1], readMine: 1))
    life.paged = { ask in ask.around == nil ? newest.withLock { $0 } : try wireText("life/read_chat_page_around.json") }
    let store = quietMessaging(life, clock: clock)
    store.follow(isActive: true, tab: .messaging)
    await store.list.refresh()
    let row = try #require(store.list.rows.first)
    #expect(store.list.unread(of: row) == 2)

    // Opened at the newest: one quiet write once the newest is on screen, the row read at once.
    let held = Held<String>()
    life.marksChanged = { _ in try await held.wait() }
    let page = store.page(.chat(ben))
    await page.open()
    #expect(life.markChanges.withLock { $0 }.isEmpty)  // not on screen yet
    let shows = Task { await showsNewest(page) }
    try await until { held.waiting == 1 }
    #expect(store.list.unread(of: row) == 0)  // before any re-read
    #expect(store.list.markRuns[.row(.chat(ben))] == nil)  // no ActionState
    held.give(.success(try wireText("life/change_chat_marks.json")))
    await shows.value
    let read3 = ChatMarksChange(.chats([.init(ben, readInLifeThrough: msg(3))]), markedUnread: false)
    #expect(life.markChanges.withLock { $0 } == [read3])
    // The divider stays where it was captured, after the call.
    #expect(page.unreadDividers == [msg(2)])
    life.marksChanged = { _ in try wireText("life/change_chat_marks.json") }

    // A burst of 3 arrivals at the bottom: one call, once the window ends.
    for n in 4...6 {
        newest.withLock { $0 = try! pageText(Array(1...n), fromMe: [1]) }
        await store.apply(try fact(#""message""#))
        await showsNewest(page)  // at the bottom, each arrival lands on screen
    }
    #expect(page.messages.last?.id == msg(6))
    #expect(life.markChanges.withLock { $0.count } == 1)
    try await until { clock.held.waiting == 1 }
    clock.advance()
    try await until { life.markChanges.withLock { $0.count } == 2 }
    #expect(life.markChanges.withLock { $0.last?.scope } == .chats([.init(ben, readInLifeThrough: msg(6))]))
    try await until { clock.held.waiting == 1 }
    clock.advance()  // the window ends with nothing new
    await settle()
    #expect(life.markChanges.withLock { $0.count } == 2)

    // A burst while Life is selected marks nothing; coming back to Messaging reads it.
    store.follow(isActive: true, tab: .life)
    newest.withLock { $0 = try! pageText(Array(1...7), fromMe: [1]) }
    await store.apply(try fact(#""message""#))
    await showsNewest(page)
    #expect(page.messages.last?.id == msg(7))
    await settle()
    #expect(life.markChanges.withLock { $0.count } == 2)
    store.follow(isActive: true, tab: .messaging)
    try await until { life.markChanges.withLock { $0.count } == 3 }
    #expect(life.markChanges.withLock { $0.last?.scope } == .chats([.init(ben, readInLifeThrough: msg(7))]))

    // Opened around an older message: no call until the newest is on screen.
    page.close()
    await page.open(around: msg(3))
    await showsNewest(page)
    #expect(life.markChanges.withLock { $0.count } == 3)
    #expect(page.unreadDividers == [msg(3)])  // after the point read through, held around it
}

/// Scrolled up with the newest still half on screen, an arrival lands off screen: nothing advances, then or on any
/// later arrival, until the new newest itself comes on screen (§10.4).
@Test @MainActor func anArrivalOffScreenIsNotRead() async throws {
    let life = FakeLife()
    let newest = Mutex(try pageText([1, 2, 3]))
    life.paged = { _ in newest.withLock { $0 } }
    life.marksChanged = { _ in try wireText("life/change_chat_marks.json") }
    let clock = FakeClock()
    let store = quietMessaging(life, clock: clock)
    store.follow(isActive: true, tab: .messaging)
    let page = store.page(.chat(ben))
    await page.open()
    await page.shows(msg(3), true)
    #expect(life.markChanges.withLock { $0.count } == 1)

    for n in 4...5 {
        newest.withLock { $0 = try! pageText(Array(1...n)) }
        await store.apply(try fact(#""message""#))
    }
    await page.shows(msg(3), false)  // he reads further up
    try await until { clock.held.waiting == 1 }
    clock.advance()  // the window ends with the newest off screen
    await settle()
    #expect(life.markChanges.withLock { $0.count } == 1)

    await page.shows(msg(5), true)  // back down to it
    try await until { life.markChanges.withLock { $0.count } == 2 }
    #expect(life.markChanges.withLock { $0.last?.scope } == .chats([.init(ben, readInLifeThrough: msg(5))]))
}

/// A merged page reads around one chat only: a quote or hit of a member's message opens that chat's own page.
@Test func aMergedPageOpensAroundInTheMembersPage() {
    #expect(ChatPageTarget.person("person:ben").pageAround(in: telegram) == .chat(telegram))
    #expect(ChatPageTarget.chat(ben).pageAround(in: ben) == nil)
}

/// A call from the phone's call log is shown in the chat but is not its message: read on open goes through the
/// chat's own newest.
@Test @MainActor func aPhoneCallNewestReadsThroughTheChatsOwnNewest() async throws {
    let life = FakeLife()
    life.paged = { _ in
        try pageText([1, 2, 3]) { n, m in
            guard n == 3 else { return }
            (m["id"], m["kind"]) = ("msg:phone|phone:+33600000001/1", "call")
        }
    }
    let store = quietMessaging(life)
    store.follow(isActive: true, tab: .messaging)
    let page = store.page(.chat(ben))
    await page.open()
    await showsNewest(page)
    #expect(life.markChanges.withLock { $0.map(\.scope) } == [.chats([.init(ben, readInLifeThrough: msg(2))])])
}

/// His read-through point is a message he hid since: the divider still goes after it, not over the oldest held.
@Test @MainActor func theDividerFollowsAHiddenReadThroughPoint() async throws {
    let life = FakeLife()
    life.paged = { _ in try pageText([1, 2, 3, 4], earlier: "c1", readMine: 2) { n, m in m["hidden"] = n == 2 } }
    let page = quietMessaging(life).page(.chat(ben))
    await page.open()
    #expect(page.unreadDividers == [msg(3)])
}

/// Out of reach no call is made, and the next poll that returns runs the read on open.
@Test @MainActor func aReadOnOpenOutOfReachRunsOnceLifeAnswers() async throws {
    let life = FakeLife()
    let polls = Held<String>()
    life.polled = { try await polls.wait() }
    life.paged = { _ in try pageText([1, 2]) }
    let store = messaging(life)
    var isOut = true
    store.isOutOfReach = { isOut }
    store.follow(isActive: true, tab: .messaging)
    let page = store.page(.chat(ben))
    await page.open()
    await showsNewest(page)
    #expect(life.markChanges.withLock { $0 }.isEmpty)
    isOut = false
    try await until { polls.waiting == 1 }
    polls.give(.success(quietPoll))
    try await until { life.markChanges.withLock { $0.count } == 1 }
}

/// A page opened out of reach opens once Life answers again: never left on its spinner (UI review, 9 Dec).
@Test @MainActor func aPageOpenedOutOfReachOpensOnceLifeAnswers() async throws {
    let life = FakeLife()
    let polls = Held<String>()
    life.polled = { try await polls.wait() }
    let isOut = Mutex(true)
    life.paged = { _ in
        if isOut.withLock({ $0 }) { throw MCPError.unreachable }
        return try pageText([1, 2])
    }
    let store = messaging(life)
    store.follow(isActive: true, tab: .messaging)
    let page = store.page(.chat(ben))
    await page.open()
    #expect(page.read.isUnreachable)
    isOut.withLock { $0 = false }
    try await until { polls.waiting == 1 }
    polls.give(.success(quietPoll))
    try await until { page.shown.count == 2 }
}

/// A merged page reads every member through its own newest in one write, and draws a divider after each one's `mine`.
@Test @MainActor func aMergedPageReadsEveryMemberInOneWrite() async throws {
    let life = FakeLife()
    life.paged = { _ in try wireText("life/read_chat_page_person.json") }
    let store = quietMessaging(life)
    store.follow(isActive: true, tab: .messaging)
    let page = store.page(.person("person:ben"))
    await page.open()
    #expect(page.chats == [telegram, ben])
    #expect(page.unreadDividers == [msg(3)])  // Telegram read through its newest; WhatsApp through 2
    await showsNewest(page)
    #expect(
        life.markChanges.withLock { $0 } == [
            ChatMarksChange(
                .chats([
                    .init(telegram, readInLifeThrough: msg(7, in: telegram)), .init(ben, readInLifeThrough: msg(3)),
                ]),
                markedUnread: false)
        ])
}

/// Case `read-receipt-only-when-switched-on`: with his switch off (`signals.readReceipts` false), read on open, the Read
/// swipe and "Mark read" record their `change_chat_marks` and nothing else: no `act_in_chat`.
@Test @MainActor func readReceiptOnlyWhenSwitchedOn() async throws {
    let page = try #require(
        try JSONSerialization.jsonObject(with: Data(wireText("life/read_chat_page.json").utf8)) as? [String: Any])
    #expect(((page["chat"] as? [String: Any])?["signals"] as? [String: Any])?["readReceipts"] as? Bool == false)

    let life = FakeLife()
    life.paged = { _ in try pageText([1, 2]) }
    let store = quietMessaging(life)
    store.follow(isActive: true, tab: .messaging)
    await store.list.refresh()
    let row = try #require(store.list.rows.first)
    let chatPage = store.page(.chat(ben))
    await chatPage.open()
    await showsNewest(chatPage)
    #expect(await store.list.mark(row, .read))  // the Read swipe and "Mark read" are this one tap
    #expect(life.markChanges.withLock { $0.count } == 2)
    #expect(life.markChanges.withLock { $0.allSatisfy { $0.markedUnread == false } })
    #expect(life.chatActs.withLock { $0 }.isEmpty)
}

/// Case `read-receipt-only-when-switched-on` (switched on): with his switch on and the chat taking one, read on open,
/// the Read swipe and "Mark read" each send one `act_in_chat {read}` on the newest message from someone else; a merged
/// page only for each member whose own switch and chat both say yes.
@Test @MainActor func aReadReceiptGoesOnlyWhereSwitchedOnAndTaken() async throws {
    let life = FakeLife()
    life.paged = { _ in try pageText([1, 2, 3], fromMe: [3], receipts: true) }
    life.listed = { _ in
        try edited("read_chat_list") { list in
            var chats = try #require(list["chats"] as? [[String: Any]])
            chats[0]["signals"] = ["readReceipts": true]
            list["chats"] = chats
            var owner = try #require(list["owner"] as? [String: Any])
            owner["sendsFromHere"] = true
            list["owner"] = owner
        }
    }
    let store = quietMessaging(life)
    store.follow(isActive: true, tab: .messaging)
    let chatPage = store.page(.chat(ben))
    await chatPage.open()
    await showsNewest(chatPage)
    try await until { life.chatActs.withLock { $0.count } == 1 }
    #expect(life.markChanges.withLock { $0.isEmpty })
    #expect(life.chatActs.withLock { $0 } == [ChatAct(chat: ben, act: .read, message: msg(2))])

    await store.list.refresh()
    let row = try #require(store.list.rows.first)
    #expect(await store.list.mark(row, .read))
    #expect(life.markChanges.withLock { $0.isEmpty })
    #expect(
        life.chatActs.withLock { $0.last }
            == ChatAct(chat: ben, act: .read, message: try #require(row.lastIncoming?.id)))

    // A merged page: Telegram's chat takes no receipt, so WhatsApp's alone goes.
    life.chatActs.withLock { $0 = [] }
    life.paged = { _ in
        try edited("read_chat_page_person") { page in
            var chat = try #require(page["chat"] as? [String: Any])
            var members = try #require(chat["merged"] as? [[String: Any]])
            for i in members.indices { members[i]["signals"] = ["readReceipts": true, "typing": false] }
            chat["merged"] = members
            page["chat"] = chat
        }
    }
    let merged = store.page(.person("person:ben"))
    await merged.open()
    await showsNewest(merged)
    try await until { life.chatActs.withLock { $0.count } == 1 }
    #expect(life.chatActs.withLock { $0 } == [ChatAct(chat: ben, act: .read, message: msg(3))])
    let member = try #require(merged.read.value?.chat.merged?.first { $0.ref == telegram })
    #expect(
        life.markChanges.withLock { $0 } == [
            ChatMarksChange(.chats([.init(telegram, readInLifeThrough: member.last.id)]), markedUnread: false)
        ])
}

/// Regression case `messaging-phone-speed`: opening with receipts uses only the server's read act.
@Test @MainActor func openingWithReceiptsSendsOneReadRequest() async throws {
    let life = FakeLife()
    life.paged = { _ in try pageText([1, 2], receipts: true) }
    let store = quietMessaging(life)
    store.follow(isActive: true, tab: .messaging)
    defer { store.follow(isActive: false, tab: .messaging) }
    let page = store.page(.chat(ben))
    await page.open()
    await showsNewest(page)
    #expect(life.chatActs.withLock { $0 } == [ChatAct(chat: ben, act: .read, message: msg(2))])
    #expect(life.markChanges.withLock { $0.isEmpty })
}

// MARK: The held poll's facts

@Test @MainActor func aReceiptMovesTheTicksWithNoReRead() async throws {
    let life = FakeLife()
    life.paged = { _ in try pageText([1, 2, 3, 4], fromMe: [1, 2, 4], theirs: 1) }
    let store = quietMessaging(life)
    let page = store.page(.chat(ben))
    await page.open()
    let mine = page.messages.filter(\.fromMe)
    #expect(mine.map(page.delivery(of:)) == [.read, .sent, .sent])

    await store.apply(
        try fact(#""receipt""#, extra: #","readThrough":{"theirs":"\#(msg(2))","delivered":"\#(msg(4))"}"#))
    #expect(mine.map(page.delivery(of:)) == [.read, .read, .delivered])
    #expect(life.pageAsks.withLock { $0.count } == 1)
}

/// A receipt for one chat of a merged page moves only that chat's ticks.
@Test @MainActor func aMergedPagesReceiptStaysInItsChat() async throws {
    let life = FakeLife()
    life.paged = { _ in
        try edited("read_chat_page_person") { page in
            var messages = try #require(page["messages"] as? [[String: Any]])
            (messages[0]["fromMe"], messages[0]["sender"]) = (true, NSNull())  // his Telegram message, the newest
            page["messages"] = messages
        }
    }
    let store = quietMessaging(life)
    let page = store.page(.person("person:ben"))
    await page.open()
    let mine = page.messages.filter(\.fromMe)
    #expect(mine.map(\.chat) == [ben, telegram])

    let read7 = #","readThrough":{"theirs":"\#(msg(7, in: telegram))"}"#
    await store.apply(try fact(#""receipt""#, chat: telegram, extra: read7))
    #expect(mine.map(page.delivery(of:)) == [.sent, .read])
}

/// More arrived than one page holds: the fresh page replaces what was held, with its own cursor, so no hole is kept.
@Test @MainActor func anArrivalBurstPastOnePageLeavesNoHole() async throws {
    let life = FakeLife()
    let newest = Mutex(try pageText([1, 2]))
    life.paged = { ask in ask.before == nil ? newest.withLock { $0 } : try pageText([0]) }
    let store = quietMessaging(life)
    let page = store.page(.chat(ben))
    await page.open()
    #expect(page.holdsStart)
    newest.withLock { $0 = try! pageText(Array(53...102), earlier: "c1") }
    await store.apply(try fact(#""message""#))
    #expect(page.messages.map(\.id) == (53...102).map { msg($0) })
    #expect(page.hasEarlier && !page.holdsStart)
    await page.readEarlier()
    #expect(life.pageAsks.withLock { $0.last?.before } == "c1")
}

@Test @MainActor func aMessageFactReadsTheNewestIntoThePage() async throws {
    let life = FakeLife()
    let newest = Mutex(try pageText([1, 2], earlier: "c1"))
    life.paged = { ask in ask.before == nil ? newest.withLock { $0 } : try pageText([0]) }
    let store = quietMessaging(life)
    let page = store.page(.chat(ben))
    await page.open()
    await page.readEarlier()
    newest.withLock { $0 = try! pageText([2, 3], earlier: "c1") }
    await store.apply(try fact(#""message""#))
    #expect(page.messages.map(\.id) == [msg(0), msg(1), msg(2), msg(3)])
    await store.apply(try fact(#""message""#, chat: telegram))  // another chat's: nothing read
    #expect(life.pageAsks.withLock { $0.count } == 3)
}

/// A message stamped before the newest held (a group member's sent offline, a merged member's late source) arriving
/// later is placed by its time, not dropped.
@Test @MainActor func anOlderStampedArrivalIsPlacedByItsTime() async throws {
    let life = FakeLife()
    let newest = Mutex(try pageText([1, 2, 3], earlier: "c1"))
    life.paged = { ask in ask.before == nil ? newest.withLock { $0 } : try pageText([0]) }
    let store = quietMessaging(life)
    let page = store.page(.chat(ben))
    await page.open()
    newest.withLock {
        $0 = try! pageText([1, 2, 3, 4], earlier: "c1") { n, m in
            if n == 4 { m["at"] = Date(timeIntervalSince1970: 1_800_000_000 + 90).formatted(.iso8601) }
        }
    }
    await store.apply(try fact(#""message""#))
    #expect(page.messages.map(\.id) == [msg(1), msg(4), msg(2), msg(3)])
}

/// After he marks a chat unread, opening it again at the same newest reads it again (D7).
@Test @MainActor func reopeningAfterUnreadReadsItAgain() async throws {
    let life = FakeLife()
    life.listed = { _ in try wireText("life/read_chat_list.json") }
    life.paged = { _ in try pageText([1, 2, 3]) }
    life.marksChanged = { _ in try wireText("life/change_chat_marks.json") }
    let store = quietMessaging(life)
    store.follow(isActive: true, tab: .messaging)
    await store.list.refresh()
    let row = try #require(store.list.rows.first)
    let page = store.page(.chat(ben))
    await page.open()
    await showsNewest(page)
    page.close()
    #expect(await store.list.mark(row, .unread))
    await page.open()
    await showsNewest(page)
    let read3 = ChatMarksChange(.chats([.init(ben, readInLifeThrough: msg(3))]), markedUnread: false)
    let changes = life.markChanges.withLock { $0 }
    #expect(changes.count == 3 && changes.first == read3 && changes.last == read3)
    #expect(store.list.marks(of: row).markedUnread != true)
}

/// Case `typing-dots-expire`.
@Test @MainActor func typingDotsExpire() async throws {
    let life = FakeLife()
    let clock = FakeClock()
    let store = quietMessaging(life, clock: clock)
    let page = store.page(.chat(ben))
    await page.open()

    await store.apply(try fact(#""typing""#, extra: #","typing":["Mai"]"#))
    #expect(page.typing == ["Mai"])
    try await until { clock.held.waiting == 1 }
    await store.apply(try fact(#""typing""#, extra: #","typing":[]"#))
    #expect(page.typing.isEmpty)

    await store.apply(try fact(#""typing""#, extra: #","typing":["Mai"]"#))
    try await until { clock.held.waiting == 2 }
    clock.advance()  // the first naming's 15 s: a newer one named her since
    await settle()
    #expect(page.typing == ["Mai"])
    clock.advance()  // 15 s with no fact naming her
    try await until { page.typing.isEmpty }
    #expect(clock.slept.withLock { $0.allSatisfy { $0 == .seconds(15) } })
    #expect(life.pageAsks.withLock { $0.count } == 1)  // typing reads nothing
}

// MARK: Looks and his hidden messages

/// Case `hidden-message-unhide`.
@Test @MainActor func hiddenMessageUnhide() async throws {
    let life = FakeLife()
    life.paged = { _ in try wireText("life/read_chat_page_kinds.json") }
    let store = quietMessaging(life)
    let page = store.page(.chat(ben))
    await page.open()
    let hidden = try #require(page.messages.first { $0.hidden })
    let voice = try #require(page.messages.first { $0.kind == .voice })
    #expect(!page.shown.contains { $0.message.id == hidden.id })

    // Delete for me: one write naming the message's own chat, and the bubble leaves.
    #expect(await page.hide(voice))
    #expect(!page.shown.contains { $0.message.id == voice.id })
    #expect(life.markChanges.withLock { $0.last } == ChatMarksChange(.chats([.init(ben)]), hide: [voice.id]))

    // Show hidden messages: both drawn, marked hidden; Unhide records it and draws it as any.
    page.showsHidden = true
    #expect(Set(page.shown.filter { $0.look.body == .hidden }.map(\.message.id)) == [voice.id, hidden.id])
    #expect(await page.hide(hidden, isHidden: false))
    #expect(life.markChanges.withLock { $0.last } == ChatMarksChange(.chats([.init(ben)]), unhide: [hidden.id]))
    #expect(page.shown.first { $0.message.id == hidden.id }?.look.body == .bubble)

    // A refused Delete for me puts the bubble back.
    life.marksChanged = { _ in throw MCPError.refused("No") }
    let call = try #require(page.messages.first { $0.kind == .call })
    #expect(await page.hide(call) == false)
    #expect(page.shown.contains { $0.message.id == call.id && $0.look.body == .bubble })

    page.close()
    await page.open()
    #expect(!page.showsHidden)
}

/// Case `deleted-by-others-shown-muted`.
@Test func deletedByOthersShownMuted() throws {
    let page = try ChatPage.parsed(wireText("life/read_chat_page_kinds.json"))
    let deleted = try #require(page.messages.first { $0.deleted != nil })
    #expect(deleted.look(showsHidden: false) == .init(body: .deletedByOthers, isEdited: false))
    #expect(!deleted.text.isEmpty)  // its text kept
    let hidden = try #require(page.messages.first { $0.hidden })
    #expect(hidden.look(showsHidden: false) == nil)
    #expect(hidden.look(showsHidden: true) == .init(body: .hidden, isEdited: false))
    let edited = try #require(page.messages.first { $0.edited != nil })
    #expect(edited.look(showsHidden: false) == .init(body: .bubble, isEdited: true))
}

@Test @MainActor func aPagesRunsShowNamesOnlyInAGroup() async throws {
    let life = FakeLife()
    life.paged = { _ in try pageText([1, 2, 3], fromMe: [2]) }
    let page = quietMessaging(life).page(.chat(ben))
    await page.open()
    #expect(page.places.allSatisfy { $0.senderTone == nil })
    life.paged = { _ in try pageText([1, 2, 3], fromMe: [2], isGroup: true) }
    await page.open()
    #expect(page.places.map(\.senderTone) == [0, nil, 0])
}

@Test @MainActor func theNewPillCountsWhatIsDrawnAfterWhereHeLeft() async throws {
    let life = FakeLife()
    life.paged = { _ in try pageText([1, 2, 3, 4, 5]) { n, m in m["hidden"] = n == 4 } }
    let page = quietMessaging(life).page(.chat(ben))
    await page.open()
    // He left the bottom at 2: 3 and 5 came after it, 4 is hidden.
    #expect(page.shownCount(after: msg(2)) == 2)
    #expect(page.shownCount(after: msg(5)) == 0)
    // A message no longer drawn counts nothing.
    #expect(page.shownCount(after: msg(4)) == 0)
}

/// Case `marks-changed-elsewhere-show-on-open-page`: a mark changed elsewhere after his tap here settled shows on the
/// open page; one read while his tap runs keeps it.
@Test @MainActor func marksReadAfterATapShow() async throws {
    let life = FakeLife()
    life.paged = { _ in try pageText([1, 2, 3]) }  // no pin: unpinned elsewhere
    let store = quietMessaging(life)
    let page = store.page(.chat(ben))
    await page.open()
    #expect(await page.mark(.pin))
    #expect(page.marks?.pinned == 1)

    await store.apply(try fact(#""marks""#))
    #expect(page.marks?.pinned == nil)

    let held = Held<String>()
    life.marksChanged = { _ in try await held.wait() }
    let pin = Task { await page.mark(.pin) }
    try await until { held.waiting == 1 }
    await store.apply(try fact(#""marks""#))
    #expect(page.marks?.pinned == 1)
    held.give(.success(try wireText("life/change_chat_marks.json")))
    #expect(await pin.value)
}

/// Regression case `messaging-phone-speed`: prefetch is memory only and sends no marks or receipts.
@Test @MainActor func prefetchSeedsNewestWithoutReadingIt() async throws {
    let life = FakeLife()
    let text = try pageText([1, 2, 3], readMine: 1)
    let newest = msg(3).description
    life.listed = { _ in
        try edited("read_chat_list") { list in
            var rows = try #require(list["chats"] as? [[String: Any]])
            var last = try #require(rows[0]["last"] as? [String: Any])
            last["id"] = newest
            rows[0]["last"] = last
            list["chats"] = [rows[0]]
        }
    }
    life.paged = { _ in text }
    let store = MessagingStore(api: life, generation: PairingGeneration())
    await store.list.refresh()
    let page = store.page(.chat(ben))
    try await until { page.messages.count == 3 }
    #expect(!page.isOpen)
    #expect(life.markChanges.withLock { $0.isEmpty })
    let count = life.pageAsks.withLock { $0.count }
    #expect(life.pageAsks.withLock { $0.first?.limit } == 20)
    #expect(life.chatActs.withLock { $0.isEmpty })
    await page.open()
    #expect(life.pageAsks.withLock { $0.count } == count)
    #expect(page.unreadDividers == [msg(2)])
    #expect(life.markChanges.withLock { $0.isEmpty })
}

/// Regression case `messaging-phone-speed`: suggestions begin while the page request is still held.
@Test @MainActor func openingReadsSuggestionsBesideThePage() async throws {
    let life = FakeLife()
    let held = Held<String>()
    life.paged = { _ in try await held.wait() }
    let page = messaging(life).page(.chat(ben))
    let opened = Task { await page.open() }
    try await until { held.waiting == 1 && page.suggestions != nil }
    held.give(.success(try pageText([1])))
    await opened.value
}

/// Regression case `messaging-phone-speed`: an edit to a closed prefetched page forces a fresh open read.
@Test @MainActor func anEditInvalidatesAPrefetchedPage() async throws {
    let life = FakeLife()
    let page = messaging(life).page(.chat(ben))
    page.seed(try ChatPage.parsed(pageText([1, 2])))
    await page.apply(try fact(#""edit""#))
    await page.open()
    #expect(life.pageAsks.withLock { $0.count } == 1)
}

/// Regression case `messaging-phone-speed`: deletion facts and local hides flush every cached chat file response.
@Test @MainActor func hidingAndEditingClearTheChatFileCache() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.apply(try fact(#""edit""#))
    #expect(life.chatFileCacheClears.withLock { $0 } == 1)
    await store.apply(try fact(#""marks""#))
    #expect(life.chatFileCacheClears.withLock { $0 } == 2)
    let message = try #require(try ChatPage.parsed(pageText([1])).messages.first)
    #expect(await store.list.hide(message))
    #expect(life.chatFileCacheClears.withLock { $0 } == 3)
}
