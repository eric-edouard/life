@testable import LifeCache
@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Glance
import Synchronization
import Testing
import Wire

private let reply = #"{"kind":"reply","entry":4,"text":"Done.","refs":[],"acts":[]}"#

private func record(_ id: Int, words: String, answer: String, at: Date = Date()) throws -> ThreadWireEntry {
    let fields: [String: Any] = [
        "id": id, "at": ISO8601DateFormatter().string(from: at), "words": words, "answer": answer, "handed": [],
        "reactions": [], "refs": [],
    ]
    return try JSONDecoder.wire.decode(ThreadWireEntry.self, from: JSONSerialization.data(withJSONObject: fields))
}

/// Regression thread-row-keeps-identity-on-adopt: a read adopting his answered ask swapped its row's id for Life's, so the
/// row was rebuilt (a note typed in it lost) and the scroll had to be retargeted. The row keeps its id, across launches.
@MainActor @Test func threadRowKeepsIdentityOnAdopt() async throws {
    let life = FakeLife()
    life.asked = { _ in reply }
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "adopt-\(UUID())"))
    let thread = LifeThread(api: life, cache: cache)
    let id = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    let deadline = ContinuousClock.now + .seconds(10)
    while thread.entries.first?.phase != .answered, ContinuousClock.now < deadline {
        try await Task.sleep(for: .milliseconds(1))
    }
    try #require(thread.entries.first?.phase == .answered)
    let rows: [String] = thread.timeline(calendar: .current).lines.map(\.id)
    #expect(rows.contains(id.uuidString))
    thread.adopt([try record(4, words: "Hello", answer: "Done.")])
    #expect(thread.timeline(calendar: .current).lines.map(\.id) == rows)
    #expect(thread.entries.map(\.id) == [id])
    #expect(thread.scroll.jump?.target == .pin(id))
    await thread.savesWritten()
    #expect(LifeThread(api: life, cache: cache).entries.map(\.id) == [id])
}

/// A thread cache saved before row ids were kept still opens, whole.
@MainActor @Test func aCacheSavedBeforeRowIDsStillOpens() throws {
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "adopt-\(UUID())"))
    // The cache as an earlier build wrote it: its own encoder, no `rowIDs` key.
    let wire = String(decoding: try JSONEncoder().encode([record(4, words: "Hi", answer: "Yes.")]), as: UTF8.self)
    cache.store(#"{"pending":[],"wire":\#(wire)}"#, key: "thread")
    #expect(LifeThread(api: FakeLife(), cache: cache).entries.map(\.entry) == [4])
}

@MainActor @Test(arguments: [MCPError.timedOut, .streamDropped])
internal func droppedAskReattachesWithoutForegroundChange(_ failure: MCPError) async throws {
    let life: FakeLife = .init()
    let thread: LifeThread = .init(api: life)
    life.asked = { _ in throw failure }
    let id: UUID = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    try await until { thread.live[id]?.stage == .reconnecting }
    #expect(thread.entries.first?.phase == .sending)
    life.asked = { _ in reply }
    try await until { thread.entries.first?.answer == "Done." }
    let keys: [String?] = life.askedKeys.withLock { $0 }
    #expect(keys.count == 2 && keys[0] == keys[1])
}

@MainActor @Test internal func droppedAskSettlesByKeyFromHistoryBeforeRetry() async throws {
    let life: FakeLife = .init()
    let thread: LifeThread = .init(api: life)
    life.asked = { _ in throw MCPError.streamDropped }
    let id: UUID = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    var finished: ThreadWireEntry = try record(4, words: "Hello", answer: "Done.")
    finished.askKey = thread.entries.first?.key
    thread.refreshConversation = { [weak thread] in thread?.adopt([finished]) }
    try await until { thread.entries.first?.answer == "Done." }
    #expect(thread.entries.count == 1 && thread.entries.first?.id == id)
    #expect(life.askedKeys.withLock { $0.count } == 1)
}

@MainActor @Test internal func stopDuringReconnectDoesNotResubmit() async throws {
    let life: FakeLife = .init()
    let thread: LifeThread = .init(api: life)
    life.asked = { _ in throw MCPError.streamDropped }
    let id: UUID = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    try await until { thread.live[id]?.stage == .reconnecting }
    await thread.stop()
    await thread.sendWaiting(screen: MainSessionScreen())
    #expect(thread.entries.first?.phase == .stopped)
    #expect(life.askedKeys.withLock { $0.count } == 2)
}

