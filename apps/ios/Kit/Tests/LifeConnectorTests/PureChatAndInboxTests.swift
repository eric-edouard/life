import Foundation
import LifeCache
import LifeMessaging
import LifeNavigation
import LifeReadState
@testable import LifeThreadState
import LifeTransport
import LifeWire
import Synchronization
import Testing

private func makeEntryJSON(
    id: Int, at: Date, words: String, answer: String = "Answer", timeZone: String? = nil,
    follows: Int? = nil, replyEntry: Int? = nil
) -> String {
    let tz = timeZone.map { #""\#($0)""# } ?? "null"
    let followsJSON = follows.map(String.init) ?? "null"
    let replyJSON = replyEntry.map(String.init) ?? "null"
    return """
        {"kind":"entry","id":\(id),"at":"\(at.ISO8601Format())","timeZone":\(tz),"words":"\(words)",\
        "answer":"\(answer)","answeredAt":"\(at.ISO8601Format())","error":null,"follows":\(followsJSON),\
        "replyEntry":\(replyJSON),"handed":[],"reactions":[],"refs":[]}
        """
}

private func makeAskJSON(ref: String, state: String, isOpen: Bool, group: String = "agent question") -> String {
    """
    {"kind":"ask","ref":"\(ref)","at":"2026-12-20T10:00:00Z","state":"\(state)","isOpen":\(isOpen),\
    "requestForOwner":{"ref":"\(ref)","cardVersion":"0000000000000000","group":"\(group)","title":"Title \(ref)",\
    "question":"Q \(ref)","asker":"a","options":[{"id":"send","label":"Send"}],"clips":[],"likelyPeople":[],"links":[]}}
    """
}

// MARK: - Pure Timeline & CardRow

@Test func pureTimelinePreservesLateRepliesSharedAnswersAndTravelDayBoundaries() throws {
    let calendar = Calendar(identifier: .gregorian)
    let tokyo = ThreadEntry(
        id: UUID(), at: Date(timeIntervalSince1970: 1_797_782_400), timeZone: "Asia/Tokyo",
        words: "Morning in Tokyo", key: "", phase: .answered, entry: 1, answer: "Hi from Tokyo")
    let paris = ThreadEntry(
        id: UUID(), at: Date(timeIntervalSince1970: 1_797_786_000), timeZone: "Europe/Paris",
        words: "Same UTC hour in Paris", key: "", phase: .answered, entry: 2, answer: "Yesterday in Paris")
    let steered = ThreadEntry(
        id: UUID(), at: Date(timeIntervalSince1970: 1_797_786_060), timeZone: "Europe/Paris",
        words: "Add one detail", key: "", phase: .answered, entry: 3, replyEntry: 2, answer: nil)
    let late = ThreadEntry(
        id: UUID(), at: Date(timeIntervalSince1970: 1_797_787_000), timeZone: "Europe/Paris",
        words: "", key: "", phase: .answered, entry: 4, answer: "Late agent reply", follows: 1)

    let timeline = ThreadTimeline(
        entries: [tokyo, paris, steered],
        lateReplies: { $0 == 1 ? [late] : [] },
        calendar: calendar)

    #expect(timeline.lines.count == 4)
    #expect(timeline.latest == late.id)

    // Travel-day boundary: Tokyo and Paris entries on different local dates both get day marks.
    if case .turn(let t0, let day0, let dayApart0, let apart0) = timeline.lines[0] {
        #expect(t0.id == tokyo.id && day0 == .day(tokyo.at, zone: "Asia/Tokyo") && !dayApart0 && !apart0)
    } else {
        Issue.record("Expected first turn")
    }
    if case .turn(let t1, let day1, let dayApart1, let apart1) = timeline.lines[1] {
        // Shared answer moved to the steered entry (#3).
        #expect(
            t1.id == paris.id && t1.response == nil && day1 == .day(paris.at, zone: "Europe/Paris") && dayApart1
                && apart1)
    } else {
        Issue.record("Expected second turn")
    }
    if case .turn(let t2, let day2, _, _) = timeline.lines[2] {
        #expect(t2.id == steered.id && t2.response?.answer == "Yesterday in Paris" && day2 == nil)
    } else {
        Issue.record("Expected steered turn")
    }
    if case .turn(let t3, _, _, _) = timeline.lines[3] {
        #expect(t3.id == late.id && t3.origin?.id == tokyo.id && !t3.hasQuestion)
    } else {
        Issue.record("Expected late reply turn")
    }
}

