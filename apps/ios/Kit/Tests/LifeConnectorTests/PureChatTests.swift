import Foundation
import Glance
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

@Test func pureTimelinePreservesLateRepliesAnswersAndTravelDayBoundaries() throws {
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
        lateReplies: [late],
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
        #expect(
            t1.id == paris.id && t1.entry.answer == "Yesterday in Paris" && day1 == .day(paris.at, zone: "Europe/Paris")
                && dayApart1
                && apart1)
    } else {
        Issue.record("Expected second turn")
    }
    if case .turn(let t2, let day2, _, _) = timeline.lines[2] {
        #expect(t2.id == steered.id && t2.entry.answer == nil && day2 == nil)
    } else {
        Issue.record("Expected steered turn")
    }
    if case .turn(let t3, _, _, _) = timeline.lines[3] {
        #expect(t3.id == late.id && t3.origin?.id == tokyo.id && !t3.hasQuestion)
    } else {
        Issue.record("Expected late reply turn")
    }
}

@Test func aNoticeWithNoWordsOfHisHasNoQuestion() {
    func turn(words: String, files: [ThreadFile]? = nil) -> ThreadTimeline.Turn? {
        let entry = ThreadEntry(
            id: UUID(), at: Date(timeIntervalSince1970: 1_797_782_400), words: words, files: files, key: "",
            phase: .answered, entry: 1, answer: "Life couldn’t finish “Call the lawyer”.")
        let lines = ThreadTimeline(entries: [entry], lateReplies: [], calendar: .current).lines
        guard case .turn(let turn, _, _, _)? = lines.first else { return nil }
        return turn
    }
    let photo = ThreadFile(id: "file_1", name: "photo.jpg", type: "image/jpeg")
    #expect(turn(words: "")?.hasQuestion == false)
    #expect(turn(words: "Call them")?.hasQuestion == true)
    #expect(turn(words: "", files: [photo])?.hasQuestion == true)
}

@MainActor @Test func pendingSpokenWakeAppearsAsTimelineLine() throws {
    let t0 = Date(timeIntervalSince1970: 1_797_800_000)
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { t0 })
    let calendar = Calendar(identifier: .gregorian)
    #expect(thread.timeline(calendar: calendar).lines.isEmpty)

    thread.noteSpokenWake(start: t0, end: t0)
    let wakeID = try #require(thread.heyLifeBeforeEntry?.id)
    #expect(thread.timeline(calendar: calendar).lines == [.spokenWake(wakeID)])

    // An end only the phone knows stays drawn, with its reason, in the same place.
    thread.endSpokenWake(.wakeRefused, wakeStart: t0)
    #expect(thread.timeline(calendar: calendar).lines == [.spokenWake(wakeID)])
    #expect(thread.heyLifeBubble?.phase == .ended(.wakeRefused))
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

    // Load page 1 (uses `beforeId: 50`, omits `ifNot`). `adoptEarlier` leaves `keepsBottomOnGrowth` to ThreadScrollState (#4580).
    thread.keepsBottomOnGrowth = false
    await thread.loadEarlier()
    #expect(thread.keepsBottomOnGrowth == false)
    #expect(thread.entries.map(\.entry) == [5, 49, 50])
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "2026-12-17T00:00:00Z", beforeId: nil))

    // A later overlapping foreground refresh MUST NOT reset the already-advanced `historyCursor`.
    let foregroundRefresh = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 50, at: base, words: "Newest")),\
        \(makeEntryJSON(id: 51, at: base.addingTimeInterval(60), words: "Fresh"))],\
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