@MainActor @Test(arguments: [MCPError.offline, .streamDropped])
internal func reconnectKeepsEarlierWordsAndSkipsTheReplay(_ failure: MCPError) async throws {
    let life: FakeLife = .init()
    let thread: LifeThread = .init(api: life)
    thread.canReconnect = false
    let prefix: [Data] = [
        #"{"kind":"status","state":"received"}"#,
        #"{"kind":"words","text":"Tuesday."}"#,
        #"{"kind":"step","verb":"Reading","what":"your messages"}"#,
        #"{"kind":"words","text":"On Thurs"}"#,
    ].map { Data($0.utf8) }
    life.asked = { progress in
        for line in prefix { progress(line) }
        throw failure
    }
    let id: UUID = try #require(thread.ask("When?", screen: MainSessionScreen()))
    let offline: Bool
    if case .offline = failure { offline = true } else { offline = false }
    try await until { thread.live[id]?.stage == (offline ? .offline : .reconnecting) }
    let live: LiveAnswer = try #require(thread.live[id])
    #expect(live.words == ["Tuesday.", "On Thurs"])
    #expect(thread.entries.first?.phase == .sending)
    let (stream, hold): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream.makeStream()
    defer { hold.finish() }
    life.asked = { progress in
        for line in prefix { progress(line) }
        progress(Data(#"{"kind":"words","text":"day."}"#.utf8))
        for await _ in stream { break }
        return reply
    }
    let retry: Task<Void, Never> = Task { await thread.sendWaiting(screen: MainSessionScreen()) }
    try await until { live.words == ["Tuesday.", "On Thursday."] }
    #expect(thread.live[id] === live)
    #expect(live.stage == .thinking && live.step == nil)
    hold.finish()
    await retry.value
    #expect(thread.live[id] == nil)
    #expect(Set(life.askedKeys.withLock { $0 }).count == 1)
}

/// Regression case steered-reply-order. Look at exactly the response entries ThreadView renders.
@MainActor private func responses(_ thread: LifeThread) -> [ThreadEntry] {
    thread.timeline(calendar: .current).lines.compactMap { line in
        if case let .turn(turn, _, _, _) = line { return turn.response }
        return nil
    }
}

@MainActor @Test func steeredReplyFollowsBothQuestionsEvenIfTheSteerFinishesFirst() async throws {
    let life = FakeLife()
    let thread = LifeThread(api: life)
    let (stream, hold) = AsyncStream<Void>.makeStream()
    defer { hold.finish() }
    life.asked = { progress in
        progress(Data(#"{"kind":"thinking","entry":4}"#.utf8))
        progress(Data(#"{"kind":"step","verb":"Checking","what":"open matters"}"#.utf8))
        for await _ in stream { break }
        return reply
    }
    let root = try #require(thread.ask("Review the list", screen: MainSessionScreen()))
    try await until { thread.live[root]?.step != nil }
    let (waiting, accept) = AsyncStream<Void>.makeStream()
    defer { accept.finish() }
    life.asked = { progress in
        progress(Data(#"{"kind":"status","state":"queued"}"#.utf8))
        for await _ in waiting { break }
        progress(Data(#"{"kind":"thinking","entry":5,"replyEntry":4}"#.utf8))
        return #"{"kind":"reply","entry":5,"text":"","refs":[],"acts":[]}"#
    }
    let tail = try #require(thread.ask("Only the open ones", screen: MainSessionScreen()))
    try await until { thread.live[tail]?.stage == .queued }
    #expect(thread.activityID == root)
    #expect(responses(thread).map(\.id) == [root, tail])
    accept.finish()
    try await until { thread.entries.last?.phase == .answered }
    #expect(thread.activityID == root)
    #expect(thread.timeline(calendar: .current).latest == tail)
    #expect(responses(thread).map(\.id) == [root])
    #expect(thread.live[root]?.step?.what == "open matters")
    hold.finish()
    try await until { thread.live[root] == nil }
    #expect(responses(thread).map(\.answer) == ["Done."])
    #expect(thread.entries.map(\.id) == [root, tail])
}

@MainActor @Test func steeredHistoryKeepsIndependentRepliesAndHandlesMissingRoot() throws {
    let thread = LifeThread(api: FakeLife())
    let first = try record(4, words: "Check", answer: "Done.")
    var steer = try record(5, words: "Check", answer: "")
    steer.replyEntry = 4
    let next = try record(6, words: "Check", answer: "Another answer.")
    thread.adopt([first, steer, next])
    #expect(responses(thread).map(\.entry) == [4, 6])
    let turns = thread.timeline(calendar: .current).lines.compactMap { line -> ThreadTimeline.Turn? in
        if case let .turn(turn, _, _, _) = line { return turn }
        return nil
    }
    #expect(turns.map { $0.response?.entry } == [nil, 4, 6])
    thread.adopt([steer, next])
    #expect(responses(thread).map(\.entry) == [4, 6])
    let raw = #"{"items":[],"deleted":[{"id":4}]}"#
    thread.keep(read: raw, at: Date(), deleted: try ThreadRead.parsed(raw).deleted)
    thread.adopt([steer, next])
    #expect(responses(thread).map(\.entry) == [5, 6])
}

@MainActor @Test func restoredActivityHandsOffWithoutJoiningIndependentAsks() throws {
    let thread = LifeThread(api: FakeLife())
    func pending(_ id: Int) throws -> ThreadWireEntry {
        let json =
            #"{"id":\#(id),"at":"2026-03-01T10:00:00Z","words":"Look","progress":{"verb":"Reading","what":"messages"},"handed":[],"refs":[],"reactions":[]}"#
        return try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(json.utf8))
    }
    let second = try pending(5)
    thread.adopt([try pending(4), second])
    #expect(thread.live.isEmpty)
    #expect(thread.activityID == thread.entries.first?.id)
    let next = try #require(thread.entries.last?.id)
    thread.adopt([try record(4, words: "Look", answer: "First."), second])
    #expect(thread.activityID == next)
    #expect(thread.entries.count == 2)
}

/// Regression case `quick-question-during-long-work`: a follow-up answered while the earlier ask still runs keeps its
/// own answer, and the earlier ask's work stays in its own place.
@MainActor @Test func aFollowUpAnsweredEarlyKeepsItsOwnAnswerWhileTheWorkGoesOn() async throws {
    let life = FakeLife()
    let thread = LifeThread(api: life)
    let (stream, hold) = AsyncStream<Void>.makeStream()
    defer { hold.finish() }
    life.asked = { progress in
        progress(Data(#"{"kind":"thinking","entry":4}"#.utf8))
        progress(Data(#"{"kind":"step","verb":"Comparing","what":"offers"}"#.utf8))
        for await _ in stream { break }
        return reply
    }
    let work = try #require(thread.ask("Compare the two offers", screen: MainSessionScreen()))
    try await until { thread.live[work]?.step != nil }
    life.asked = { progress in
        progress(Data(#"{"kind":"thinking","entry":5,"replyEntry":4}"#.utf8))
        return #"{"kind":"reply","entry":5,"text":"At 9:40.","refs":[],"acts":[]}"#
    }
    let question = try #require(thread.ask("When is my flight?", screen: MainSessionScreen()))
    try await until { thread.entries.last?.phase == .answered }
    #expect(thread.latestLandedAnswer == question)
    #expect(thread.activityID == work)
    #expect(thread.live[work]?.step?.what == "offers")
    #expect(responses(thread).map(\.id) == [work, question])
    #expect(responses(thread).map(\.answer) == [nil, "At 9:40."])
    hold.finish()
    try await until { thread.live[work] == nil }
    #expect(responses(thread).map(\.answer) == ["Done.", "At 9:40."])
}

/// An ask interrupted while Life worked on it is taken up by Continue, live or from Life's record, never sent again.
@MainActor @Test func anInterruptedAskIsContinuedAndNeverSentAgain() async throws {
    let life = FakeLife()
    let thread = LifeThread(api: life)
    life.asked = { _ in #"{"kind":"error","entry":4,"what":"Interrupted","code":"interrupted"}"# }
    let cut = try #require(thread.ask("Compare the two offers", screen: MainSessionScreen()))
    try await until { thread.entries.first?.phase == .failed }
    let first = try #require(life.askedRequests.withLock { $0.first })
    #expect(thread.entries.first?.isInterrupted == true)
    let failed =
        #"{"id":4,"at":"2026-03-01T10:00:00Z","words":"Compare the two offers","error":"Interrupted","canContinue":true,"handed":[{"kind":"research","running":false}],"refs":[],"reactions":[]}"#
    let ended = try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(failed.utf8))
    thread.adopt([ended])
    #expect(HeyLifeAsks.phase(of: ended) == .entryEnded(entry: 4, line: "Interrupted", canContinue: true))
    #expect(thread.entries.first?.handed?.first?.presentation == .assigned)
    thread.askAgain(cut, screen: MainSessionScreen())
    #expect(thread.entries.map(\.phase) == [.failed])
    life.asked = { _ in reply }
    thread.continueAsk(cut, screen: MainSessionScreen())
    thread.continueAsk(cut, screen: MainSessionScreen())  // A second tap before redraw.
    try await until { thread.entries.last?.phase == .answered }
    let next = try #require(life.askedRequests.withLock { $0.last })
    #expect(first.continues == nil && next.continues == 4 && next.words == "Continue")
    #expect(thread.entries.count == 2)
    let json =
        #"{"id":9,"at":"2026-03-01T10:00:00Z","words":"Look","error":"Life restarted before it finished this.","canContinue":true,"handed":[],"refs":[],"reactions":[]}"#
    let restored = LifeThread(api: life)
    restored.adopt([try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(json.utf8))])
    #expect(restored.entries.first?.isInterrupted == true)
}

@MainActor @Test func aBlockedLimitHidesContinueWithoutAllowingRawRetryUntilRechecked() async throws {
    let life = FakeLife()
    let thread = LifeThread(api: life)
    life.asked = { _ in
        #"{"kind":"error","entry":12,"what":"Codex reached its 5-hour limit until today at 18:00.","code":"blocked"}"#
    }
    let askId = try #require(thread.ask("Check calendar", screen: MainSessionScreen()))
    try await until { thread.entries.first?.phase == .failed }
    #expect(thread.entries.first?.isBlocked == true)
    #expect(thread.entries.first?.isInterrupted == false)
    #expect(thread.entries.first?.canAskAgain == false)
    // Tapping a blocked bubble never replays raw words as a fresh ask.
    thread.askAgain(askId, screen: MainSessionScreen())
    #expect(life.askedRequests.withLock(\.count) == 1)
    // History adopts isBlocked cleanly and unlocks Continue once refreshed with canContinue: true.
    let blockedJson =
        #"{"id":12,"at":"2026-03-01T10:00:00Z","words":"Check calendar","error":"Codex reached its 5-hour limit until today at 18:00.","isBlocked":true,"handed":[],"refs":[],"reactions":[]}"#
    let blockedWire = try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(blockedJson.utf8))
    thread.adopt([blockedWire])
    #expect(thread.entries.first?.isBlocked == true && thread.entries.first?.isInterrupted == false)
    #expect(
        HeyLifeAsks.phase(of: blockedWire)
            == .entryEnded(entry: 12, line: "Codex reached its 5-hour limit until today at 18:00.", canContinue: false))
    let unlockedJson =
        #"{"id":12,"at":"2026-03-01T10:00:00Z","words":"Check calendar","error":"Codex reached its 5-hour limit until today at 18:00. Continue to try again.","canContinue":true,"handed":[],"refs":[],"reactions":[]}"#
    thread.adopt([try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(unlockedJson.utf8))])
    #expect(thread.entries.first?.isBlocked == false && thread.entries.first?.isInterrupted == true)
    #expect(thread.entries.first?.id == askId)
    #expect(thread.entries.first?.failure.contains("Continue to try again") == true)
    thread.adopt([blockedWire])
    #expect(thread.entries.first?.isBlocked == true && thread.entries.first?.canAskAgain == false)
    #expect(life.askedRequests.withLock(\.count) == 1)
}

@MainActor @Test func deletionBeforeIdentityDropsLateReplyAndKeepsUnsentNeighbor() async throws {
    let life = FakeLife()
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "adopt-\(UUID())"))
    let thread = LifeThread(api: life, cache: cache)
    let old = try record(1, words: "Old", answer: "Old reply", at: Date().addingTimeInterval(-7 * 86400))
    let neighbor = try record(2, words: "Keep", answer: "Kept")
    thread.adopt([old, neighbor])
    let (stream, hold) = AsyncStream<Void>.makeStream()
    defer { hold.finish() }
    life.asked = { _ in
        for await _ in stream {}
        return reply
    }
    let file = ThreadFile(id: "file_1", name: "test.txt", type: "text/plain")
    var evicted: [ThreadFile] = []
    thread.evictFile = { evicted.append($0) }
    let id = try #require(thread.ask("Lost", files: [file], screen: MainSessionScreen()))
    try await until { life.askedKeys.withLock { $0.count } == 1 }
    let key = try #require(thread.entries.first { $0.id == id }?.key)
    life.asked = { _ in throw MCPError.offline }
    let waiting = try #require(thread.ask("Unsent", screen: MainSessionScreen()))
    try await until { thread.entries.first { $0.id == waiting }?.phase == .waiting }
    let raw = #"{"items":[],"deleted":[{"id":1},{"id":4,"askKey":"\#(key)"}]}"#
    let page = try ThreadRead.parsed(raw)
    thread.keep(read: raw, at: Date(), deleted: page.deleted)
    thread.adopt(page.entries)
    thread.adopt([old])
    #expect(thread.live[id] == nil && evicted == [file])
    hold.finish()
    await thread.savesWritten()
    let restored = LifeThread(api: life, cache: cache)
    #expect(restored.entries.map(\.words) == ["Keep", "Unsent"])
    await restored.sendWaiting(screen: MainSessionScreen())
    #expect(life.askedKeys.withLock { $0.filter { $0 == key }.count } == 1)
    #expect(thread.latestLandedAnswer == nil)
}

@MainActor @Test func threadSpokenOpeningNeverReplaysTheCaptureAsTyped() throws {
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "adopt-\(UUID())"))
    let thread = LifeThread(api: FakeLife(), cache: cache)
    let json = #"""
        {"id":5,"at":"2026-01-01T10:00:00Z","error":"Not answered","handed":[],"refs":[],"reactions":[],
         "words":"Send the list. Hey Life, check the weather. Send that photo.",
         "spoken":{"opening":"Hey Life, check the weather."}}
        """#
    thread.adopt([try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(json.utf8))])
    let entry = try #require(thread.entries.first)
    #expect(entry.spoken?.opening == "Hey Life, check the weather.")
    #expect(entry.words == "Send the list. Hey Life, check the weather. Send that photo.")
    #expect(entry.phase == .failed)
    thread.askAgain(entry.id, screen: MainSessionScreen())
    #expect(thread.entries.map(\.id) == [entry.id])
}

@MainActor @Test func prePromptRefusalKeepsFailureActionFromLiveErrorAndHistory() async throws {
    let life = FakeLife()
    let thread = LifeThread(api: life)
    life.asked = { _ in
        #"{"kind":"error","entry":15,"what":"DeepSeek covers memory only. Choose an account for Ask Life.","action":"open_agents_settings"}"#
    }
    _ = try #require(thread.ask("Check my day", screen: MainSessionScreen()))
    try await until { thread.entries.first?.phase == .failed }
    #expect(thread.entries.first?.failureAction == .openAgentsSettings)
    #expect(thread.entries.first?.isInterrupted == false)

    let wireJson =
        #"{"id":16,"at":"2026-12-21T22:30:00Z","words":"Hi","error":"Codex isn't available on your computer now.","failureAction":"open_ai_accounts","handed":[],"refs":[],"reactions":[]}"#
    let restored = LifeThread(api: life)
    restored.adopt([try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(wireJson.utf8))])
    #expect(restored.entries.first?.failureAction == .openAIAccounts)
    #expect(restored.entries.first?.isInterrupted == false)
}

/// Regression older-read-after-the-answer: a read that began while Life still worked on his ask can land after its
/// answer. It took the answer off the screen, back to working. The answer stays, across a launch, nothing is left to
/// stop, and the record takes over once a read has the answer too.
@MainActor @Test internal func anAnswerStaysWhenAnOlderReadLandsAfterIt() async throws {
    let life: FakeLife = .init()
    life.asked = { _ in reply }
    let cache: ReadCache = .init(directory: FileManager.default.temporaryDirectory.appending(path: "adopt-\(UUID())"))
    let thread: LifeThread = .init(api: life, cache: cache)
    let id: UUID = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    let key: String = try #require(thread.entries.first?.key)
    try await until { thread.entries.first?.phase == .answered }

    var older: ThreadWireEntry = try wireEntry(4, words: "Hello")
    older.askKey = key
    thread.adopt([older])
    await thread.savesWritten()
    let relaunched: LifeThread = .init(api: life, cache: cache)
    for each in [thread, relaunched] {
        #expect(each.entries.map(\.id) == [id])
        #expect(each.entries.first?.answer == "Done.")
        #expect(!each.canStop && !each.isWorking)
    }

    var whole: ThreadWireEntry = try wireEntry(4, words: "Hello", answer: "Done, as Life kept it.")
    whole.askKey = key
    relaunched.adopt([whole])
    #expect(relaunched.entries.map(\.id) == [id])
    #expect(relaunched.entries.first?.answer == "Done, as Life kept it.")
}

/// The same for an ask that failed, or that he stopped: an older read never brings it back to working.
@MainActor @Test(arguments: [ThreadEntry.Phase.failed, .stopped])
internal func anEndedAskStaysEndedWhenAnOlderReadLandsAfterIt(_ ended: ThreadEntry.Phase) async throws {
    let life: FakeLife = .init()
    life.asked = { _ in
        if ended == .stopped { throw MCPError.streamDropped }
        return #"{"kind":"error","entry":4,"what":"Life couldn't finish."}"#
    }
    let thread: LifeThread = .init(api: life)
    let id: UUID = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    if ended == .stopped {
        try await until { thread.live[id]?.stage == .reconnecting }
        await thread.stop()
    }
    try await until { thread.entries.first?.phase == ended }
    var older: ThreadWireEntry = try wireEntry(4, words: "Hello")
    older.askKey = thread.entries.first?.key
    thread.adopt([older])
    #expect(thread.entries.map(\.id) == [id])
    #expect(thread.entries.first?.phase == ended)
    #expect(!thread.canStop && !thread.isWorking)
}

/// A Stop that never reached Life, while the answer still streams: the next read offers Stop again, for the same ask.
@MainActor @Test internal func aFailedStopCanBeTappedAgainWhileLifeWorks() async throws {
    let life: FakeLife = .init()
    let (stream, hold): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream.makeStream()
    defer { hold.finish() }
    life.asked = { progress in
        progress(Data(#"{"kind":"words","text":"Tuesday."}"#.utf8))
        for await _ in stream { break }
        return reply
    }
    let thread: LifeThread = .init(api: life)
    let id: UUID = try #require(thread.ask("When?", screen: MainSessionScreen()))
    let key: String = try #require(thread.entries.first?.key)
    try await until { thread.live[id]?.words == ["Tuesday."] }
    life.asked = { _ in throw MCPError.timedOut }
    await thread.stop()
    #expect(thread.entries.first?.phase == .sending)

    var running: ThreadWireEntry = try wireEntry(4, words: "When?")
    running.askKey = key
    thread.adopt([running])
    #expect(thread.canStop && thread.isWorking)
    await thread.stop()
    #expect(life.askedKeys.withLock { $0 } == [key, key, key])
}

/// Regression iphone-ask-runs-twice (#4922): cut after Life took it, then refused: Try again made a new key, and Life,
/// which knows a repeat by its key alone, ran the ask again.
@MainActor @Test internal func anAskCutThenRefusedIsTriedAgainUnderItsOwnKey() async throws {
    let life: FakeLife = .init()
    let calls: Mutex<Int> = .init(0)
    life.asked = { _ in
        let call: Int = calls.withLock {
            $0 += 1; return $0
        }
        throw call == 1 ? MCPError.streamDropped : MCPError.notPaired
    }
    let thread: LifeThread = .init(api: life)
    let id: UUID = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    try await until { thread.entries.first?.phase == .failed }
    life.asked = { _ in reply }
    thread.askAgain(id, screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .answered }
    let keys: [String?] = life.askedKeys.withLock { $0 }
    #expect(keys.count == 3 && Set(keys).count == 1)
}

/// Refused with nothing of it ever sent, or settled by Life's own word on it: trying again is a new ask.
@MainActor @Test(arguments: [false, true])
internal func anAskLifeNeverRanOrEndedIsTriedAgainAsANewOne(_ hasEntry: Bool) async throws {
    let life: FakeLife = .init()
    life.asked = { _ in
        guard hasEntry else { throw MCPError.refused("Not now.") }
        return #"{"kind":"error","entry":4,"what":"Life couldn't finish."}"#
    }
    let thread: LifeThread = .init(api: life)
    let id: UUID = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    try await until { thread.entries.first?.phase == .failed }
    life.asked = { _ in reply }
    thread.askAgain(id, screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .answered }
    #expect(Set(life.askedKeys.withLock { $0 }).count == 2)
}

/// Cut, then out of reach: Life may have it, so it is never "waiting", which would let it go while Life carries on.
@MainActor @Test internal func anAskCutThenOfflineIsStoppedNeverLetGo() async throws {
    let life: FakeLife = .init()
    let calls: Mutex<Int> = .init(0)
    life.asked = { _ in
        let call: Int = calls.withLock {
            $0 += 1; return $0
        }
        throw call == 1 ? MCPError.streamDropped : MCPError.offline
    }
    let thread: LifeThread = .init(api: life)
    let id: UUID = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    try await until { thread.live[id]?.stage == .offline }
    thread.drop(waiting: id)
    #expect(thread.entries.first?.phase == .sending && thread.canStop)
    await thread.stop()
    #expect(thread.entries.first?.phase == .stopped)
    #expect(life.askedRequests.withLock { $0.last?.stop } == true)
}

/// The Stop was lost and Life finished: its answer replaces "Stopped", in the same row.
@MainActor @Test internal func anAnswerInLifesRecordReplacesALostStop() async throws {
    let life: FakeLife = .init()
    life.asked = { _ in throw MCPError.streamDropped }
    let thread: LifeThread = .init(api: life)
    let id: UUID = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    try await until { thread.live[id]?.stage == .reconnecting }
    await thread.stop()
    #expect(thread.entries.first?.phase == .stopped)
    var finished: ThreadWireEntry = try record(4, words: "Hello", answer: "Done.")
    finished.askKey = thread.entries.first?.key
    thread.adopt([finished])
    #expect(thread.entries.map(\.id) == [id])
    #expect(thread.entries.first?.phase == .answered && thread.entries.first?.answer == "Done.")
}

/// The app killed while its call was out: the next launch takes the ask up under its key, and offers Stop.
@MainActor @Test internal func anAskOutAsTheAppEndsIsTakenUpAgainNeverWaiting() async throws {
    let life: FakeLife = .init()
    let (stream, hold): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream.makeStream()
    defer { hold.finish() }
    life.asked = { _ in
        for await _ in stream { break }
        return reply
    }
    let cache: ReadCache = .init(
        directory: FileManager.default.temporaryDirectory.appending(path: "adopt-\(UUID())"))
    let first: LifeThread = .init(api: life, cache: cache)
    first.ask("Hello", screen: MainSessionScreen())
    try await until { life.askedKeys.withLock { $0.count } == 1 }
    let second: FakeLife = .init()
    second.asked = { _ in reply }
    let relaunched: LifeThread = .init(api: second, cache: cache)
    #expect(relaunched.entries.first?.phase == .sending && relaunched.canStop)
    await relaunched.sendWaiting(screen: MainSessionScreen())
    #expect(relaunched.entries.first?.phase == .answered)
    #expect(second.askedKeys.withLock { $0 } == life.askedKeys.withLock { $0 })
}

/// A spent question reply key refused with no code takes a new key on Try again; a coded refusal keeps its key.
@MainActor @Test(arguments: [nil, "agent_service_off"])
internal func aSpentQuestionReplyKeyTakesANewKeyOnlyWithoutACode(_ code: String?) async throws {
    let life: FakeLife = .init()
    let calls: Mutex<Int> = .init(0)
    let errorJSON =
        code.map { #"{"kind":"error","what":"Off.","code":"\#($0)"}"# }
        ?? #"{"kind":"error","what":"Already used."}"#
    life.asked = { _ in
        let call: Int = calls.withLock {
            $0 += 1; return $0
        }
        if call == 1 { throw MCPError.streamDropped }
        return errorJSON
    }
    let thread: LifeThread = .init(api: life)
    let firstKey = QuestionReply.key(entry: 4, reply: 0)
    let id: UUID = try #require(thread.ask("Yes", screen: MainSessionScreen(), key: firstKey))
    try await until { thread.entries.first?.phase == .failed }
    life.asked = { _ in reply }
    thread.askAgain(id, screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .answered }
    let keys: [String?] = life.askedKeys.withLock { $0 }
    let expected = code == nil ? QuestionReply.key(entry: 4, reply: 1) : firstKey
    #expect(keys.count == 3 && keys.last == expected)
}

private final class BlockingDirectoryManager: FileManager, @unchecked Sendable {
    private let release: DispatchSemaphore = .init(value: 0)
    private let once: Mutex<Bool> = .init(false)
    let entered: AsyncStream<Void>
    private let onEnter: AsyncStream<Void>.Continuation

    override init() {
        (entered, onEnter) = AsyncStream.makeStream()
        super.init()
    }

    func resume() { release.signal() }

    override func createDirectory(
        at url: URL, withIntermediateDirectories createIntermediates: Bool,
        attributes: [FileAttributeKey: Any]? = nil
    ) throws {
        if once.withLock({ seen in
            defer { seen = true }
            return !seen
        }) {
            onEnter.yield()
            onEnter.finish()
            _ = release.wait(timeout: .now() + 5)
        }
        try super.createDirectory(at: url, withIntermediateDirectories: createIntermediates, attributes: attributes)
    }
}

/// Stopped while waiting for the pre-send save to finish: the ask never leaves, and `mayHaveGone` is restored.
@MainActor @Test internal func anAskStoppedDuringItsInitialSaveNeverLeaves() async throws {
    let life: FakeLife = .init()
    life.asked = { _ in reply }
    let manager = BlockingDirectoryManager()
    let cache: ReadCache = .init(
        directory: FileManager.default.temporaryDirectory.appending(path: "adopt-\(UUID())"),
        files: { manager })
    let thread: LifeThread = .init(api: life, cache: cache)
    let id: UUID = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    for await _ in manager.entered { break }
    try await until { thread.live[id] != nil }
    await thread.stop()
    manager.resume()
    await thread.savesWritten()
    try await until { thread.entries.first?.phase == .stopped }
    #expect(life.askedRequests.withLock { $0.filter { $0.stop != true }.count } == 0)
    #expect(thread.entries.first?.mayHaveGone == nil)
    #expect(thread.live[id] == nil)
}

/// `agent_service_unreachable` with no entry can follow a broken stream mid-ask, so Life may still have the ask.
@MainActor @Test(arguments: [MCPError.offline, .notPaired])
internal func anAgentServiceUnreachableErrorWithNoEntryKeepsMayHaveGone(_ next: MCPError) async throws {
    let life: FakeLife = .init()
    let calls: Mutex<Int> = .init(0)
    life.asked = { _ in
        let call: Int = calls.withLock {
            $0 += 1; return $0
        }
        if call == 1 { return #"{"kind":"error","what":"Stream broke.","code":"agent_service_unreachable"}"# }
        throw next
    }
    let thread: LifeThread = .init(api: life)
    let id: UUID = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    if case .offline = next {
        try await until { thread.live[id]?.stage == .offline }
        #expect(thread.entries.first?.phase == .sending && thread.canStop)
    } else {
        try await until { thread.entries.first?.phase == .failed }
        life.asked = { _ in reply }
        thread.askAgain(id, screen: MainSessionScreen())
        try await until { thread.entries.first?.phase == .answered }
        let keys: [String?] = life.askedKeys.withLock { $0 }
        #expect(keys.count == 3 && Set(keys).count == 1)
    }
}

/// When Life's record already shows the ask ended in an error, the first Try again uses a new key instead of replaying it.
@MainActor @Test internal func anErrorInLifesRecordLetsTryAgainUseANewKey() async throws {
    let life: FakeLife = .init()
    let calls: Mutex<Int> = .init(0)
    life.asked = { _ in
        let call: Int = calls.withLock {
            $0 += 1; return $0
        }
        throw call == 1 ? MCPError.streamDropped : MCPError.notPaired
    }
    let thread: LifeThread = .init(api: life)
    let id: UUID = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    try await until { thread.entries.first?.phase == .failed }
    let firstKey = try #require(thread.entries.first?.key)
    let json =
        #"{"id":4,"at":"2026-03-01T10:00:00Z","words":"Hello","askKey":"\#(firstKey)","error":"Life failed.","handed":[],"refs":[],"reactions":[]}"#
    thread.adopt([try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(json.utf8))])
    life.asked = { _ in reply }
    thread.askAgain(id, screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .answered }
    let keys: [String?] = life.askedKeys.withLock { $0 }
    #expect(keys.count == 3 && keys[2] != firstKey)
}

/// A picture an agent made is a file of its entry while it streams and once settled, and his deletion drops its copy.
@MainActor @Test func madePictureIsHeldWhileItStreamsAndDroppedOnDeletion() async throws {
    let ref = "life:file:file_" + String(repeating: "a", count: 64) + "#1536x1024"
    let picture = try #require(ThreadFile.madePicture(ref))
    #expect(picture.id.count == 69 && ThreadFile.pictureSize(ref)?.width == 1536)
    #expect(ThreadFile.pictureSize("file:whatsapp:1") == nil)
    #expect(ThreadFile.madePicture("person:ana") == nil && ThreadFile.madePicture("file:whatsapp:1") == nil)
    let life = FakeLife()
    let (stream, hold) = AsyncStream<Void>.makeStream()
    defer { hold.finish() }
    life.asked = { progress in
        progress(Data(#"{"kind":"block","type":"pictures","block":["\#(ref)"]}"#.utf8))
        for await _ in stream { break }
        return reply
    }
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "adopt-\(UUID())"))
    let thread = LifeThread(api: life, cache: cache)
    var evicted: [ThreadFile] = []
    thread.evictFile = { evicted.append($0) }
    thread.ask("A kite", screen: MainSessionScreen())
    try await until { thread.holdsFile(picture) }

    let settled = try record(7, words: "A boat", answer: "```life:pictures\n[\"\(ref)\"]\n```")
    let other = LifeThread(
        api: FakeLife(),
        cache: ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "adopt-\(UUID())")))
    other.evictFile = { evicted.append($0) }
    other.adopt([settled])
    #expect(other.holdsFile(picture) && other.shownFileIDs == [picture.id])
    let raw = #"{"items":[],"deleted":[{"id":7}]}"#
    other.keep(read: raw, at: Date(), deleted: try ThreadRead.parsed(raw).deleted)
    #expect(evicted == [picture] && !other.holdsFile(picture) && other.shownFileIDs.isEmpty)
}