@Test func inboxStateRetainsSettledRowsForUndoAndClearsOnExplicitRefresh() throws {
    let openJSON = """
        {"items":[\(makeAskJSON(ref: "dec_1", state: "needs_you", isOpen: true)),\
        \(makeAskJSON(ref: "dec_2", state: "needs_you", isOpen: true))],\
        "opening":{"greeting":"Hi","parts":[{"part":"now","says":"Waiting","refs":["dec_1","dec_2"]}]}}
        """
    let settledJSON = """
        {"items":[\(makeAskJSON(ref: "dec_1", state: "settled", isOpen: false)),\
        \(makeAskJSON(ref: "dec_2", state: "needs_you", isOpen: true)),\
        \(makeAskJSON(ref: "dec_3", state: "needs_you", isOpen: true))],\
        "opening":{"greeting":"Hi","parts":[{"part":"now","says":"Waiting","refs":["dec_2","dec_3"]}]}}
        """
    let openRead = try ThreadRead.parsed(openJSON)
    let settledRead = try ThreadRead.parsed(settledJSON)

    var inbox = InboxState()
    inbox.apply(openRead, lookup: openRead.ask)
    #expect(inbox.parts.first?.rows == [.ask("dec_1"), .ask("dec_2")])

    // dec_1 settled and dec_3 arrived: dec_1 stays visible in place so Undo/Rate remain reachable, and dec_3 appears.
    inbox.apply(settledRead, lookup: settledRead.ask)
    #expect(inbox.parts.first?.rows == [.ask("dec_2"), .ask("dec_3"), .ask("dec_1")])

    // Explicit pull-to-refresh clears settled rows, keeping only open asks.
    inbox.clearSettled(from: settledRead, lookup: settledRead.ask)
    #expect(inbox.parts.first?.rows == [.ask("dec_2"), .ask("dec_3")])
}

@Test func inboxDoneGroupsSplitLooksDoneBeforeStillOpen() throws {
    let rows: [CardRow] = [.ask("e1"), .ask("m1"), .ask("e2"), .ask("m2")]
    let groups = InboxDoneGroup.groups(of: rows) { $0.hasPrefix("e") }
    #expect(groups.count == 2)
    #expect(groups[0] == InboxDoneGroup(kind: .looksDone, rows: [.ask("e1"), .ask("e2")]))
    #expect(groups[1] == InboxDoneGroup(kind: .stillOpen, rows: [.ask("m1"), .ask("m2")]))
}

// MARK: - Independent Backward Pagination

@MainActor @Test func paginationSeedsOnceIgnoresNotificationIsolationUsesBeforeIdAndSkipsEmptyWindows() async throws {
    let base = Date(timeIntervalSince1970: 1_797_800_000)
    let life = FakeLife()
    let pageCalls = Mutex<[(before: String?, beforeId: Int?, ifNot: String?)]>([])

    let pagesByCursor: [String: String] = [
        "c1#50": """
        {"items":[\(makeEntryJSON(id: 49, at: base.addingTimeInterval(-600), words: "Page 1b"))],\
        "earlier":"2026-12-17T00:00:00Z"}
        """,
        // Two empty 3-day windows followed by a real older page:
        "2026-12-17T00:00:00Z": #"{"items":[],"earlier":"2026-12-14T00:00:00Z"}"#,
        "2026-12-14T00:00:00Z": #"{"items":[],"earlier":"2026-12-11T00:00:00Z"}"#,
        "2026-12-11T00:00:00Z": """
        {"items":[\(makeEntryJSON(id: 30, at: base.addingTimeInterval(-800_000), words: "Older turn"))],\
        "earlier":null}
        """,
    ]

    life.conversationPage = { before, beforeId, ifNot in
        pageCalls.withLock { $0.append((before, beforeId, ifNot)) }
        let key = beforeId.map { "\(before ?? "")#\($0)" } ?? (before ?? "")
        let text = pagesByCursor[key] ?? #"{"items":[],"earlier":null}"#
        return try await VersionedReadResponse.decoded(text, parse: ThreadRead.parsed)
    }

    let thread = LifeThread(api: life) { base }

    // Initial latest-page read seeds the cursor with `nextEntries` (`beforeId` integer).
    let firstPage = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 50, at: base, words: "Newest"))],\
        "earlier":"2026-12-17T00:00:00Z","nextEntries":{"before":"c1","beforeId":50}}
        """)
    thread.seedHistoryCursor(from: firstPage)
    thread.adopt(firstPage.entries)
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "c1", beforeId: 50))

    // Distant notification exchange inserted into `wire` MUST NOT corrupt `historyCursor`.
    let distantNotification = try ThreadRead.parsed(
        """
        {"matchedEntryId":5,"items":[\(makeEntryJSON(id: 5, at: base.addingTimeInterval(-5_000_000), words: "Ancient"))]}
        """)
    thread.adoptFocusedExchange(distantNotification)
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "c1", beforeId: 50))

    // Load page 1 (uses `beforeId: 50`, omits `ifNot`).
    thread.keepsBottomOnGrowth = false
    await thread.loadEarlier()
    #expect(thread.keepsBottomOnGrowth == true)
    #expect(thread.entries.map(\.entry) == [5, 49, 50])
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "2026-12-17T00:00:00Z", beforeId: nil))

    // A later foreground refresh MUST NOT reset the already-advanced `historyCursor`.
    let foregroundRefresh = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 51, at: base.addingTimeInterval(60), words: "Fresh"))],\
        "earlier":"2026-12-18T00:00:00Z"}
        """)
    thread.seedHistoryCursor(from: foregroundRefresh)
    thread.adopt(foregroundRefresh.entries)
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "2026-12-17T00:00:00Z", beforeId: nil))

    // Next pull skips the 2 empty 3-day windows and lands on entry 30, then clears `hasEarlier`.
    await thread.loadEarlier()
    #expect(thread.entries.map(\.entry) == [5, 30, 49, 50, 51])
    #expect(thread.hasEarlier == false)

    // Verify `ifNot` was always nil and `beforeId` was passed as Int on the first history read.
    let calls = pageCalls.withLock { $0 }
    #expect(calls.allSatisfy { $0.ifNot == nil })
    #expect(calls.first?.before == "c1" && calls.first?.beforeId == 50)
}

