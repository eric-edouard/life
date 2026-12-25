import LifeActions
@testable import LifeMessaging
@testable import LifeReadState
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import Wire

// His Life-only marks (§10.2, §10.3): one `change_local_chat_state` per tap, on every chat of its row, out of reach never.

private let telegram = ChatRef(source: "telegram", key: "4400000001")
private let whatsapp = ChatRef(source: "whatsapp", key: "33600000001@s.whatsapp.net")
private let ben = ChatPageTarget.person("person:ben")

private func msg(_ text: String) throws -> MessageRef { try #require(MessageRef(text)) }

/// The merged fixture with Ben's WhatsApp chat a year old and unread, and the tab badge at `unreadChats`.
private func benMerged(unreadChats: Int) throws -> String {
    var list = try #require(
        try JSONSerialization.jsonObject(with: Data(wireText("life/read_chat_list_merged.json").utf8))
            as? [String: Any])
    var chats = try #require(list["chats"] as? [[String: Any]])
    var members = try #require(chats[0]["merged"] as? [[String: Any]])
    var last = try #require(members[1]["last"] as? [String: Any])
    last["at"] = "2025-12-01T09:00:00.000Z"
    (members[1]["last"], members[1]["unread"]) = (last, unreadChats)
    chats[0]["merged"] = members
    (list["chats"], list["unreadChats"]) = (chats, unreadChats)
    return String(decoding: try JSONSerialization.data(withJSONObject: list), as: UTF8.self)
}

/// The list fixture with its WhatsApp network `state`.
private func whatsappIs(_ state: String) throws -> String {
    var list = try #require(
        try JSONSerialization.jsonObject(with: Data(wireText("life/read_chat_list.json").utf8)) as? [String: Any])
    var reach = try #require(list["networkReach"] as? [[String: Any]])
    (reach[0]["state"], reach[0]["why"]) = (state, "WhatsApp is signed out")
    list["networkReach"] = reach
    return String(decoding: try JSONSerialization.data(withJSONObject: list), as: UTF8.self)
}

@MainActor private func merged(_ life: FakeLife) async throws -> (ChatListStore, ChatRow) {
    let store = messaging(life)
    await store.list.show(by: .person)
    return (store.list, try #require(store.list.rows.first { $0.target == ben }))
}

/// Case `merged-row-marks-one-write`.
@Test @MainActor func mergedRowMarksOneWrite() async throws {
    let life = FakeLife()
    life.listed = { _ in try benMerged(unreadChats: 1) }
    let (list, row) = try await merged(life)
    let members = [telegram, whatsapp]  // newest first

    // Unread, Pin, Mute: one call each, naming every member, never the person.
    #expect(await list.mark(row, .unread))
    #expect(await list.mark(row, .pin))
    #expect(await list.mark(row, .mute(.always)))
    let rowChats = ChatMarksChange.Scope.chats(members.map { ChatMarksChange.Chat($0) })
    #expect(
        life.markChanges.withLock { $0 } == [
            ChatMarksChange(rowChats, markedUnread: true), ChatMarksChange(rowChats, pinned: .set(1)),
            ChatMarksChange(rowChats, mutedUntil: .set(.always)),
        ])

    // Archive leaves the list at once; refused, every member is as it was, the row back, and the tap says why.
    let held = Held<String>()
    life.marksChanged = { _ in try await held.wait() }
    let shown = list.marks(of: row)
    let archive = Task { await list.mark(row, .archive) }
    try await until { held.waiting == 1 }
    #expect(!list.rows.contains { $0.target == ben })
    held.give(.failure(MCPError.refused("Marks are per chat")))
    #expect(await archive.value == false)
    #expect(life.markChanges.withLock { $0.last } == ChatMarksChange(rowChats, archived: true))
    #expect(list.marks(of: row) == shown)
    #expect(list.rows.contains { $0.target == ben })
    guard case .failed(let failure, _) = list.markRuns[.row(ben)] else {
        Issue.record("a refused mark shows nothing")
        return
    }
    #expect(failure.reason == "Marks are per chat")

    // Read on open of the merged page: each member through its own newest (the year-old one too), markedUnread off, in
    // one call; the dot and the badge clear.
    life.marksChanged = { _ in try wireText("life/change_local_chat_state.json") }
    life.listed = { _ in try benMerged(unreadChats: 0) }
    let through = try [
        ChatMarksChange.Chat(telegram, readInLifeThrough: msg("msg:telegram|telegram:4400000001/7")),
        ChatMarksChange.Chat(whatsapp, readInLifeThrough: msg("msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/3")),
    ]
    life.markChanges.withLock { $0 = [] }
    #expect(await list.readOnOpen(ben, through: through))
    #expect(life.markChanges.withLock { $0 } == [ChatMarksChange(.chats(through), markedUnread: false)])
    let read = try #require(list.rows.first { $0.target == ben })
    #expect(list.unread(of: read) == 0 && !list.marks(of: read).markedUnread)
    #expect(list.unreadChats == 0)

    // The Read swipe and "Mark read" write the same, from the row alone.
    life.markChanges.withLock { $0 = [] }
    #expect(await list.mark(read, .read))
    #expect(life.markChanges.withLock { $0 } == [ChatMarksChange(.chats(through), markedUnread: false)])
}

