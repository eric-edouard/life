import MacLink
@testable import LifeCache
@testable import LifeMessaging
import LifeNavigation
@testable import LifeReadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import Wire

/// Calls a test answers one at a time, oldest first: each waits until `give`, or throws once its task is cancelled.
final class Held<Value: Sendable>: Sendable {
    private struct State {
        var calls = 0
        var waiting: [(id: Int, go: CheckedContinuation<Value, any Error>)] = []
        var cancelled: Set<Int> = []
    }
    private let state = Mutex(State())

    var calls: Int { state.withLock { $0.calls } }
    var waiting: Int { state.withLock { $0.waiting.count } }

    func wait() async throws -> Value {
        let id = state.withLock {
            $0.calls += 1
            return $0.calls
        }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { go in
                let isCancelled = state.withLock {
                    if $0.cancelled.contains(id) { return true }
                    $0.waiting.append((id, go))
                    return false
                }
                if isCancelled { go.resume(throwing: CancellationError()) }
            }
        } onCancel: {
            let go = state.withLock { s -> CheckedContinuation<Value, any Error>? in
                s.cancelled.insert(id)
                guard let i = s.waiting.firstIndex(where: { $0.id == id }) else { return nil }
                return s.waiting.remove(at: i).go
            }
            go?.resume(throwing: CancellationError())
        }
    }

    /// Answers the oldest waiting call.
    func give(_ answer: Result<Value, any Error>) {
        let go = state.withLock { $0.waiting.isEmpty ? nil : $0.waiting.removeFirst().go }
        go?.resume(with: answer)
    }
}

/// A clock whose sleeps end when the test says.
final class FakeClock: Sendable {
    let held = Held<Void>()
    let slept = Mutex<[Duration]>([])

    var sleep: @Sendable (Duration) async throws -> Void {
        { [self] duration in
            slept.withLock { $0.append(duration) }
            try await held.wait()
        }
    }

    /// Ends the oldest sleep.
    func advance() { held.give(.success(())) }
}

/// Lets every task that can run, run.
@MainActor func settle() async {
    for _ in 0..<200 { await Task.yield() }
}

/// `read_chat_list`'s fixture with one row per key (its row under `chat:whatsapp|<key>`), and these counts.
func listText(
    _ keys: [String], earlier: String? = nil, version: String = "v1", unreadChats: Int = 0, archivedCount: Int = 0,
    isArchived: Bool = false
) throws -> String {
    let fixture = isArchived ? "life/read_chat_list_archived.json" : "life/read_chat_list.json"
    var list = try #require(
        try JSONSerialization.jsonObject(with: Data(wireText(fixture).utf8)) as? [String: Any])
    let row = try #require((list["chats"] as? [[String: Any]])?.first)
    list["chats"] = keys.map { key in
        var chat = row
        chat["ref"] = "chat:whatsapp|\(key)"
        chat["name"] = "Chat \(key)"
        return chat
    }
    list["earlier"] = earlier ?? NSNull()
    (list["version"], list["unreadChats"], list["archivedCount"]) = (version, unreadChats, archivedCount)
    return String(decoding: try JSONSerialization.data(withJSONObject: list), as: UTF8.self)
}

/// The merged fixture with its first row's member chats holding `unread` each.
func mergedText(unread: [Int]) throws -> String {
    var list = try #require(
        try JSONSerialization.jsonObject(with: Data(wireText("life/read_chat_list_merged.json").utf8))
            as? [String: Any])
    var chats = try #require(list["chats"] as? [[String: Any]])
    var members = try #require(chats[0]["merged"] as? [[String: Any]])
    for (i, n) in unread.enumerated() { members[i]["unread"] = n }
    chats[0]["merged"] = members
    list["chats"] = chats
    return String(decoding: try JSONSerialization.data(withJSONObject: list), as: UTF8.self)
}

let quietPoll = #"{"cursor":"c1","events":[],"hasMore":false,"nextPollMs":0}"#

func facts(_ json: String) throws -> [ChatChanged] {
    try JSONDecoder.wire.decode([ChatChanged].self, from: Data(json.utf8))
}

@MainActor
func messaging(_ life: FakeLife, clock: FakeClock = FakeClock(), generation: PairingGeneration = PairingGeneration())
    -> MessagingStore
{
    let store = MessagingStore(api: life, generation: generation, now: { epoch }, sleep: clock.sleep)
    store.pairedLife = { PairedLife(origin: lifeA, generation: 0) }
    store.list.didRead = {}  // These tests drive page reads explicitly; prefetch has its own coverage.
    return store
}

// MARK: Pages

@Test @MainActor func pagesMergeDedupeAndAskTheNextOncePerCursor() async throws {
    let life = FakeLife()
    let page2 = Held<String>()
    let (one, two) = (try listText((0..<30).map { "\($0)" }, earlier: "c1"), try listText((28..<50).map { "\($0)" }))
    life.listed = { ask in ask.before == nil ? one : try await page2.wait() }
    let list = messaging(life).list

    await list.refresh()
    #expect(list.rows.count == 30)
    await list.appeared(list.rows[14])  // 16 from the end: not yet
    #expect(life.listAsks.withLock { $0.count } == 1)

    let next = Task { await list.appeared(list.rows[15]) }
    try await until { page2.waiting == 1 }
    #expect(list.isReadingEarlier)
    await list.appeared(list.rows[29])  // the same cursor: never asked twice
    #expect(life.listAsks.withLock { $0.map(\.before) } == [nil, "c1"])

    page2.give(.success(two))
    await next.value
    #expect(list.rows.map(\.name) == (0..<50).map { "Chat \($0)" })
    #expect(!list.isReadingEarlier)
    await list.appeared(list.rows[49])  // `earlier` null: the end
    #expect(life.listAsks.withLock { $0.count } == 2)
}