@MainActor @Test func cachedCursorIsSupersededByLiveReadAndMultiDayGapReseedsCursor() async throws {
    let base = Date(timeIntervalSince1970: 1_797_800_000)
    let life = FakeLife()
    life.conversationPage = { _, _, _ in
        try await VersionedReadResponse.decoded(
            """
            {"items":[\(makeEntryJSON(id: 19, at: base.addingTimeInterval(-300_000), words: "Older"))],\
            "earlier":"2026-12-12T00:00:00Z"}
            """, parse: ThreadRead.parsed)
    }

    let thread = LifeThread(api: life) { base }

    // Week-old cached page seeds an initial fallback cursor without locking out the first live read.
    let staleCache = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 10, at: base.addingTimeInterval(-700_000), words: "Last week"))],\
        "earlier":"2026-12-10T00:00:00Z"}
        """)
    thread.seedCachedHistoryCursor(from: staleCache)
    thread.adopt(staleCache.entries)
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "2026-12-10T00:00:00Z", beforeId: nil))

    // Today's fresh 3-day read supersedes the stale cached cursor so intervening days are never skipped.
    let todayRead = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 20, at: base, words: "Today"))],\
        "earlier":"2026-12-17T00:00:00Z"}
        """)
    thread.seedHistoryCursor(from: todayRead)
    thread.adopt(todayRead.entries)
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "2026-12-17T00:00:00Z", beforeId: nil))

    // Scroll back advances the cursor.
    await thread.loadEarlier()
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "2026-12-12T00:00:00Z", beforeId: nil))

    // Returning a week later with a disjoint 3-day window breaks continuity and re-seeds from the fresh window.
    let nextWeekRead = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 99, at: base.addingTimeInterval(700_000), words: "Next week"))],\
        "earlier":"2026-12-24T00:00:00Z"}
        """)
    thread.seedHistoryCursor(from: nextWeekRead)
    thread.adopt(nextWeekRead.entries)
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "2026-12-24T00:00:00Z", beforeId: nil))
}

@MainActor @Test func notificationExchangeBeforeFreshReadDoesNotMaskMultiDayGapAndStalePageResponseIsDiscarded()
    async throws
{
    let base = Date(timeIntervalSince1970: 1_797_800_000)
    let life = FakeLife()
    let started = AsyncStream<Void>.makeStream()
    let gate = AsyncStream<Void>.makeStream()
    let calls = Mutex(0)

    life.conversationPage = { _, _, _ in
        let n = calls.withLock { c -> Int in
            c += 1; return c
        }
        if n == 1 {
            return try await VersionedReadResponse.decoded(
                """
                {"items":[\(makeEntryJSON(id: 9, at: base.addingTimeInterval(-300_000), words: "Week ago older"))],\
                "earlier":"2026-12-10T00:00:00Z"}
                """, parse: ThreadRead.parsed)
        }
        started.continuation.yield()
        for await _ in gate.stream { break }
        return try await VersionedReadResponse.decoded(
            """
            {"items":[\(makeEntryJSON(id: 8, at: base.addingTimeInterval(-400_000), words: "Stale old page"))],\
            "earlier":"2026-12-07T00:00:00Z"}
            """, parse: ThreadRead.parsed)
    }

    let thread = LifeThread(api: life) { base }
    let lastWeek = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 10, at: base.addingTimeInterval(-200_000), words: "Last week"))],\
        "earlier":"2026-12-13T00:00:00Z"}
        """)
    thread.seedHistoryCursor(from: lastWeek)
    thread.adopt(lastWeek.entries)

    // Scroll back once so `hasAdvancedHistoryCursor == true` and cursor points to 2026-12-10.
    await thread.loadEarlier()
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "2026-12-10T00:00:00Z", beforeId: nil))

    // Start a second older-page fetch that stays in flight while a week passes and a notification arrives.
    let staleLoad = Task { await thread.loadEarlier() }
    for await _ in started.stream { break }

    // Notification tap merges today's entry 99 into `wire` BEFORE the latest-page refresh arrives.
    let notification = try ThreadRead.parsed(
        """
        {"matchedEntryId":99,\
        "items":[\(makeEntryJSON(id: 99, at: base.addingTimeInterval(700_000), words: "Notified today"))]}
        """)
    thread.adoptFocusedExchange(notification)

    // Latest-page refresh returns entry 99 + fresh cursor 2026-12-24: isolated notification 99 MUST NOT satisfy
    // continuity with contiguous history {9, 10}, so cursor reseeds cleanly to 2026-12-24.
    let todayRead = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 99, at: base.addingTimeInterval(700_000), words: "Notified today"))],\
        "earlier":"2026-12-24T00:00:00Z"}
        """)
    thread.seedHistoryCursor(from: todayRead)
    thread.adopt(todayRead.entries)
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "2026-12-24T00:00:00Z", beforeId: nil))

    // Now the stale older-page response finishes: it MUST be discarded without adopting entry 8 or overwriting cursor.
    gate.continuation.yield()
    await staleLoad.value
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "2026-12-24T00:00:00Z", beforeId: nil))
    #expect(!thread.entries.contains { $0.entry == 8 })
}

@MainActor @Test func identicalCursorRefreshDuringFirstLoadEarlierPreservesInFlightResponse() async throws {
    let base = Date(timeIntervalSince1970: 1_797_800_000)
    let life = FakeLife()
    let started = AsyncStream<Void>.makeStream()
    let gate = AsyncStream<Void>.makeStream()

    life.conversationPage = { _, _, _ in
        started.continuation.yield()
        for await _ in gate.stream { break }
        return try await VersionedReadResponse.decoded(
            """
            {"items":[\(makeEntryJSON(id: 9, at: base.addingTimeInterval(-300_000), words: "Earlier turn"))],\
            "earlier":"2026-12-14T00:00:00Z"}
            """, parse: ThreadRead.parsed)
    }

    let thread = LifeThread(api: life) { base }
    let cached = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 10, at: base, words: "Short cached"))],\
        "earlier":"2026-12-17T00:00:00Z"}
        """)
    thread.seedCachedHistoryCursor(from: cached)
    thread.adopt(cached.entries)

    // First older-page request begins while top sentinel is visible on a short cached conversation.
    let load = Task { await thread.loadEarlier() }
    for await _ in started.stream { break }

    // Live launch refresh arrives with the exact same cursor ("2026-12-17T00:00:00Z"):
    // it must NOT bump the cursor generation or discard the valid in-flight response.
    let liveSameCursor = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 10, at: base, words: "Short cached"))],\
        "earlier":"2026-12-17T00:00:00Z"}
        """)
    thread.seedHistoryCursor(from: liveSameCursor)
    thread.adopt(liveSameCursor.entries)

    gate.continuation.yield()
    await load.value
    #expect(thread.entries.map(\.entry) == [9, 10])
    #expect(thread.historyCursor == LifeThread.HistoryCursor(before: "2026-12-14T00:00:00Z", beforeId: nil))
}

@MainActor @Test func draftEditAndMatterHoldSurviveTabSwitchesAndReleaseOnlyOnDismissal() async throws {
    enum TestPage: TabbedPage {
        case ask(UUID, ref: String)
        var modalNavigation: ModalNavigation? { nil }
        var tab: AppTab? { nil }
        var isPushed: Bool { true }
        var isFieldPage: Bool { true }
        var askID: UUID? { if case .ask(let id, _) = self { id } else { nil } }
        var ref: String? { if case .ask(_, let ref) = self { ref } else { nil } }
        var hidesTabs: Bool { false }
    }

    let pages = TabbedPages<TestPage> { _ in /* no-op */ }
    let cards = ThreadRequests(cache: nil)
    let holdEvents = Mutex<[(matter: String, isHis: Bool)]>([])
    let holdSignal = AsyncStream<(String, Bool)>.makeStream()
    cards.holdMatter = { matter, isHis in
        holdEvents.withLock { $0.append((matter, isHis)) }
        holdSignal.continuation.yield((matter, isHis))
        return true
    }

    let openJSON = """
        {"items":[\(makeAskJSON(ref: "dec_draft", state: "needs_you", isOpen: true)),\
        \(makeAskJSON(ref: "dec_other", state: "needs_you", isOpen: true))]}
        """
    let read = try ThreadRead.parsed(openJSON)
    cards.read.apply(.succeeded(read, Date(timeIntervalSince1970: 1_797_800_000)))

    let draftAskID = UUID()
    pages.open(.ask(draftAskID, ref: "dec_draft"))
    cards.registerOpenedAsk(id: draftAskID)
    cards.changeOpenedAsk(id: draftAskID, .open("dec_draft"))

    cards.beginDraftEdit(
        DraftEdit(ref: "dec_draft", title: "Draft", matter: "mat_1", kind: .byHand(original: ["Original"])))
    cards.setDraftEditWords("Edited text")

    // Wait for Matter hold acquisition.
    var holds = holdSignal.stream.makeAsyncIterator()
    let acquired = await holds.next()
    #expect(acquired?.0 == "mat_1" && acquired?.1 == true)

    func reconcile() {
        let mountedIDs = Set(pages.fieldPages.compactMap(\.what.askID))
        let mountedRefs = Set(pages.fieldPages.compactMap(\.what.ref))
        cards.reconcileMountedAskPages(mountedIDs: mountedIDs, mountedRefs: mountedRefs)
    }

    // Push and pop another Ask over it, switch to Messaging and come back: the draft edit, its words, the opened ask
    // and the Matter hold all stay intact.
    let otherAskID = UUID()
    pages.open(.ask(otherAskID, ref: "dec_other"))
    reconcile()
    pages.lifePath.removeLast()
    reconcile()
    pages.selectedTab = .messaging
    reconcile()
    pages.selectedTab = .life
    reconcile()

    #expect(cards.draftEdit()?.ref == "dec_draft")
    #expect(cards.draftEditWords() == "Edited text")
    #expect(cards.openedAsk(for: draftAskID) == "dec_draft")
    #expect(holdEvents.withLock { $0.count } == 1)

    // Actually dismissing the Ask cancels the draft edit, closes the opened ask, and releases the Matter hold.
    pages.closeOverlays()
    reconcile()

    let released = await holds.next()
    #expect(released?.0 == "mat_1" && released?.1 == false)
    #expect(cards.draftEdit() == nil)
    #expect(cards.openedAsk(for: draftAskID) == nil)
}

@MainActor @Test func concurrentBottomArrivalDuringInFlightLoadEarlierDisablesBottomAnchorUntilPrepend() async throws {
    let base = Date(timeIntervalSince1970: 1_797_800_000)
    let life = FakeLife()
    let started = AsyncStream<Void>.makeStream()
    let gate = AsyncStream<Void>.makeStream()

    life.conversationPage = { _, _, _ in
        started.continuation.yield()
        for await _ in gate.stream { break }
        return try await VersionedReadResponse.decoded(
            """
            {"items":[\(makeEntryJSON(id: 1, at: base.addingTimeInterval(-600), words: "Prepended"))],\
            "earlier":null}
            """, parse: ThreadRead.parsed)
    }

    let thread = LifeThread(api: life) { base }
    let initial = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 2, at: base, words: "Visible"))],\
        "earlier":"2026-12-17T00:00:00Z"}
        """)
    thread.seedHistoryCursor(from: initial)
    thread.adopt(initial.entries)

    // Reader scrolled up to history: ThreadScrollState holds `.reading` (`isAtBottom = false`, `keepsBottomOnGrowth = false`).
    thread.isAtBottom = false
    thread.keepsBottomOnGrowth = false

    let loadTask = Task { await thread.loadEarlier() }
    for await _ in started.stream { break }
    #expect(thread.isLoadingEarlier == true)

    // While pagination waits on the network, a background entry arrives at the bottom: `adopt` must neither
    // re-enable bottom anchoring nor emit a scroll jump that would shift the scrolled-up reader's viewport.
    let newer = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 2, at: base, words: "Visible")),\
        \(makeEntryJSON(id: 3, at: base.addingTimeInterval(60), words: "Background arrival"))]}
        """)
    thread.adopt(newer.entries)
    #expect(thread.keepsBottomOnGrowth == false)
    #expect(thread.scroll.jump == nil)

    // Now release the network response: `adoptEarlier` prepends entry 1 without clobbering `keepsBottomOnGrowth`.
    gate.continuation.yield()
    await loadTask.value
    #expect(thread.isLoadingEarlier == false)
    #expect(thread.keepsBottomOnGrowth == false)
    #expect(thread.scroll.jump == nil)
    #expect(thread.entries.map(\.entry) == [1, 2, 3])
}

@MainActor @Test func messagingBadgeRefreshesOnLifeTab() async throws {
    let life = FakeLife()
    let store = MessagingStore(api: life, generation: PairingGeneration(), rows: .kept())
    store.follow(.active, tab: .life)
    await store.cardPushed()
    // Stop background badge task cleanly.
    store.follow(.offScreen, tab: .life)
}

// MARK: - Late replies to an old ask

@MainActor private func answersDrawn(_ thread: LifeThread) -> [String?] {
    thread.timeline(calendar: .current).lines.map { line in
        guard case .turn(let turn, _, _, _) = line else { return nil }
        return turn.entry.answer
    }
}

/// Regression late-reply-without-its-ask: an agent's daily report answers an ask days older than the page read at a cold
/// start, and was left out of the thread with no error.
@MainActor @Test func aLateReplyIsDrawnWhenItsAskIsNotLoaded() async throws {
    let base = Date(timeIntervalSince1970: 1_797_800_000)
    let life = FakeLife()
    let pages = [
        // A page of late replies alone is something to draw: paging stops on it.
        "p1": """
        {"items":[\(makeEntryJSON(id: 40, at: base.addingTimeInterval(-300_000), words: "", answer: "Report 1", follows: 5))],\
        "earlier":"p2"}
        """,
        "p2": """
        {"items":[\(makeEntryJSON(id: 5, at: base.addingTimeInterval(-600_000), words: "Report daily", answer: "I will."))],\
        "earlier":null}
        """,
    ]
    life.conversationPage = { before, _, _ in
        try await VersionedReadResponse.decoded(pages[before ?? ""] ?? #"{"items":[]}"#, parse: ThreadRead.parsed)
    }
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "late-\(UUID())"))
    let thread = LifeThread(api: life, cache: cache) { base }
    let first = try ThreadRead.parsed(
        """
        {"items":[\(makeEntryJSON(id: 90, at: base.addingTimeInterval(-60), words: "Hello", answer: "Hi.")),\
        \(makeEntryJSON(id: 91, at: base, words: "", answer: "Report 2", follows: 5))],"earlier":"p1"}
        """)
    thread.seedHistoryCursor(from: first)
    thread.adopt(first.entries)
    #expect(answersDrawn(thread) == ["Hi.", "Report 2"])
    let report = try #require(thread.timeline(calendar: .current).latest)
    #expect(thread.entry(id: report)?.answer == "Report 2")

    await thread.loadEarlier()
    #expect(answersDrawn(thread) == ["Report 1", "Hi.", "Report 2"])
    #expect(thread.hasEarlier)
    await thread.loadEarlier()
    #expect(answersDrawn(thread) == ["I will.", "Report 1", "Hi.", "Report 2"])
    guard case .turn(let turn, _, _, _)? = thread.timeline(calendar: .current).lines.last else {
        Issue.record("Expected the report")
        return
    }
    #expect(turn.origin?.entry == 5 && !turn.hasQuestion)
}

/// Regression late-reply-after-restart: the phone keeps its newest 300 entries, so a busy week drops the ask and keeps the
/// reports that answer it.
@MainActor @Test func aKeptLateReplyIsDrawnOnceItsAskLeftTheCache() async throws {
    let base = Date(timeIntervalSince1970: 1_797_800_000)
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "late-\(UUID())"))
    let items =
        [makeEntryJSON(id: 1, at: base, words: "Report daily", answer: "I will.")]
        + (2...301).map { makeEntryJSON(id: $0, at: base.addingTimeInterval(Double($0) * 60), words: "w", answer: "a") }
        + [makeEntryJSON(id: 302, at: base.addingTimeInterval(20_000), words: "", answer: "Report", follows: 1)]
    let now = base.addingTimeInterval(30_000)
    let before = LifeThread(api: FakeLife(), cache: cache) { now }
    before.adoptFocusedExchange(
        try ThreadRead.parsed(#"{"items":[\#(items.joined(separator: ","))],"matchedEntryId":302}"#))
    await before.savesWritten()

    let restarted = LifeThread(api: FakeLife(), cache: cache) { now }
    #expect(!restarted.entries.contains { $0.entry == 1 })
    #expect(answersDrawn(restarted).last == "Report")
}

/// Regression late-reply-notification-opens-it: the tap landed on the newest ask instead, its ask loaded or not.
@MainActor @Test(arguments: [true, false]) func aLateReplyOpensFromItsNotification(isAskLoaded: Bool) throws {
    let base = Date(timeIntervalSince1970: 1_797_800_000)
    let thread = LifeThread(api: FakeLife(), cache: nil) { base }
    let ask = makeEntryJSON(id: 5, at: base.addingTimeInterval(-600), words: "Report daily", answer: "I will.")
    let report = makeEntryJSON(id: 91, at: base.addingTimeInterval(-60), words: "", answer: "Report", follows: 5)
    let newest = makeEntryJSON(id: 92, at: base, words: "Hello", answer: "Hi.")
    thread.adopt(
        try ThreadRead.parsed(#"{"items":[\#((isAskLoaded ? [ask, newest] : [newest]).joined(separator: ","))]}"#)
            .entries)

    thread.focusExchange(entryId: 91)
    thread.adoptFocusedExchange(try ThreadRead.parsed(#"{"items":[\#(report)],"matchedEntryId":91}"#))
    thread.resolvePendingExchangeReveal()
    guard case .entry(let row)? = thread.scroll.jump?.target else {
        Issue.record("Expected a jump to the report")
        return
    }
    #expect(thread.entry(id: row)?.answer == "Report")
    #expect(thread.timeline(calendar: .current).lines.contains { $0.turnID == row })
}

@MainActor @Test func aLateReplyLeavesWithTheAskHeDeleted() throws {
    let base = Date(timeIntervalSince1970: 1_797_800_000)
    let thread = LifeThread(api: FakeLife(), cache: nil) { base }
    let ask = makeEntryJSON(id: 5, at: base.addingTimeInterval(-600), words: "Report daily", answer: "I will.")
    let report = makeEntryJSON(id: 91, at: base, words: "", answer: "Report", follows: 5)
    let page = try ThreadRead.parsed(#"{"items":[\#(ask),\#(report)]}"#).entries
    thread.adopt(page)
    #expect(answersDrawn(thread) == ["I will.", "Report"])
    let after = try ThreadRead.parsed(#"{"items":[\#(report)],"deleted":[{"id":5}]}"#)
    thread.keep(read: "", at: base, deleted: after.deleted)
    thread.adopt(after.entries)
    #expect(answersDrawn(thread).isEmpty)
}