@Test @MainActor func aRefusedReadPutsTheUnreadBack() async throws {
    let life = FakeLife()
    life.listed = { _ in try benMerged(unreadChats: 1) }
    let (list, row) = try await merged(life)
    #expect(list.unread(of: row) == 1)
    let held = Held<String>()
    life.marksChanged = { _ in try await held.wait() }
    let read = Task { await list.mark(row, .read) }
    try await until { held.waiting == 1 }
    #expect(list.unread(of: row) == 0)  // at once
    held.give(.failure(MCPError.refused("No")))
    #expect(await read.value == false)
    #expect(list.unread(of: row) == 1)
}

/// A read on open Life refuses wrote nothing, so the list's stamp does not move: the row goes back to unread with the
/// tab badge, though the next read answers unchanged.
@Test @MainActor func aRefusedReadOnOpenPutsTheUnreadBack() async throws {
    let life = FakeLife()
    let first = try benMerged(unreadChats: 1)
    life.listed = { ask in ask.ifNot.map { #"{"unchanged":true,"version":"\#($0)"}"# } ?? first }
    let (list, row) = try await merged(life)
    #expect(list.unread(of: row) == 1)
    life.marksChanged = { _ in throw MCPError.refused("Not done") }
    let through = [ChatMarksChange.Chat(whatsapp, readInLifeThrough: row.last.id)]
    #expect(await list.readOnOpen(ben, through: through) == false)
    await list.refresh()
    #expect(list.unread(of: row) == 1 && list.unreadChats == 1)
}

/// Case `out-of-reach-mutes-every-write`.
@Test @MainActor func outOfReachMutesEveryWrite() async throws {
    let life = FakeLife()
    let store = messaging(life)
    var isOut = true
    store.isOutOfReach = { isOut }
    await store.list.refresh()
    let row = try #require(store.list.rows.first)
    let page = try JSONDecoder.wire.decode(
        ChatPage.self, from: Data(wireText("life/read_messaging_chat_page.json").utf8))
    let message = try #require(page.messages.first)

    let marks: [ChatMarkTap] = [.pin, .unpin, .mute(.hour), .unmute, .archive, .unarchive, .unread, .read]
    for mark in marks { #expect(await store.list.mark(row, mark) == false) }
    #expect(await store.list.hide(message) == false)
    #expect(await store.list.hide(message, isHidden: false) == false)
    let through = [ChatMarksChange.Chat(whatsapp, readInLifeThrough: row.last.id)]
    #expect(await store.list.readOnOpen(row.target, through: through) == false)
    #expect(life.markChanges.withLock { $0.isEmpty })
    #expect(store.list.marks(of: row) == row.marks)  // nothing drawn for a write never made
    guard case .failed(let failure, _) = store.list.markRuns[.row(row.target)] else {
        Issue.record("a refused tap shows nothing")
        return
    }
    #expect(failure.reason == MCPError.unreachable.reason)

    // Back in reach, the page's read on open runs once.
    isOut = false
    #expect(await store.list.readOnOpen(row.target, through: through))
    #expect(life.markChanges.withLock { $0 } == [ChatMarksChange(.chats(through), markedUnread: false)])
}

/// Out of reach a row offers nothing that acts: one rule for its swipes, its menu and Mute's own menu.
@Test @MainActor func outOfReachRowOffersNoAct() async throws {
    let life = FakeLife()
    let store = messaging(life)
    var isOut = false
    store.isOutOfReach = { isOut }
    await store.list.refresh()
    let row = try #require(store.list.rows.first)

    let inReach = store.list.acts(of: row)
    #expect(inReach.isEnabled)
    #expect(inReach.trailingSwipe == [.tap(.archive), .mute, .tap(.pin)])
    #expect(inReach.menu.contains(.mute))
    var pinned = store.list.marks(of: row)
    pinned.pinned = 1
    let pinnedActs = ChatRowActs.of(marks: pinned, isUnread: false, isMuted: true, isActable: true)
    #expect(pinnedActs.trailingSwipe == [.tap(.archive), .tap(.unmute), .tap(.unpin)])

    isOut = true
    let out = store.list.acts(of: row)
    #expect(out.trailingSwipe.isEmpty)  // the row doesn't swipe: no Mute, no Archive
    #expect(!out.isEnabled)  // every menu entry off, Mute's menu itself with them
    #expect(out.menu == inReach.menu)
}

/// Case `signed-out-keeps-life-only-marks`.
@Test @MainActor func signedOutKeepsLifeOnlyMarks() async throws {
    let life = FakeLife()
    life.listed = { _ in try whatsappIs("signed_out") }
    let store = messaging(life)
    await store.list.refresh()
    #expect(store.list.read.value?.networkReach.first?.reach.state == .signedOut)
    let row = try #require(store.list.rows.first)
    let page = try JSONDecoder.wire.decode(
        ChatPage.self, from: Data(wireText("life/read_messaging_chat_page.json").utf8))
    let message = try #require(page.messages.first)

    for mark: ChatMarkTap in [.pin, .mute(.week), .archive, .unarchive, .read, .unread] {
        #expect(await store.list.mark(row, mark))
    }
    #expect(await store.list.hide(message))
    #expect(await store.list.hide(message, isHidden: false))
    // Every write was a Life-only `change_local_chat_state`: Kit has no `act_in_chat` (PR B), so nothing reached a network.
    #expect(life.markChanges.withLock { $0.count } == 8)
    #expect(
        life.markChanges.withLock { $0.suffix(2) } == [
            ChatMarksChange(.chats([ChatMarksChange.Chat(message.chat)]), hide: [message.id]),
            ChatMarksChange(.chats([ChatMarksChange.Chat(message.chat)]), unhide: [message.id]),
        ])

    // Another network's chats are untouched by it.
    life.listed = { _ in try benMerged(unreadChats: 0) }
    await store.list.show(by: .person)
    let other = try #require(store.list.rows.first { $0.target == ben })
    #expect(await store.list.mark(other, .pin))
}

@Test @MainActor func pinUnpinAndMuteInstantsInHisZone() async throws {
    var paris = Calendar(identifier: .gregorian)
    paris.timeZone = try #require(TimeZone(identifier: "Europe/Paris"))
    // Saturday 27 March 2027, noon in Paris: a week on crosses the clocks going forward.
    let now = try #require(paris.date(from: DateComponents(year: 2027, month: 3, day: 27, hour: 12)))
    #expect(ChatMarkTap.Mute.hour.until(from: now, calendar: paris) == .until(now.addingTimeInterval(3600)))
    #expect(ChatMarkTap.Mute.eightHours.until(from: now, calendar: paris) == .until(now.addingTimeInterval(8 * 3600)))
    let week = try #require(paris.date(from: DateComponents(year: 2027, month: 4, day: 3, hour: 12)))
    #expect(ChatMarkTap.Mute.week.until(from: now, calendar: paris) == .until(week))
    #expect(ChatMarkTap.Mute.always.until(from: now, calendar: paris) == .always)

    let life = FakeLife()
    let store = MessagingStore(api: life, generation: PairingGeneration(), now: { now }, calendar: paris)
    await store.list.refresh()
    let row = try #require(store.list.rows.first)
    #expect(await store.list.mark(row, .pin))
    #expect(await store.list.mark(row, .unpin))
    #expect(await store.list.mark(row, .mute(.week)))
    let sent = try life.markChanges.withLock { $0 }.map {
        try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) as? [String: Any])
    }
    #expect(sent[0]["pinned"] as? Int == 1)
    #expect(sent[1]["pinned"] is NSNull)
    let mutedUntil = try #require(sent[2]["mutedUntil"] as? String)
    #expect(Date(wire: mutedUntil) == week)
}