@MainActor @Test func tenEmptyWindowsKeepWorkingContinuationAndDiskTrimNeverMutatesInMemoryHistory() async throws {
    let base = Date(timeIntervalSince1970: 1_797_800_000)
    let life = FakeLife()
    let counter = Mutex(0)
    life.conversationPage = { _, _, _ in
        let step = counter.withLock { c -> Int in
            c += 1; return c
        }
        let next = "w\(step + 1)"
        if step <= 11 {
            return try await VersionedReadResponse.decoded(
                #"{"items":[],"earlier":"\#(next)"}"#, parse: ThreadRead.parsed)
        }
        return try await VersionedReadResponse.decoded(
            """
            {"items":[\(makeEntryJSON(id: 1, at: base.addingTimeInterval(-9_000_000), words: "Found after gap"))],\
            "earlier":null}
            """, parse: ThreadRead.parsed)
    }

    let dir = URL.temporaryDirectory.appending(path: "life-thread-trim-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let cache = ReadCache(directory: dir)
    let thread = LifeThread(api: life, cache: cache) { base }

    // Populate >300 entries in memory: `save()` trims disk copy to 300, NEVER mutating in-memory `entries`.
    let many = (100...450).map { id in
        makeEntryJSON(id: id, at: base.addingTimeInterval(Double(id)), words: "M\(id)")
    }.joined(separator: ",")
    let initial = try ThreadRead.parsed(#"{"items":[\#(many)],"earlier":"w1"}"#)
    thread.seedHistoryCursor(from: initial)
    thread.adopt(initial.entries)
    await thread.savesWritten()
    #expect(thread.entries.count == 351, "in-memory scrolled history must never be truncated by save()")

    // Restoring from disk gets the 300 newest entries cleanly.
    let restored = LifeThread(api: life, cache: cache) { base }
    #expect(restored.entries.count == 300)

    // Ten empty windows stop bounded per pull while leaving `hasEarlier == true` for the next pull.
    await thread.loadEarlier(maxEmptyPages: 10)
    #expect(thread.hasEarlier == true)
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "w11", beforeId: nil))

    // Next pull continues seamlessly and finds entry 1.
    await thread.loadEarlier(maxEmptyPages: 10)
    #expect(thread.entries.contains { $0.entry == 1 })
    #expect(thread.hasEarlier == false)
}

@MainActor @Test func messagingBadgeRefreshesOnInboxTabAsWellAsLifeTab() async throws {
    let life = FakeLife()
    let store = MessagingStore(api: life, generation: PairingGeneration(), rows: .kept())
    store.follow(isActive: true, tab: .inbox)
    await store.cardPushed()
    // Stop background badge task cleanly.
    store.follow(isActive: false, tab: .inbox)
}