@Test @MainActor func aFailedNextPageIsAskedAgainWhenARowNextAppears() async throws {
    let life = FakeLife()
    let one = try listText((0..<20).map { "\($0)" }, earlier: "c1")
    let failing = Mutex(true)
    life.listed = { ask in
        guard ask.before != nil, failing.withLock({ $0 }) else { return ask.before == nil ? one : try listText(["x"]) }
        throw MCPError.unreachable
    }
    let list = messaging(life).list
    await list.refresh()
    await list.appeared(list.rows[19])
    #expect(list.rows.count == 20)
    failing.withLock { $0 = false }
    await list.appeared(list.rows[19])
    #expect(list.rows.count == 21)
}

/// Regression: a `reread` whose page one ends where it did (the same `earlier`) still lets the next page be asked.
@Test @MainActor func aRereadAsksTheNextPageAgain() async throws {
    let life = FakeLife()
    let (one, two) = (try listText((0..<30).map { "\($0)" }, earlier: "c1"), try listText((30..<50).map { "\($0)" }))
    life.listed = { ask in ask.before == nil ? one : two }
    let store = messaging(life)
    await store.list.refresh()
    await store.list.appeared(store.list.rows[29])
    #expect(store.list.rows.count == 50)
    await store.apply(try facts(#"[{"at":"2026-12-09T10:00:00Z","changes":["reread"],"chat":null}]"#))
    #expect(store.list.rows.count == 30)
    await store.list.appeared(store.list.rows[29])
    #expect(store.list.rows.count == 50)
}

/// Regression: page one re-read with its tail moved drops the later pages, so no chat falls between two pages.
@Test @MainActor func pageOneEndingElsewhereKeepsTheLaterPages() async throws {
    let life = FakeLife()
    let pageOne = Mutex(try listText((0..<30).map { "\($0)" }, earlier: "c29", version: "v1"))
    life.listed = { ask in
        switch ask.before {
        case nil: pageOne.withLock { $0 }
        case "c29": try listText((30..<60).map { "\($0)" }, earlier: "c59")
        default: try listText((29..<60).map { "\($0)" })  // after "c28"
        }
    }
    let list = messaging(life).list
    await list.refresh()
    await list.appeared(list.rows[29])
    #expect(list.rows.count == 60)
    // A message lands in chat 40: page one is now 40, 0...28, ending at 28.
    pageOne.withLock { $0 = try! listText(["40"] + (0..<29).map { "\($0)" }, earlier: "c28", version: "v2") }
    await list.refresh()
    #expect(list.rows.count == 59)
    #expect(list.rows.filter { $0.name == "Chat 40" }.count == 1)
    await list.appeared(list.rows.last!)
    #expect(life.listAsks.withLock { $0.last?.before } == "c59")
    #expect(Set(list.rows.map(\.name)) == Set((0..<60).map { "Chat \($0)" }))
}

/// Page one re-read with a new cursor but the very same rows keeps the later pages: nothing fell between them.
@Test @MainActor func pageOneWithTheSameRowsAndANewCursorKeepsTheLaterPages() async throws {
    let life = FakeLife()
    let pageOne = Mutex(try listText((0..<30).map { "\($0)" }, earlier: "c29", version: "v1"))
    life.listed = { ask in
        ask.before == nil ? pageOne.withLock { $0 } : try listText((30..<60).map { "\($0)" }, earlier: "c59")
    }
    let list = messaging(life).list
    await list.refresh()
    await list.appeared(list.rows[29])
    #expect(list.rows.count == 60)
    pageOne.withLock { $0 = try! listText((0..<30).map { "\($0)" }, earlier: "c29b", version: "v2") }
    await list.refresh()
    #expect(list.rows.count == 60)
}

@Test @MainActor func pageOneIsAskedIfNotTheVersionHeldAndUnchangedKeepsTheList() async throws {
    let life = FakeLife()
    let first = try listText(["a", "b"], version: "v1", unreadChats: 3, archivedCount: 12)
    life.listed = { ask in ask.ifNot == nil ? first : #"{"version":"v1","unchanged":true}"# }
    let list = messaging(life).list
    await list.refresh()
    await list.refresh()
    #expect(life.listAsks.withLock { $0.map(\.ifNot) } == [nil, "v1"])
    #expect(list.rows.count == 2)
    // The badge and "Archived (N)" are the server's counts, never the rows loaded.
    #expect(list.unreadChats == 3)
    #expect(list.archivedCount == 12)
}

@Test @MainActor func theFilterReadsOnlyThoseNetworksAndTheArchivedListReadsArchived() async throws {
    let life = FakeLife()
    let store = messaging(life)
    await store.list.refresh()
    await store.list.filter(["telegram"])
    await store.archived.refresh()
    #expect(store.list.sources == ["telegram"])
    #expect(
        life.listAsks.withLock { $0 } == [
            ChatListAsk(ifNot: nil),
            // a new shape: no version held
            ChatListAsk(ifNot: nil, sources: ["telegram"]),
            ChatListAsk(archived: true),
        ])
    #expect(store.archived.rows.first?.name == "Dinner club")
}

/// A list (or the archived one) opened out of reach is read once Life answers: never left on its spinner.
@Test @MainActor func aListOpenedOutOfReachIsReadOnceLifeAnswers() async throws {
    let life = FakeLife()
    let polls = Held<String>()
    life.polled = { try await polls.wait() }
    let isOut = Mutex(true)
    let (rows, archivedRows) = (try listText(["a"]), try listText(["x"], isArchived: true))
    life.listed = { ask in
        if isOut.withLock({ $0 }) { throw MCPError.unreachable }
        return ask.archived ? archivedRows : rows
    }
    let store = messaging(life)
    await store.list.refresh()
    await store.archived.refresh()
    #expect(store.list.read.isUnreachable && store.archived.read.isUnreachable)
    store.follow(.active, tab: .messaging)
    isOut.withLock { $0 = false }
    try await until { polls.waiting == 1 }
    polls.give(.success(quietPoll))
    try await until { !store.list.rows.isEmpty && !store.archived.rows.isEmpty }
    #expect(store.list.rows.map(\.name) == ["Chat a"])
    #expect(store.archived.rows.map(\.name) == ["Chat x"])
}

/// The archived page read again each time it opens: a chat archived since it last showed is on it.
@Test @MainActor func theArchivedPageOpenedAgainShowsAChatArchivedSince() async throws {
    let life = FakeLife()
    let (before, after) = (
        try listText(["a"], version: "v1", isArchived: true), try listText(["a", "x"], version: "v2", isArchived: true)
    )
    life.listed = { ask in ask.ifNot == nil ? before : after }
    let archived = messaging(life).archived
    await archived.refresh()  // first open
    await archived.refresh()  // opened again, after he archived x
    #expect(life.listAsks.withLock { $0.map(\.ifNot) } == [nil, "v1"])
    #expect(archived.rows.map(\.name) == ["Chat a", "Chat x"])
}

@Test @MainActor func noMessagingSourceIsAnEmptyNetworkReach() async throws {
    let life = FakeLife()
    life.listed = { _ in try wireText("life/read_chat_list_no_source.json") }
    let list = messaging(life).list
    #expect(!list.hasNoSource)
    await list.refresh()
    #expect(list.hasNoSource)
}

@Test @MainActor func theTabBadgeShowsNothingWithNoListOrNoSource() async throws {
    let life = FakeLife()
    life.listed = { _ in
        try wireText("life/read_chat_list_no_source.json").replacingOccurrences(
            of: "\"unreadChats\": 0", with: "\"unreadChats\": 5")
    }
    let list = messaging(life).list
    #expect(list.unreadChats == nil)
    await list.refresh()
    #expect(list.read.value?.unreadChats == 5)
    #expect(list.unreadChats == nil)
}

// MARK: Filters over the rows held

/// `read_chat_list` with one row per chat ref ("chat:telegram|t1"), over both networks.
private func networksText(_ refs: [String], earlier: String? = nil, version: String = "v1") throws -> String {
    var list = try #require(
        try JSONSerialization.jsonObject(with: Data(listText(refs, earlier: earlier, version: version).utf8))
            as? [String: Any])
    let rows = try #require(list["chats"] as? [[String: Any]])
    list["chats"] = zip(rows, refs).map { row, ref in
        var chat = row
        (chat["ref"], chat["name"]) = (ref, ref)
        chat["source"] = ref.dropFirst("chat:".count).split(separator: "|").first.map(String.init)
        return chat
    }
    return try #require(String(bytes: JSONSerialization.data(withJSONObject: list), encoding: .utf8))
}

private let (w1, w2, t1, t2) = ("chat:whatsapp|w1", "chat:whatsapp|w2", "chat:telegram|t1", "chat:telegram|t2")

/// A filter shows the held rows of its network at once, never an empty list or a lost network row, and Life's answer
/// merges into them; back to All, every row is there before Life answers again.
@Test @MainActor func aFilterShowsTheRowsHeldAtOnceAndBack() async throws {
    let life = FakeLife()
    let (all, telegram) = (Held<String>(), Held<String>())
    life.listed = { ask in ask.sources == nil ? try await all.wait() : try await telegram.wait() }
    let list = messaging(life).list
    let first = Task { await list.refresh() }
    try await until { all.waiting == 1 }
    all.give(.success(try networksText([w1, t1, w2])))
    await first.value

    let filtered = Task { await list.filter(["telegram"]) }
    try await until { telegram.waiting == 1 }
    #expect(list.rows.map(\.name) == [t1])
    #expect(list.read.value?.networkReach.isEmpty == false)
    #expect(!list.isShapeRead)
    telegram.give(.success(try networksText([t1, t2])))
    await filtered.value
    #expect(list.rows.map(\.name) == [t1, t2])
    #expect(list.isShapeRead)

    let back = Task { await list.filter(nil) }
    try await until { all.waiting == 1 }
    #expect(list.rows.map(\.name) == [w1, t1, w2])
    #expect(life.listAsks.withLock { $0.map(\.ifNot) } == [nil, nil, nil])  // no shape asks by another's version
    all.give(.success(try networksText([w1, t1, t2, w2])))
    await back.value
    #expect(list.rows.map(\.name) == [w1, t1, t2, w2])
}

/// Fast taps back and forth: only the last pick's answer applies.
@Test @MainActor func aLateAnswerOfAnEarlierFilterAppliesNothing() async throws {
    let life = FakeLife()
    let (all, telegram) = (Held<String>(), Held<String>())
    life.listed = { ask in ask.sources == nil ? try await all.wait() : try await telegram.wait() }
    let list = messaging(life).list
    let first = Task { await list.refresh() }
    try await until { all.waiting == 1 }
    all.give(.success(try networksText([w1, t1])))
    await first.value
    let there = Task { await list.filter(["telegram"]) }
    try await until { telegram.waiting == 1 }
    let back = Task { await list.filter(nil) }
    try await until { all.waiting == 1 }
    telegram.give(.success(try networksText([t2])))
    all.give(.success(try networksText([w1, t1])))
    await there.value
    await back.value
    #expect(list.rows.map(\.name) == [w1, t1])
}

/// A person whose newest chat is on Telegram stays under WhatsApp while they have a chat there.
@Test @MainActor func aFilterKeepsAPersonWithAnyChatOnTheNetwork() async throws {
    let life = FakeLife()
    let whatsapp = Held<String>()
    let all = try mergedText(unread: [2, 1])
    life.listed = { ask in ask.sources == nil ? all : try await whatsapp.wait() }
    let list = messaging(life).list
    await list.refresh()
    let filtered = Task { await list.filter(["whatsapp"]) }
    try await until { whatsapp.waiting == 1 }
    #expect(list.rows.contains { $0.merged != nil && $0.source == "telegram" })
    whatsapp.give(.success(all))
    await filtered.value
}

/// With no held row of the network, the rows before it stay until Life answers; a failed read then takes them away
/// without saying the network has no chats.
@Test @MainActor func aFilterWithNoRowHeldKeepsTheRowsUntilLifeAnswers() async throws {
    let life = FakeLife()
    let telegram = Held<String>()
    let all = try networksText([w1])
    life.listed = { ask in ask.sources == nil ? all : try await telegram.wait() }
    let list = messaging(life).list
    await list.refresh()
    let filtered = Task { await list.filter(["telegram"]) }
    try await until { telegram.waiting == 1 }
    #expect(list.rows.map(\.name) == [w1])
    telegram.give(.failure(MCPError.unreachable))
    await filtered.value
    #expect(list.rows.isEmpty && !list.isShapeRead && list.needsRead)

    let again = Task { await list.refresh() }
    try await until { telegram.waiting == 1 }
    telegram.give(.success(try networksText([])))
    await again.value
    #expect(list.rows.isEmpty && list.isShapeRead)
}

/// A filter picked past page two: a row appearing before its read lands asks nothing by the old cursor, and its answer
/// replaces every page.
@Test @MainActor func aFilterAfterPageTwoStartsItsPagesAgain() async throws {
    let life = FakeLife()
    let telegram = Held<String>()
    let one = try networksText((0..<20).map { "chat:whatsapp|\($0)" }, earlier: "c1")
    let two = try networksText([t1])
    life.listed = { ask in
        if ask.sources != nil { return try await telegram.wait() }
        return ask.before == nil ? one : two
    }
    let list = messaging(life).list
    await list.refresh()
    await list.appeared(list.rows[19])
    #expect(list.rows.count == 21)
    let filtered = Task { await list.filter(["telegram"]) }
    try await until { telegram.waiting == 1 }
    #expect(list.rows.map(\.name) == [t1])
    await list.appeared(list.rows[0])
    #expect(life.listAsks.withLock { $0.filter { $0.before != nil }.count } == 1)
    telegram.give(.success(try networksText([t2])))
    await filtered.value
    #expect(list.rows.map(\.name) == [t2])
}

/// A chat gone from its network's answer, or dropped with the cache (a hide, a deletion), never comes back with All.
@Test @MainActor func aChatGoneNeverComesBackFromTheRowsHeld() async throws {
    let life = FakeLife()
    let all = Held<String>()
    let telegram = try networksText([t2])
    life.listed = { ask in ask.sources == nil ? try await all.wait() : telegram }
    let store = messaging(life)
    let list = store.list
    let first = Task { await list.refresh() }
    try await until { all.waiting == 1 }
    all.give(.success(try networksText([w1, t1, t2])))
    await first.value
    await list.filter(["telegram"])
    let back = Task { await list.filter(nil) }
    try await until { all.waiting == 1 }
    #expect(list.rows.map(\.name) == [w1, t2])
    all.give(.success(try networksText([w1, t2])))
    await back.value

    await list.filter(["telegram"])
    list.dropHeld()
    let again = Task { await list.filter(nil) }
    try await until { all.waiting == 1 }
    #expect(list.rows.map(\.name) == [t2])
    all.give(.success(try networksText([t2])))
    await again.value
    #expect(list.rows.map(\.name) == [t2])
}

// MARK: Rows by chat or person

/// Case `merged-rows-setting`.
@Test @MainActor func mergedRowsSetting() async throws {
    let life = FakeLife()
    let merged = try mergedText(unread: [2, 1])
    life.listed = { ask in ask.merged ? merged : try wireText("life/read_chat_list.json") }
    let list = messaging(life).list
    await list.refresh()
    #expect(list.rows.first?.ref != nil)

    await list.show(by: .person)
    #expect(list.rowsBy == .person)
    #expect(life.listAsks.withLock { $0.last } == ChatListAsk(ifNot: nil, merged: true))
    let row = try #require(list.rows.first)
    #expect(row.target == .person("person:ben"))  // its tap reads `read_messaging_chat_page {person}`
    #expect(list.unread(of: row) == 3)
    list.readHere(try #require(ChatRef("chat:telegram|4400000001")))
    #expect(list.unread(of: row) == 1)  // only that chat's count

    await list.show(by: .chat)
    #expect(life.listAsks.withLock { $0.last } == ChatListAsk(ifNot: nil, merged: false))
    #expect(list.rows.first?.ref != nil)

    // The setting kept on the phone is the shape the app starts in, the archived list's too.
    let defaults = try #require(UserDefaults(suiteName: "merged-rows-setting"))
    defer { defaults.removePersistentDomain(forName: "merged-rows-setting") }
    #expect(MessagingRows.kept(in: defaults) == .chat)
    defaults.set(MessagingRows.person.rawValue, forKey: MessagingRows.key)
    let kept = MessagingStore(
        api: life, generation: PairingGeneration(), rows: .kept(in: defaults), now: { epoch })
    await kept.list.refresh()
    await kept.archived.refresh()
    #expect(life.listAsks.withLock { $0.suffix(2).map(\.merged) } == [true, true])
}

// MARK: Latest reads

/// Case `late-read-dropped-after-repair`: a list answer of the old row shape, or of the old pairing, applies nothing.
@Test @MainActor func lateReadDroppedAfterRepair() async throws {
    let life = FakeLife()
    let slow = Held<String>()
    let merged = try mergedText(unread: [0, 1])
    life.listed = { ask in ask.merged ? merged : try await slow.wait() }
    let generation = PairingGeneration()
    let store = messaging(life, generation: generation)

    let old = Task { await store.list.refresh() }
    try await until { slow.waiting == 1 }
    await store.list.show(by: .person)
    slow.give(.success(try listText(["a", "b", "c"])))
    await old.value
    #expect(store.list.rows.first?.target == .person("person:ben"))

    let inFlight = Task { await store.list.show(by: .chat) }
    try await until { slow.waiting == 1 }
    generation.next()
    store.startOver()
    slow.give(.success(try listText(["a"])))
    await inFlight.value
    #expect(store.list.rows.isEmpty)
    #expect(store.list.read.value == nil)
}

// MARK: One read in flight

/// A refresh while page one is read joins that read: one request, both callers see its rows.
@Test @MainActor func aRefreshDuringARefreshAsksOnce() async throws {
    let life = FakeLife()
    let slow = Held<String>()
    life.listed = { _ in try await slow.wait() }
    let list = messaging(life).list
    let first = Task { await list.refresh() }
    try await until { slow.waiting == 1 }
    let second = Task { await list.refresh() }
    await settle()
    slow.give(.success(try listText(["a"])))
    await first.value
    await second.value
    #expect(life.listAsks.withLock { $0.count } == 1)
    #expect(list.rows.map(\.name) == ["Chat a"])
}

/// A refresh after a change (news, his mark, a card's push) never joins a read asked before it: the newest applies.
@Test @MainActor func aRefreshAfterAChangeReadsAgainAndCancelsTheReadItSupersedes() async throws {
    let life = FakeLife()
    let slow = Held<String>()
    life.listed = { _ in try await slow.wait() }
    let list = messaging(life).list
    let old = Task { await list.refresh() }
    try await until { slow.waiting == 1 }
    let new = Task { await list.refresh(isAfterChange: true) }
    try await until { slow.calls == 2 && slow.waiting == 1 }
    slow.give(.success(try listText(["new"])))
    await old.value
    await new.value
    #expect(list.rows.map(\.name) == ["Chat new"])
}

/// Another shape asked while one is read: a second read, and only the newest shape's rows show, whichever lands last.
@Test @MainActor func aShapeChangeMidFlightReadsTheNewShapeAndItWins() async throws {
    let life = FakeLife()
    let (old, new) = (Held<String>(), Held<String>())
    life.listed = { ask in ask.sources == nil ? try await old.wait() : try await new.wait() }
    let list = messaging(life).list
    let first = Task { await list.refresh() }
    try await until { old.waiting == 1 }
    let filtered = Task { await list.filter(["telegram"]) }
    try await until { new.waiting == 1 }
    new.give(.success(try listText(["t"])))
    await filtered.value
    old.give(.success(try listText(["all"])))
    await first.value
    #expect(life.listAsks.withLock { $0.count } == 2)
    #expect(list.rows.map(\.name) == ["Chat t"])
}

/// Launch on Life, then Messaging: the badge's read in flight is not cancelled by the switch, and the tab's own
/// read joins it (one request, not a cancelled one and a second).
@Test @MainActor func aTabSwitchKeepsTheBadgeReadAndTheTabJoinsIt() async throws {
    let life = FakeLife()
    let slow = Held<String>()
    life.listed = { _ in try await slow.wait() }
    life.polled = { try await Held<String>().wait() }
    let store = messaging(life)
    store.follow(.active, tab: .life)
    try await until { slow.waiting == 1 }
    store.follow(.active, tab: .messaging)
    let tab = Task { await store.list.refresh() }
    await settle()
    #expect(slow.waiting == 1)
    slow.give(.success(try listText(["a"], unreadChats: 2)))
    await tab.value
    #expect(life.listAsks.withLock { $0.count } == 1)
    #expect(store.list.rows.map(\.name) == ["Chat a"])
    store.follow(.offScreen, tab: .messaging)
}

/// Coming forward on Messaging with no list held, page one is read first and waited for, joined with the tab's own
/// read; with a live list held, nothing.
@Test @MainActor func messagingFirstAtLaunchWhenSelected() async throws {
    let life = FakeLife()
    let slow = Held<String>()
    life.listed = { _ in try await slow.wait() }
    let store = messaging(life)
    let tab = Task { await store.list.refresh() }
    try await until { slow.waiting == 1 }
    let isFirstDone = Mutex(false)
    let first = Task {
        await store.readListFirst(on: .messaging)
        isFirstDone.withLock { $0 = true }
    }
    await settle()
    #expect(!isFirstDone.withLock { $0 })  // the app's other reads wait for page one
    slow.give(.success(try listText(["a"])))
    await first.value
    await tab.value
    #expect(life.listAsks.withLock { $0.count } == 1)
    await store.readListFirst(on: .messaging)
    #expect(life.listAsks.withLock { $0.count } == 1)

    // P7's cached page is stale: launch still waits for its joined conditional read before other app reads.
    let cache = ReadCache(
        directory: FileManager.default.temporaryDirectory.appending(path: "launch-cache-\(UUID())"),
        secret: Data(repeating: 7, count: 32), pairing: credentials(host: newHost()).endpoint)
    defer { cache.clear() }
    cache.store(try listText(["cached"], version: "cached-version"), key: "chat-list-false-chat-", asked: epoch)
    let cached = MessagingStore(api: life, generation: PairingGeneration(), cache: cache)
    cached.list.didRead = {}
    #expect(cached.list.read.value != nil && cached.list.read.phase != .loaded)
    let launch = Task { await cached.readListFirst(on: .messaging) }
    try await until { slow.waiting == 1 }
    #expect(life.listAsks.withLock { $0.last?.ifNot } == "cached-version")
    slow.give(.success(try listText(["fresh"])))
    await launch.value
    #expect(cached.list.read.phase == .loaded)
    #expect(cached.list.rows.map(\.name) == ["Chat fresh"])
}

/// root-view-single-list-read: the Life tab seeds languages through the same list read, then reuses them.
@Test @MainActor func rootViewSingleListRead() async throws {
    let life = FakeLife()
    life.listed = { _ in try listText(["a"]) }
    let store = messaging(life)
    await store.readListFirst(on: .life)
    #expect(store.list.read.value?.owner != nil)
    #expect(life.listAsks.withLock { $0.count } == 1)
    await store.readListFirst(on: .life)
    await store.readListFirst(on: .messaging)
    #expect(life.listAsks.withLock { $0.count } == 1)
}

// MARK: The held poll and the reach seam

/// The app's one `LifeConnection`, as `LifeStore` holds it behind the two closures.
@MainActor final class Reach {
    var connection = LifeConnection()
    var noted = 0

    func wire(_ store: MessagingStore) {
        store.noteRead = { [self] result, asked in
            noted += 1
            let event: ReadState<Bool>.Event =
                switch result {
                case .success: .succeeded(true, asked)
                case .failure(let error): .failed(error)
                }
            connection.note(event, asked: asked)
        }
        store.isOutOfReach = { [self] in connection.whyNot(hasPath: true) != nil }
    }
}

/// Case `held-poll-reach`.
@Test @MainActor func heldPollReach() async throws {
    let life = FakeLife()
    let polls = Held<String>()
    life.polled = { try await polls.wait() }
    let clock = FakeClock()
    let store = messaging(life, clock: clock)
    let reach = Reach()
    reach.wire(store)

    store.follow(.active, tab: .messaging)
    try await until { polls.waiting == 1 }
    #expect(life.polls.withLock { $0.map(\.wait) } == [.seconds(50)])

    // A quiet poll answered at its deadline: Life is in reach, and the next goes on from its cursor.
    polls.give(.success(quietPoll))
    try await until { polls.waiting == 1 && polls.calls == 2 }
    #expect(life.polls.withLock { $0.last?.cursor } == "c1")
    #expect(!store.isOutOfReach())

    // A slow file is never noted.
    let noted = reach.noted
    _ = try await store.readChatFile(token: "t", form: .playable)
    #expect(life.chatFileReads.withLock { $0 } == 1)
    #expect(reach.noted == noted)

    // A poll that cannot connect, the only read running: out of reach, the next poll 5 s later.
    polls.give(.failure(URLError(.cannotConnectToHost)))
    try await until { clock.slept.withLock { $0 } == [.seconds(5)] }
    #expect(store.isOutOfReach())
    clock.advance()
    try await until { polls.waiting == 1 && polls.calls == 3 }
    polls.give(.success(quietPoll))
    try await until { !store.isOutOfReach() }

    // A list read failing unreachable reaches the seam too.
    life.listed = { _ in throw MCPError.unreachable }
    await store.list.refresh()
    #expect(store.isOutOfReach())

    // In the background: no poll.
    store.follow(.offScreen, tab: .messaging)
    await settle()
    #expect(polls.waiting == 0)
    #expect(polls.calls == 4)
}

/// A cursor the Mac refuses (a Life.app update changed its shape) is dropped: the list read whole, then polled from now.
@Test @MainActor func aRefusedCursorIsDroppedAndTheListReadWhole() async throws {
    let life = FakeLife()
    life.polled = { [life] in
        let cursor = life.polls.withLock { $0.last?.cursor }
        if cursor == "c1" { throw MCPError.refused("bad cursor: start again without one") }
        return cursor == nil ? quietPoll : #"{"cursor":"c2","events":[],"hasMore":false,"nextPollMs":0}"#
    }
    let clock = FakeClock()
    let store = messaging(life, clock: clock)

    store.follow(.active, tab: .messaging)  // nil → c1 → refused
    try await until { clock.slept.withLock { $0 } == [.seconds(5)] }
    #expect(life.listAsks.withLock { $0.map(\.ifNot) } == [nil])
    clock.advance()
    try await until { life.polls.withLock { $0.count } >= 4 }
    #expect(life.polls.withLock { $0.prefix(4).map(\.cursor) } == [nil, "c1", nil, "c1"])
    store.follow(.offScreen, tab: .messaging)
}

/// Case `tab-badge-reads-outside-messaging`: with Life selected, page one is read at launch and on foreground, on a
/// card push, and every 60 s while active; none in the background, none by the badge loop while Messaging is in front
/// (a foreground card push still refreshes the list inline for draft indicators).
@Test @MainActor func tabBadgeReadsOutsideMessaging() async throws {
    let life = FakeLife()
    life.listed = { _ in try listText(["a"], unreadChats: 4) }
    life.polled = { try await Held<String>().wait() }
    let clock = FakeClock()
    let store = messaging(life, clock: clock)
    let reads = { life.listAsks.withLock { $0.count } }

    store.follow(.active, tab: .life)  // launch
    try await until { reads() == 1 && clock.held.waiting == 1 }
    #expect(store.list.unreadChats == 4)
    #expect(clock.slept.withLock { $0 } == [.seconds(60)])
    clock.advance()
    try await until { reads() == 2 && clock.held.waiting == 1 }
    await store.cardPushed()
    #expect(reads() == 3)

    store.follow(.offScreen, tab: .life)  // background
    await settle()
    await store.cardPushed()
    #expect(reads() == 3)
    #expect(clock.held.waiting == 0)

    store.follow(.active, tab: .life)  // foreground
    try await until { reads() == 4 }
    // Messaging in front: the poll keeps the list live and the 60 s badge loop stops.
    store.follow(.active, tab: .messaging)
    await settle()
    #expect(clock.held.waiting == 0)
    clock.advance()
    await settle()
    #expect(reads() == 4)

    // A foreground card push still refreshes the list inline while Messaging is active (badges + draft indicators).
    await store.cardPushed()
    await settle()
    #expect(reads() == 5)
    #expect(life.listAsks.withLock { $0.map(\.ifNot) } == [nil, "v1", "v1", "v1", "v1"])

    store.follow(.visibleInactive, tab: .messaging)
    await settle()
    await store.cardPushed()
    await settle()
    #expect(reads() == 6)

    store.follow(.offScreen, tab: .messaging)
    await settle()
    await store.cardPushed()
    #expect(reads() == 6)
}

// MARK: chat.changed

@Test @MainActor func chatChangedReReadsTheListAndRedrawsTyping() async throws {
    let life = FakeLife()
    let clock = FakeClock()
    let store = messaging(life, clock: clock)
    await store.list.refresh()
    let row = try #require(store.list.rows.first)
    let ben = "chat:whatsapp|33600000001@s.whatsapp.net"

    await store.apply(
        try facts(#"[{"at":"2026-12-09T10:00:00Z","changes":["typing"],"chat":"\#(ben)","typing":["Ben"]}]"#))
    #expect(store.list.typing(in: row) == ["Ben"])
    #expect(life.listAsks.withLock { $0.count } == 1)  // typing reads nothing
    try await until { clock.held.waiting == 1 }
    clock.advance()  // 15 s without a fact
    try await until { store.list.typing(in: row).isEmpty }
    #expect(clock.slept.withLock { $0 } == [.seconds(15)])

    await store.apply(try facts(#"[{"at":"2026-12-09T10:00:00Z","changes":["message"],"chat":"\#(ben)"}]"#))
    #expect(life.listAsks.withLock { $0.last?.ifNot } == store.list.read.value?.version)

    // He read the chat elsewhere: a receipt alone moves its unread count and the badge.
    await store.apply(try facts(#"[{"at":"2026-12-09T10:00:00Z","changes":["receipt"],"chat":"\#(ben)"}]"#))
    #expect(life.listAsks.withLock { $0.count } == 3)
    #expect(life.listAsks.withLock { $0.last?.ifNot } == store.list.read.value?.version)

    await store.apply(try facts(#"[{"at":"2026-12-09T10:00:00Z","changes":["reread"],"chat":null}]"#))
    #expect(life.listAsks.withLock { $0.last?.ifNot } == nil)
    #expect(life.listAsks.withLock { $0.count } == 4)
}

/// In `person` mode a fact for one chat moves the merged row holding it.
@Test @MainActor func typingInOneChatShowsOnItsMergedRow() async throws {
    let life = FakeLife()
    life.listed = { _ in try wireText("life/read_chat_list_merged.json") }
    let store = messaging(life)
    await store.list.show(by: .person)
    let row = try #require(store.list.rows.first)
    await store.apply(
        try facts(
            #"[{"at":"2026-12-09T10:00:00Z","changes":["typing"],"chat":"chat:whatsapp|33600000001@s.whatsapp.net","typing":["Ben"]}]"#
        ))
    #expect(store.list.typing(in: row) == ["Ben"])
    await store.apply(
        try facts(
            #"[{"at":"2026-12-09T10:00:01Z","changes":["typing"],"chat":"chat:whatsapp|33600000001@s.whatsapp.net","typing":[]}]"#
        ))
    #expect(store.list.typing(in: row).isEmpty)
}

/// Case `chat-page-read-observes-no-bookkeeping` (demo, 11 Dec 2026): a view that read a chat's page while drawing
/// observed the store's list of recent chats, so every other page read redrew it.
@Test @MainActor internal func aChatPageReadObservesNoBookkeeping() {
    let store: MessagingStore = messaging(FakeLife())
    let redrawn: Mutex<Bool> = Mutex(false)
    withObservationTracking {
        _ = store.page(.person("person:ben"))
    } onChange: {
        redrawn.withLock { $0 = true }
    }
    _ = store.page(.person("person:cleo"))
    #expect(!redrawn.withLock { $0 })
}

/// Before-first-unlock recovery: initialized while Keychain is locked (`tokens.load() == nil`, `cache == nil`),
/// unlocking and running `tokens.reload()` + `restoreCacheIfNeeded(_:)` recovers pairing state and hydrates the
/// cached chat list without replacing an already attached cache.
@Test @MainActor internal func lockedKeychainLaunchRecoversPairingAndChatListCache() async throws {
    let suite: String = "before-first-unlock-\(UUID().uuidString)"
    let defaults: UserDefaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let storedSecret: Mutex<String?> = .init(nil)
    let isUnlocked: Mutex<Bool> = .init(true)
    let makeTokens: () -> LifeToken = {
        LifeToken(
            defaults: defaults,
            readKeychain: { _ in isUnlocked.withLock { $0 } ? storedSecret.withLock { $0 } : nil },
            saveKeychain: { value, _ in
                guard isUnlocked.withLock({ $0 }) else { return false }
                storedSecret.withLock { $0 = value }
                return true
            },
            deleteKeychain: { _ in storedSecret.withLock { $0 = nil } }, destination: .phone
        )
    }

    let expected: LifeCredentials = credentials(host: newHost())
    #expect(makeTokens().save(expected))

    let secret: Data = .init(repeating: 9, count: 32)
    let directory: URL = FileManager.default.temporaryDirectory.appending(path: "unlock-cache-\(UUID())")
    let cache: ReadCache = .init(directory: directory, secret: secret, pairing: expected.endpoint)
    defer { cache.clear() }
    cache.store(try listText(["cached"], version: "cached-before-unlock"), key: "chat-list-false-chat-", asked: epoch)

    isUnlocked.withLock { $0 = false }
    let tokens: LifeToken = makeTokens()
    var pairedOrigin: URL? = tokens.load()?.endpoint.origin
    var pairedClientID: String? = tokens.load()?.endpoint.clientID
    #expect(pairedOrigin == nil && pairedClientID == nil)

    let life: FakeLife = .init()
    life.listed = { _ in try listText(["fresh"], version: "v2") }
    let store: MessagingStore = .init(api: life, generation: PairingGeneration(), cache: nil, now: { epoch })
    store.list.didRead = { /* skip prefetch in test */  }
    #expect(store.list.read.value == nil && store.list.rows.isEmpty)

    isUnlocked.withLock { $0 = true }
    if pairedOrigin == nil, let endpoint = tokens.reload()?.endpoint {
        (pairedOrigin, pairedClientID) = (endpoint.origin, endpoint.clientID)
        store.list.restoreCacheIfNeeded(ReadCache(directory: directory, secret: secret, pairing: endpoint))
    }
    #expect(pairedOrigin == expected.endpoint.origin && pairedClientID == expected.endpoint.clientID)
    #expect(store.list.read.value?.version == "cached-before-unlock" && store.list.read.phase == .unreachable)
    #expect(store.list.rows.map(\.name) == ["Chat cached"])

    let otherDirectory: URL = FileManager.default.temporaryDirectory.appending(path: "other-cache-\(UUID())")
    let otherCache: ReadCache = .init(directory: otherDirectory, secret: secret, pairing: expected.endpoint)
    defer { otherCache.clear() }
    otherCache.store(try listText(["other"], version: "v-other"), key: "chat-list-false-chat-", asked: epoch)
    store.list.restoreCacheIfNeeded(otherCache)
    await store.list.refresh()
    #expect(life.listAsks.withLock { $0.last?.ifNot } == "cached-before-unlock")
    #expect(store.list.rows.map(\.name) == ["Chat fresh"])
    #expect(try ChatList.parsed(try #require(cache.load("chat-list-false-chat-")).text).version == "v2")
    #expect(otherCache.load("chat-list-false-chat-").map { try? ChatList.parsed($0.text).version } == "v-other")
}