/// The list fixture with no row: what Life answers once the one chat it lists is archived.
private func noRows(archived: Bool) throws -> String {
    var list = try #require(
        try JSONSerialization.jsonObject(
            with: Data(wireText(archived ? "life/read_chat_list_archived.json" : "life/read_chat_list.json").utf8))
            as? [String: Any])
    list["chats"] = [[String: Any]]()
    return String(decoding: try JSONSerialization.data(withJSONObject: list), as: UTF8.self)
}

/// Case `chat-info-marks-without-a-row`: the info sheet's marks are the page's own, so archiving there (which drops
/// the row from Messaging's list, while the archived one has never been read) leaves them to tap, and he can unarchive
/// from the same sheet; a refused tap goes back and says why.
@Test @MainActor func chatInfoMarksWithoutARow() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.list.refresh()
    #expect(store.list.rows.contains { $0.target == .chat(whatsapp) })
    let page = store.page(.chat(whatsapp))
    await page.open()
    #expect(page.marks?.archived == false)
    life.listed = { try noRows(archived: $0.archived) }

    #expect(await page.mark(.archive))
    #expect(!store.list.rows.contains { $0.target == .chat(whatsapp) })
    #expect(page.marks?.archived == true)
    #expect(await page.mark(.unarchive))
    #expect(page.marks?.archived == false)
    let scope = ChatMarksChange.Scope.chats([ChatMarksChange.Chat(whatsapp)])
    #expect(
        life.markChanges.withLock { $0 } == [
            ChatMarksChange(scope, archived: true), ChatMarksChange(scope, archived: false),
        ])

    // Refused: the page's marks go back, and the tap says why.
    life.marksChanged = { _ in throw MCPError.refused("Too many marks") }
    #expect(await page.mark(.pin) == false)
    #expect(page.marks?.pinned == nil)
    guard case .failed(let failure, _) = page.markRun else {
        Issue.record("a refused mark shows nothing")
        return
    }
    #expect(failure.reason == "Too many marks")

    // Out of reach: nothing is called.
    store.isOutOfReach = { true }
    #expect(await page.mark(.pin) == false)
    #expect(life.markChanges.withLock { $0.count } == 3)
}

/// Archived from a chat page opened from the archived list: its row leaves that list at once, and comes back if refused.
@Test @MainActor func chatInfoUnarchiveLeavesTheArchivedList() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.archived.refresh()
    let group = ChatRef(source: "whatsapp", key: "120360000000000001@g.us")
    let page = store.page(.chat(group))
    await page.open()
    let held = Held<String>()
    life.marksChanged = { _ in try await held.wait() }
    let unarchive = Task { await page.mark(.unarchive) }
    try await until { held.waiting == 1 }
    #expect(!store.archived.rows.contains { $0.target == .chat(group) })
    held.give(.failure(MCPError.refused("No")))
    #expect(await unarchive.value == false)
    #expect(store.archived.rows.contains { $0.target == .chat(group) })
}

/// A page whose chat no loaded row names (a search hit while the list shows people, a merged page) still marks: every
/// chat of the page in one call.
@Test @MainActor func chatInfoMarksAnyPage() async throws {
    let life = FakeLife()
    life.listed = { _ in try wireText("life/read_chat_list_merged.json") }
    let store = messaging(life)
    await store.list.show(by: .person)
    #expect(!store.list.rows.contains { $0.target == .chat(whatsapp) })
    let page = store.page(.chat(whatsapp))
    await page.open()
    #expect(await page.mark(.pin))
    #expect(page.marks?.pinned == 1)

    life.paged = { _ in try wireText("life/read_messaging_chat_page_person.json") }
    let merged = store.page(ben)
    await merged.open()
    #expect(await merged.mark(.mute(.always)))
    #expect(
        life.markChanges.withLock { $0.last }
            == ChatMarksChange(
                .chats([telegram, whatsapp].map { ChatMarksChange.Chat($0) }), mutedUntil: .set(.always)))
}

// MARK: Notify and signals beyond one chat (§8.3)

/// The list fixture with WhatsApp's notify and signals as Life reads them.
private func whatsappReads(
    notify: String?, readReceipts: Bool = false, typing: Bool = false, telegramReceipts: Bool? = nil
) throws -> String {
    var list = try #require(
        try JSONSerialization.jsonObject(with: Data(wireText("life/read_chat_list.json").utf8)) as? [String: Any])
    var reach = try #require(list["networkReach"] as? [[String: Any]])
    reach[0]["notify"] = notify ?? NSNull()
    reach[0]["signals"] = ["readReceipts": readReceipts, "typing": typing]
    if let telegramReceipts {
        reach.append(
            reach[0].merging([
                "source": "telegram", "signals": ["readReceipts": telegramReceipts, "typing": false],
            ]) { $1 })
    }
    list["networkReach"] = reach
    return String(decoding: try JSONSerialization.data(withJSONObject: list), as: UTF8.self)
}

/// Case `notify-settings-scoped`: the network row records `{source, notify}`, the info sheet's chat row `{chat,
/// notify}` and its person row `{person, notify}`, each with exactly one scope; Default records a cleared notify. Each
/// shows at once and goes back if Life refuses; out of reach nothing is called.
@Test @MainActor func notifySettingsScoped() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.list.refresh()
    let network = try #require(store.list.read.value?.networkReach.first)
    #expect(network.source == "whatsapp" && network.notify == nil)

    life.listed = { _ in try whatsappReads(notify: "quiet") }
    #expect(await store.list.notify(.quiet, for: .source("whatsapp")))
    let read = store.list.read.value?.networkReach.first?.notify
    #expect(store.list.notify(of: .source("whatsapp"), read: read) == .quiet)

    let page = store.page(.chat(whatsapp))
    await page.open()
    #expect(await page.mark(.notify(.off)))
    #expect(page.marks?.notify == .off)
    #expect(await page.mark(.notify(nil)))
    #expect(page.marks?.notify == nil)

    let person = try #require(page.read.value?.chat.personNotify)
    #expect(person.person == "person:ben")
    #expect(await store.list.notify(.off, for: .person(person.person)))
    #expect(store.list.notify(of: .person(person.person), read: person.notify) == .off)
    #expect(await store.list.notify(nil, for: .person(person.person)))
    #expect(store.list.notify(of: .person(person.person), read: .quiet) == nil)

    let scopes = life.markChanges.withLock { $0 }.map { change -> String in
        switch change.scope {
        case .chats(let chats): "chats \(chats.map(\.chat))"
        case .person(let person): "person \(person)"
        case .matter(let matter): "matter \(matter)"
        case .source(let source): "source \(source)"
        case .filter(let filter): "list \(filter)"
        }
    }
    #expect(
        scopes == [
            "source whatsapp", "chats \([whatsapp])", "chats \([whatsapp])", "person person:ben", "person person:ben",
        ])
    #expect(
        life.markChanges.withLock { $0 }.map(\.notify) == [.set(.quiet), .set(.off), .clear, .set(.off), .clear])
    #expect(life.markChanges.withLock { $0 }.allSatisfy { $0.pinned == nil && $0.archived == nil })

    life.marksChanged = { _ in throw MCPError.refused("No") }
    #expect(await store.list.notify(.off, for: .source("whatsapp")) == false)
    #expect(store.list.notify(of: .source("whatsapp"), read: read) == .quiet)

    store.isOutOfReach = { true }
    #expect(await store.list.notify(.on, for: .source("whatsapp")) == false)
    #expect(life.markChanges.withLock { $0.count } == 6)
}

/// Case `messaging-signal-switch-one-network`: "Send read receipts" and "Show when you're typing" each record one
/// `change_setting` of that signal naming every listed network, only this one changed, on or off alike (no Face ID: the owner removed it, 9 Dec);
/// shown at once, back if Life refuses, nothing called out of reach.
@Test @MainActor func signalSwitchOneNetwork() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.list.refresh()
    let network = try #require(store.list.read.value?.networkReach.first)
    #expect(!store.list.isOn(.readReceipts, in: network))

    life.listed = { _ in try whatsappReads(notify: nil, readReceipts: true) }
    #expect(await store.list.changeSignal(.readReceipts, on: true, source: "whatsapp"))
    let read = try #require(store.list.read.value?.networkReach.first)
    #expect(store.list.isOn(.readReceipts, in: read))
    #expect(await store.list.changeSignal(.typing, on: true, source: "whatsapp"))
    #expect(await store.list.changeSignal(.typing, on: false, source: "whatsapp"))
    #expect(!store.list.isOn(.typing, in: read))
    #expect(
        life.signalChanges.withLock { $0 }.map { "\($0.0) \($0.1)" } == [
            #"readReceipts ["whatsapp": true]"#, #"typing ["whatsapp": true]"#, #"typing ["whatsapp": false]"#,
        ])

    life.signalChanged = { _, _ in throw MCPError.refused("No") }
    #expect(await store.list.changeSignal(.readReceipts, on: false, source: "whatsapp") == false)
    #expect(store.list.isOn(.readReceipts, in: read))
    guard case .failed(let failure, _) = store.list.markRuns[.signal("whatsapp", .readReceipts)] else {
        Issue.record("a refused switch shows nothing")
        return
    }
    #expect(failure.reason == "No")

    store.isOutOfReach = { true }
    #expect(await store.list.changeSignal(.typing, on: true, source: "whatsapp") == false)
    #expect(life.signalChanges.withLock { $0.count } == 4)
}

/// Every network's switch of one signal is in one value: two switched quickly are sent one after the other, the second
/// built on what Life kept of the first, never on what was only on its way (regression case
/// settings-shared-value-lost-update).
@Test(arguments: [true, false]) @MainActor func twoNetworksSwitchedQuicklyKeepBoth(isFirstKept: Bool) async throws {
    let life = FakeLife()
    let kept = Mutex<[String: Bool]>(["whatsapp": false, "telegram": false])
    life.listed = { _ in
        let held = kept.withLock { $0 }
        return try whatsappReads(
            notify: nil, readReceipts: held["whatsapp"] == true, telegramReceipts: held["telegram"] == true)
    }
    let first = Held<Void>()
    let usual = life.signalChanged
    life.signalChanged = { signal, sources in
        if sources["telegram"] != true { try await first.wait() }
        kept.withLock { $0 = sources }
        return try await usual(signal, sources)
    }
    let list = messaging(life).list
    await list.refresh()
    let whatsapp = Task { await list.changeSignal(.readReceipts, on: true, source: "whatsapp") }
    try await until { first.waiting == 1 }
    let telegram = Task { await list.changeSignal(.readReceipts, on: true, source: "telegram") }
    await Task.yield()
    #expect(life.signalChanges.withLock { $0.count } == 1)
    first.give(isFirstKept ? .success(()) : .failure(MCPError.refused("No")))
    #expect(await whatsapp.value == isFirstKept)
    #expect(await telegram.value)
    #expect(kept.withLock { $0 } == ["whatsapp": isFirstKept, "telegram": true])
}

/// Case `notify-pick-yields-to-a-newer-read`: his pick shows until the read that carries its scope lands; past it,
/// Life's word shows, so a change made elsewhere (another client, an ask) is never hidden behind his old pick.
@Test @MainActor func notifyPickYieldsToANewerRead() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.list.refresh()
    #expect(await store.list.notify(.quiet, for: .source("whatsapp")))
    #expect(await store.list.changeSignal(.readReceipts, on: true, source: "whatsapp"))

    life.listed = { _ in try whatsappReads(notify: "off", typing: true) }
    await store.list.refresh(isWhole: true)
    let network = try #require(store.list.read.value?.networkReach.first)
    #expect(store.list.notify(of: .source("whatsapp"), read: network.notify) == .off)
    #expect(!store.list.isOn(.readReceipts, in: network))
    #expect(store.list.isOn(.typing, in: network))

    // A person's pick yields to the page's next read, which carries the person.
    let page = store.page(.chat(whatsapp))
    await page.open()
    let person = try #require(page.read.value?.chat.personNotify)
    #expect(await store.list.notify(.off, for: .person(person.person)))
    #expect(store.list.notify(of: .person(person.person), read: person.notify) == .off)
    await page.open()
    let reread = try #require(page.read.value?.chat.personNotify)
    #expect(store.list.notify(of: .person(person.person), read: reread.notify) == reread.notify)
}

/// Case `setting-saved-only-when-kept`: a setting's tick (`isSaved`) is Life's word that it kept his tap, never a value
/// that merely changed. An answer without the value (`{}`) or with another one is "Not saved" and the row goes back; a
/// saved tap the next read contradicts turns "Not saved" too, never a quiet revert under a tick. A chat's own notify pick
/// meets the same rule as its person's and network's (`ChatListStore.confirm`).
@Test @MainActor func settingSavedOnlyWhenKept() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.list.refresh()
    let receipts = ChatMarkKey.signal("whatsapp", .readReceipts)
    let reason = { (key: ChatMarkKey) -> String? in
        if case .failed(let failure, _) = store.list.markRuns[key] { return failure.reason }
        return nil
    }

    life.signalChanged = { _, _ in "{}" }
    #expect(await store.list.changeSignal(.readReceipts, on: true, source: "whatsapp") == false)
    #expect(!store.list.isSaved(receipts) && reason(receipts) == ChatListStore.unconfirmed)
    let network = try #require(store.list.read.value?.networkReach.first)
    #expect(!store.list.isOn(.readReceipts, in: network))

    life.marksChanged = { _ in #"{"marks":[{"scope":"whatsapp","notify":"on"}]}"# }
    #expect(await store.list.notify(.off, for: .source("whatsapp")) == false)
    #expect(reason(.notify(.source("whatsapp"))) == ChatListStore.notKept)
    #expect(store.list.notify(of: .source("whatsapp"), read: network.notify) == nil)

    // Kept, and the read since says so: saved.
    life.signalChanged = FakeLife().signalChanged
    life.listed = { _ in try whatsappReads(notify: nil, readReceipts: true) }
    #expect(await store.list.changeSignal(.readReceipts, on: true, source: "whatsapp"))
    #expect(store.list.isSaved(receipts))

    // Kept by the answer, then a read brings the old value back: "Not saved", showing what Life holds.
    life.listed = { _ in try whatsappReads(notify: nil, readReceipts: true, typing: false) }
    #expect(await store.list.changeSignal(.typing, on: true, source: "whatsapp"))
    let typing = ChatMarkKey.signal("whatsapp", .typing)
    #expect(!store.list.isSaved(typing) && reason(typing) == ChatListStore.notKept)
    let read = try #require(store.list.read.value?.networkReach.first)
    #expect(!store.list.isOn(.typing, in: read))

    // A chat's own pick meets the same rule as its person's: `{}` is "Not saved" and the row goes back, never Quiet.
    let page = store.page(.chat(whatsapp))
    await page.open()
    let was = page.marks?.notify
    life.marksChanged = { _ in "{}" }
    #expect(await page.mark(.notify(.quiet)) == false)
    #expect(reason(.row(.chat(whatsapp))) == ChatListStore.unconfirmed && page.marks?.notify == was)
    let person = try #require(page.read.value?.chat.personNotify)
    #expect(await store.list.notify(.quiet, for: .person(person.person)) == false)
    #expect(reason(.notify(.person(person.person))) == ChatListStore.unconfirmed)
}

/// Regression case `messaging-phone-speed`: the held poll owns the next list read after read-on-open.
@Test @MainActor func readingOnOpenUsesThePollAndKeepsUnreadZero() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.list.refresh()
    let row = try #require(store.list.rows.first)
    store.list.isPolling = { true }
    let before = life.listAsks.withLock { $0.count }
    #expect(await store.list.readOnOpen(row.target, through: row.chats))
    #expect(life.markChanges.withLock { $0.count } == 1)
    #expect(life.listAsks.withLock { $0.count } == before)
    #expect(store.list.unread(of: row) == 0)
    store.list.isPolling = { false }
    #expect(await store.list.readOnOpen(row.target, through: row.chats))
    #expect(life.listAsks.withLock { $0.count } == before + 1)
}

/// Regression case `messaging-phone-speed`: a merged page's receipts start together instead of waiting per network.
@Test @MainActor func readReceiptsAreSentConcurrently() async throws {
    let life = FakeLife()
    let held = Held<String>()
    life.actAnswer = { _ in try await held.wait() }
    let receipts = try [
        ChatAct(chat: whatsapp, act: .read, message: msg("msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/3")),
        ChatAct(chat: telegram, act: .read, message: msg("msg:telegram|telegram:4400000001/7")),
    ]
    let list = messaging(life).list
    let sent = Task { await list.readOnOpen(ben, through: receipts.map { .init($0.chat) }, receipts: receipts) }
    defer { sent.cancel() }
    try await until { held.waiting == 2 }
    held.give(.success("{}"))
    held.give(.success("{}"))
    #expect(await sent.value)
    #expect(life.markChanges.withLock { $0.isEmpty })
    #expect(life.chatActs.withLock { $0.count } == 2)
}

/// Regression case `chat-row-notifications`: the list menu writes its row's own chats through the mark writer.
@Test @MainActor func chatRowNotifications() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.list.refresh()
    let row = try #require(store.list.rows.first)
    #expect(await store.list.mark(row, .notify(.quiet)))
    #expect(
        life.markChanges.withLock { $0.last }
            == ChatMarksChange(.chats(row.chats.map { .init($0.chat) }), notify: .set(.quiet)))
}

/// Regression case `unpaired-phone-keeps-read-point`: a read-only phone records Life's read point without a network act.
@Test @MainActor func unpairedPhoneKeepsReadPoint() async throws {
    let life = FakeLife()
    life.actAnswer = { _ in throw MCPError.refused("Pair again to send from Messaging") }
    life.listed = { _ in try wireText("life/read_chat_list.json") }  // written without the phone's claim
    let store = messaging(life)
    await store.list.refresh()
    #expect(store.isUnpairedToSend)
    let through = try ChatMarksChange.Chat(
        whatsapp, readInLifeThrough: msg("msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/1"))
    let receipt = try ChatAct(
        chat: whatsapp, act: .read, message: msg("msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/1"))
    #expect(await store.list.readOnOpen(.chat(whatsapp), through: [through], receipts: [receipt]))
    #expect(life.chatActs.withLock { $0.isEmpty })
    #expect(life.markChanges.withLock { $0.last } == ChatMarksChange(.chats([through]), markedUnread: false))
}

@Test internal func mergedReadReceiptExplanationNamesOnlyEligibleNetworks() throws {
    let json = try wireText("life/read_chat_list_merged.json")
    let list = try JSONDecoder.wire.decode(ChatList.self, from: Data(json.utf8))
    let row = try #require(list.chats.first)
    #expect(row.readReceiptSources.isEmpty)
    let enabled = json.replacingOccurrences(of: #""readReceipts": false"#, with: #""readReceipts": true"#)
    let both = try JSONDecoder.wire.decode(ChatList.self, from: Data(enabled.utf8))
    #expect(both.chats.first?.readReceiptSources == ["telegram", "whatsapp"])
}

/// A list fixture with his filters as `change` leaves them, `caught` by the first and its one chat kept out by it.
private func filtered(_ change: ChatFilterChange?, caught: Int = 0, archived: Bool = false) throws -> String {
    var list = try #require(
        try JSONSerialization.jsonObject(
            with: Data(wireText(archived ? "life/read_chat_list_archived.json" : "life/read_chat_list.json").utf8))
            as? [String: Any])
    let kept = keptFilters(after: change ?? .turn(id: "cf_ads", on: true))
    list["filters"] = kept.map { $0.merging(["caught": caught, "toRead": 0]) { $1 } }
    if caught > 0, archived, var chats = list["chats"] as? [[String: Any]] {
        chats[0]["caught"] = [["filter": "cf_ads", "why": "A shop sending its weekly offers"]]
        list["chats"] = chats
    }
    return String(decoding: try JSONSerialization.data(withJSONObject: list), as: UTF8.self)
}

/// Case `chat-filter-change`: turning a filter off records one `change_local_chat_state {filter}`, the list's scope alone;
/// it shows at once, ticks once Life's answer holds it, reads the other lists again, goes back with "Not saved" if Life
/// refuses or answers without it, and calls nothing out of reach.
@Test @MainActor func turnAChatFilter() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.list.refresh()
    let key = ChatMarkKey.filter("cf_ads")
    let off = ChatFilterChange.turn(id: "cf_ads", on: false)
    func isOn() throws -> Bool { store.list.isOn(try #require(store.list.read.value?.filters.first)) }
    #expect(try isOn())
    _ = store.caught(by: "cf_ads")

    life.listed = { try filtered(off, archived: $0.archived) }
    let asked = life.listAsks.withLock { $0.count }
    #expect(await store.list.changeFilter(off))
    #expect(try !isOn() && store.list.isSaved(key))
    #expect(life.listAsks.withLock { Array($0.dropFirst(asked)).map(\.filter) } == [nil, nil, "cf_ads"])
    let sent = try JSONSerialization.jsonObject(
        with: JSONEncoder().encode(try #require(life.markChanges.withLock { $0.last })))
    let filter = try #require((sent as? [String: [String: Any]])?["filter"])
    #expect(filter.count == 2 && filter["id"] as? String == "cf_ads" && filter["on"] as? Bool == false)

    // Refused: back off, "Not saved" with Life's reason.
    let on = ChatFilterChange.turn(id: "cf_ads", on: true)
    life.marksChanged = { _ in throw MCPError.refused("No") }
    #expect(await store.list.changeFilter(on) == false)
    #expect(try !isOn())
    guard case .failed(let failure, _) = store.list.markRuns[key] else {
        Issue.record("a refused switch shows nothing")
        return
    }
    #expect(ChatListStore.notSaved(failure) == "Not saved: No")

    // Answered without the filters: unconfirmed, never a tick.
    life.marksChanged = { _ in "{}" }
    #expect(await store.list.changeFilter(on) == false)
    #expect(try !store.list.isSaved(key) && !isOn())

    store.isOutOfReach = { true }
    #expect(await store.list.changeFilter(on) == false)
    #expect(life.markChanges.withLock { $0.count } == 3)
}

/// Case `chat-filter-change`: adding, rewording and removing each send only their own fields, and count as saved only while
/// Life's answer holds them.
@Test @MainActor func addRewordAndRemoveAChatFilter() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.list.refresh()
    let changes: [(ChatFilterChange, String)] = [
        (.add(words: "Football groups"), #"{"filter":{"words":"Football groups"}}"#),
        (.reword(id: "cf_ads", words: "Sales"), #"{"filter":{"id":"cf_ads","words":"Sales"}}"#),
        (.remove(id: "cf_ads"), #"{"filter":{"id":"cf_ads","remove":true}}"#),
    ]
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    for (change, body) in changes {
        #expect(await store.list.changeFilter(change))
        let sent = try encoder.encode(try #require(life.markChanges.withLock { $0.last }))
        #expect(String(bytes: sent, encoding: .utf8) == body)
    }
    // Life answers another set than the one asked.
    life.marksChanged = { _ in
        let marks = [["scope": "list", "filters": keptFilters(after: .turn(id: "cf_ads", on: true))]]
        return try #require(String(bytes: JSONSerialization.data(withJSONObject: ["marks": marks]), encoding: .utf8))
    }
    for (change, _) in changes { #expect(await store.list.changeFilter(change) == false) }
}

/// Case `chat-filter-change`: a switch Life answered as kept that the list's next read contradicts is "Not saved".
@Test @MainActor func chatFilterContradictedByTheNextRead() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.list.refresh()
    // Life answers kept, but its read still says on.
    #expect(await store.list.changeFilter(.turn(id: "cf_ads", on: false)))
    #expect(!store.list.isSaved(.filter("cf_ads")))
    #expect(store.list.isOn(try #require(store.list.read.value?.filters.first)))
    guard case .failed(let failure, _) = store.list.markRuns[.filter("cf_ads")] else {
        Issue.record("a contradicted switch shows nothing")
        return
    }
    #expect(failure.reason == ChatListStore.notKept)
}

/// Case `chat-filter-keep`: a filter's page reads only what it keeps out, each chat with why; "Keep in my list" unarchives
/// that chat in Life, takes its row away at once and reads his list again.
@Test @MainActor func keepACaughtChat() async throws {
    let life = FakeLife()
    life.listed = { try filtered(nil, caught: 1, archived: $0.archived) }
    let store = messaging(life)
    await store.list.refresh()
    let caught = store.caught(by: "cf_ads")
    await caught.refresh()
    #expect(life.listAsks.withLock { $0.last } == ChatListAsk(archived: true, filter: "cf_ads"))
    let row = try #require(caught.rows.first)
    #expect(row.caught == [ChatFilterMatch(filter: "cf_ads", why: "A shop sending its weekly offers")])

    life.marksChanged = { _ in throw MCPError.refused("No") }
    #expect(await store.keepInList(row, from: "cf_ads") == false)
    #expect(caught.rows.map(\.target) == [row.target])

    life.marksChanged = { _ in
        life.listed = { ask in
            guard ask.filter != nil else { return try filtered(nil) }
            var none = try #require(
                try JSONSerialization.jsonObject(with: Data(filtered(nil, archived: true).utf8)) as? [String: Any])
            none["chats"] = [Any]()
            return try #require(String(bytes: JSONSerialization.data(withJSONObject: none), encoding: .utf8))
        }
        return try wireText("life/change_local_chat_state.json")
    }
    #expect(await store.keepInList(row, from: "cf_ads"))
    #expect(caught.rows.isEmpty && store.list.read.value?.filters.first?.caught == 0)
    #expect(
        life.markChanges.withLock { $0.last }
            == ChatMarksChange(.chats([ChatMarksChange.Chat(try #require(row.ref))]), archived: false))
    #expect(try #require(life.listAsks.withLock { $0.last }).filter == nil)
}

/// #5214: a read receipt refused in a normal `act_in_chat` answer reverts the read mark and surfaces the refusal reason.
@Test @MainActor func aRefusedReadReceiptRevertsTheMarkWithItsReason() async throws {
    let life = FakeLife()
    life.listed = { _ in try benMerged(unreadChats: 1) }
    life.actAnswer = { _ in #"{"refused":"Read receipts are off for WhatsApp."}"# }
    let (list, row) = try await merged(life)
    #expect(list.unread(of: row) == 1)
    let receipt = ChatAct(chat: whatsapp, act: .read, message: row.last.id)
    #expect(
        await list.mark(row.target, chats: row.chats, shown: list.marks(of: row), .read, receipts: [receipt]) == false)
    #expect(list.unread(of: row) == 1)
    guard case .failed(let failure, _) = list.markRuns[.row(row.target)] else {
        Issue.record("expected refused read receipt to fail markRuns")
        return
    }
    #expect(failure.reason == "Read receipts are off for WhatsApp.")
}
