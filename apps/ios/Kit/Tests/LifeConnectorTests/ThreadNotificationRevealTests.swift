import Foundation
import LifeCache
@testable import LifeThreadState
import LifeWire
import Synchronization
import Testing

private func entryJSON(
    id: Int, date: Date, words: String, answer: String, answeredAt: Date, handed: String = "[]"
) -> String {
    """
    {"kind":"entry","id":\(id),"at":"\(date.ISO8601Format())","words":"\(words)","answer":"\(answer)",\
    "answeredAt":"\(answeredAt.ISO8601Format())","error":null,"follows":null,\
    "handed":\(handed),"reactions":[],"refs":[]}
    """
}

@MainActor @Test internal func tappingAThreadNotificationRevealsExactExchangeOnColdOpen() throws {
    let calendar: Calendar = .init(identifier: .gregorian)
    let entryAt: Date = .init(timeIntervalSince1970: 1_790_000_000)
    let coldOpenAt: Date = entryAt.addingTimeInterval(600)
    let life: FakeLife = .init()
    let thread: LifeThread = .init(api: life) { coldOpenAt }

    // Tap notification before network arrives -> pending reveal stays active.
    thread.focusExchange(entryId: 99, calendar: calendar)
    #expect(thread.hasPendingExchangeReveal == true)

    // Targeted read lands for entry 99 (including grounded progress / answer / Matter status).
    let entry: String = entryJSON(
        id: 99, date: entryAt, words: "When does my train leave?", answer: "Your train leaves at 18:42.",
        answeredAt: entryAt.addingTimeInterval(4),
        handed: #"[{"kind":"lookup","running":false,"matter":"mat_train","matterStatus":"open"}]"#)
    let focusedJSON: String = #"{"matchedEntryId":99,"items":[\#(entry)]}"#
    thread.adoptFocusedExchange(try ThreadRead.parsed(focusedJSON), calendar: calendar)
    #expect(thread.hasPendingExchangeReveal == false)
    let revealed: ThreadEntry = try #require(thread.entries.first { $0.entry == 99 })
    #expect(thread.scroll.jump?.target == .entry(revealed.id))
    #expect(revealed.handed?.first?.matterStatus == "open")
}

@MainActor @Test internal func tappingAThreadNotificationRevealsCachedExchangeAndSupportsRepeatTaps() throws {
    let calendar: Calendar = .init(identifier: .gregorian)
    let entryAt: Date = .init(timeIntervalSince1970: 1_790_000_000)
    let secondAt: Date = entryAt.addingTimeInterval(4_200)
    let life: FakeLife = .init()
    let warmThread: LifeThread = .init(api: life) { secondAt }
    let entry: String = entryJSON(
        id: 101, date: entryAt, words: "Cached ask", answer: "Cached answer.",
        answeredAt: entryAt.addingTimeInterval(2))
    let cachedJSON: String = #"{"items":[\#(entry)]}"#
    warmThread.adopt(try ThreadRead.parsed(cachedJSON).entries)
    warmThread.focusExchange(entryId: 101, calendar: calendar)
    let cachedRow: ThreadEntry = try #require(warmThread.entries.first { $0.entry == 101 })
    let firstJump = try #require(warmThread.scroll.jump)
    #expect(firstJump.target == .entry(cachedRow.id))

    // Repeat notification tap to the same entry emits a new jump token.
    warmThread.focusExchange(entryId: 101, calendar: calendar)
    let secondJump = try #require(warmThread.scroll.jump)
    #expect(secondJump.target == .entry(cachedRow.id))
    #expect(secondJump.token != firstJump.token)
}

@MainActor @Test internal func tappingAnOlderNotificationTargetSurvivesAFull300EntryCache() throws {
    let calendar: Calendar = .init(identifier: .gregorian)
    let baseAt: Date = .init(timeIntervalSince1970: 1_790_000_000)
    let life: FakeLife = .init()
    let thread: LifeThread = .init(api: life) { baseAt.addingTimeInterval(400_000) }

    // Pre-populate a full cache with 320 newer entries (IDs 1001...1320).
    let newerItems: String = (1001...1320).map { id in
        let timestamp: Date = baseAt.addingTimeInterval(Double(id) * 60)
        return entryJSON(id: id, date: timestamp, words: "Ask \(id)", answer: "Answer \(id)", answeredAt: timestamp)
    }.joined(separator: ",")
    thread.adopt(try ThreadRead.parsed("{\"items\":[\(newerItems)]}").entries)
    #expect(thread.entries.count == 320)

    // Tap a notification for much older entry #12 -> targeted read arrives and stays pinned in memory & disk.
    let oldAt: Date = baseAt.addingTimeInterval(12 * 60)
    let olderEntry: String = entryJSON(
        id: 12, date: oldAt, words: "Did the hotel confirm late checkout?",
        answer: "Yes, reception confirmed 13:00.", answeredAt: oldAt.addingTimeInterval(5),
        handed: #"[{"kind":"booking","running":false,"matter":"mat_hotel","matterStatus":"done"}]"#)
    let olderJSON: String = #"{"matchedEntryId":12,"items":[\#(olderEntry)]}"#
    thread.focusExchange(entryId: 12, calendar: calendar)
    thread.adoptFocusedExchange(try ThreadRead.parsed(olderJSON), calendar: calendar)
    #expect(thread.hasPendingExchangeReveal == false)
    let olderRow: ThreadEntry = try #require(thread.entries.first { $0.entry == 12 })
    #expect(thread.scroll.jump?.target == .entry(olderRow.id))
    #expect(olderRow.answer == "Yes, reception confirmed 13:00.")
}

@Test internal func handedWorkPresentationCoversRunningWaitingAndCompletedMatterStates() throws {
    let json: String = """
        {
          "items": [
            {
              "kind": "entry",
              "id": 200,
              "at": "2026-12-16T10:00:00Z",
              "words": "Handle the hotel and dentist",
              "answer": "On it.",
              "answeredAt": "2026-12-16T10:00:03Z",
              "error": null,
              "follows": null,
              "handed": [
                {"kind": "booking", "running": true, "matter": "mat_1", "matterStatus": "moving"},
                {"kind": "reply", "running": false, "matter": "mat_2", "matterStatus": "waiting_on_someone"},
                {"kind": "lookup", "running": false, "matter": "mat_3", "matterStatus": "done"},
                {"kind": "research", "running": false, "matter": "mat_4", "matterStatus": "stuck"},
                {"kind": "other", "running": false, "matter": null},
                {"kind": "other", "running": false, "activity": "failed"},
                {"kind": "other", "running": false, "activity": "reported"}
              ],
              "reactions": [],
              "refs": []
            }
          ]
        }
        """
    let read: ThreadRead = try ThreadRead.parsed(json)
    let handed: [ThreadWireEntry.Handed] = try #require(read.entries.first?.handed)
    #expect(
        handed.map(\.presentation) == [
            .underWay,
            .waitingOnSomeone("Waiting on someone"),
            .settled("Matter closed"),
            .status("Needs attention"),
            .assigned,
            .status("Agent run failed"),
            nil,
        ])
    // Explicit wait without a Matter shows its title and one clean next-check line (never internal wait memos).
    let waitJSON = """
        {
          "items": [{
            "kind": "entry", "id": 100, "at": "2026-12-25T15:41:00Z", "words": "Yes, tell me",
            "answer": "Deal.", "answeredAt": "2026-12-25T15:41:10Z", "error": null, "follows": null,
            "handed": [{
              "kind": "other", "running": false, "matter": null,
              "title": "Watching for the fix to go live",
              "waiting": true,
              "waitUntil": "2026-12-25T16:30:00Z"
            }, {
              "kind": "other", "running": false, "matter": null,
              "title": "Waiting on reply",
              "waiting": true
            }],
            "reactions": [], "refs": []
          }]
        }
        """
    let waitRead = try ThreadRead.parsed(waitJSON)
    let waitHanded = try #require(waitRead.entries.first?.handed.first)
    let eventWaitHanded = try #require(waitRead.entries.first?.handed.last)
    #expect(waitHanded.title == "Watching for the fix to go live")
    var utc = Calendar(identifier: .gregorian)
    utc.timeZone = TimeZone(secondsFromGMT: 0)!
    let now = try #require(ISO8601DateFormatter().date(from: "2026-12-25T15:45:00Z"))
    if case .waiting(let line) = waitHanded.presentation(at: now, calendar: utc) {
        #expect(line.hasPrefix("Next check ") && !line.contains("·"))
    } else {
        Issue.record("Expected explicit wait presentation")
    }
    #expect(eventWaitHanded.presentation(at: now, calendar: utc) == .waiting("Waiting"))
}

private func threadNotificationRead(answer: String = "null", error: String = "null", key: String = "null") throws
    -> ThreadRead
{
    let json: String = """
        {
          "matchedEntryId": 50,
          "items": [{
            "kind": "entry", "id": 50, "askKey": \(key), "at": "2026-12-16T10:00:00Z",
            "words": null, "answer": \(answer), "answeredAt": null,
            "error": \(error), "follows": null, "handed": [],
            "progress": null, "reactions": [], "refs": []
          }]
        }
        """
    return try ThreadRead.parsed(json)
}

@Test internal func threadNotificationPreviewPreservesNonLifeFenceStrippingAndExactClipping() throws {
    // Non-life fenced code block and ```swift block are both stripped completely.
    let plainFence: ThreadNotification = try #require(
        ThreadNotification.of(
            kind: "thread.answered",
            read: try threadNotificationRead(answer: #""Run this:\n```\nnpm install\n```\nDone.""#)))
    #expect(plainFence.body == "Run this: Done.")

    let swiftFence: ThreadNotification = try #require(
        ThreadNotification.of(
            kind: "thread.answered",
            read: try threadNotificationRead(answer: #""Look:\n```swift\nlet x = 1\n```\nAfter.""#)))
    #expect(swiftFence.body == "Look: After.")

    // Long answer (>180 chars) truncates mid-word at 179 chars + "…".
    let longText: String = String(repeating: "word ", count: 35) + "alphabetical"
    let longPreview: ThreadNotification = try #require(
        ThreadNotification.of(
            kind: "thread.answered", read: try threadNotificationRead(answer: "\"\(longText)\"")))
    #expect(longPreview.body.hasSuffix("…"))
    #expect(longPreview.body.count == 180)
    #expect(longPreview.body.hasSuffix(" word alph…"))

    // Error with newline preserves the newline (not flattened to a space) and trims outer whitespace.
    let newlineError: ThreadNotification = try #require(
        ThreadNotification.of(
            kind: "thread.failed", read: try threadNotificationRead(error: #""First line\nSecond line ""#)))
    #expect(newlineError.title == "Life couldn’t finish this")
    #expect(newlineError.body == "First line\nSecond line")

    // A reason that opens with a short sentence says it itself, never under a title that says something else.
    let refused: ThreadNotification = try #require(
        ThreadNotification.of(
            kind: "thread.failed",
            read: try threadNotificationRead(
                error: #""Life didn’t recognize your voice. Say “Hey Life” to try again.""#)))
    #expect(refused.title == "Life didn’t recognize your voice")
    #expect(refused.body == "Say “Hey Life” to try again.")

    // Nothing before the stop is no title.
    let bare: ThreadNotification = try #require(
        ThreadNotification.of(kind: "thread.failed", read: try threadNotificationRead(error: #"". Try again.""#)))
    #expect(bare.title == "Life couldn’t finish this")
    #expect(bare.body == ". Try again.")
}

@Test internal func notificationWordingFollowsResolvedStateAndPairing() throws {
    let suite: String = "wording-\(UUID())"
    let defaults: UserDefaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let origin: URL = try #require(URL(string: "https://example.test"))
    let preview: ThreadNotification = try #require(
        ThreadNotification.of(kind: "thread.heard", read: try threadNotificationRead(answer: #""Ready {original}""#)))
    func words(_ client: String, at url: URL) -> NotificationWording? {
        NotificationWording.read(kind: preview.kind, origin: url, client: client, defaults: defaults)
    }
    #expect(words("a", at: origin) == nil)
    NotificationWording.save(
        .record(["answer": .record(["body": .string("Done! {original}")])]),
        origin: origin, client: "a", defaults: defaults)
    let custom: NotificationWording = try #require(words("a", at: origin))
    #expect(custom.title(of: preview.title) == preview.title)
    #expect(custom.body(of: preview.body) == "Done! Ready {original}")
    #expect(words("b", at: origin) == nil)
    let other: URL = try #require(URL(string: "https://other.test"))
    #expect(words("a", at: other) == nil)
    NotificationWording.save(.record([:]), origin: origin, client: "a", defaults: defaults)
    #expect(words("a", at: origin) == nil)
}

// Regression case: empty-opening-clocks
// The first exchange carries its day and no clock stacks before it: the pure chat timeline emits chronological
// turns with day marks only (no sitting/clock visit markers).
@Test internal func timelineShowsChronologicalTurnsWithDayMarksOnly() throws {
    let minute: TimeInterval = 60
    let calendar: Calendar = .init(identifier: .gregorian)
    let start: Date = calendar.startOfDay(for: Date(timeIntervalSince1970: 1_795_111_200)) + 60 * minute
    let first: ThreadEntry = .init(id: UUID(), at: start + 15 * minute, words: "First", key: "", phase: .answered)
    let next: ThreadEntry = .init(id: UUID(), at: start + 35 * minute, words: "Next", key: "", phase: .answered)
    let timeline: ThreadTimeline = .init(entries: [first, next], lateReplies: { _ in [] }, calendar: calendar)
    #expect(timeline.lines.count == 2)
    #expect(timeline.latest == next.id)
    #expect(
        timeline.lines.first
            == .turn(
                .init(entry: first, origin: nil), day: .day(first.at, zone: nil), isDayApart: false, isApart: false)
    )
    #expect(
        timeline.lines.last
            == .turn(.init(entry: next, origin: nil), day: nil, isDayApart: true, isApart: true)
    )
}

@MainActor @Test internal func offlineNotificationStopSurvivesRelaunch() async throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: dir) }
    let cache = ReadCache(directory: dir)
    let api = FakeLife()
    api.conversationPage = { _, _, _ in throw MCPError.offline }
    let thread = LifeThread(api: api, cache: cache)
    thread.canReconnect = false
    let paired = PairedLife(origin: lifeA, clientID: "one", generation: 1)
    let route = NotificationRoute.thread(
        pushId: "0123456789abcdef", entryId: 50, life: lifeA.absoluteString, client: "one")
    #expect(await thread.actOnNotification(.stop, route: route, paired: paired) == false)
    await thread.savesWritten()
    #expect(api.askedKeys.withLock { $0.isEmpty })
    let online = FakeLife()
    online.notifiedRead = try threadNotificationRead(key: #""entry_abcdef012345""#)
    online.asked = { _ in #"{"done":true}"# }
    let restored = LifeThread(api: online, cache: cache)
    await restored.sendWaiting(screen: MainSessionScreen())
    await restored.sendWaiting(screen: MainSessionScreen())
    #expect(online.askedKeys.withLock { $0 } == ["entry_abcdef012345"])
    await restored.savesWritten()
}

@MainActor @Test internal func notifiedExchangeBindsReplyAndStopToThePairedMatch() async throws {
    let api = FakeLife()
    let thread = LifeThread(api: api) { Date() }
    let paired = PairedLife(origin: lifeA, clientID: "one", generation: 1)
    func route(_ id: Int = 50, _ client: String = "one") -> NotificationRoute {
        .thread(pushId: "0123456789abcdef", entryId: id, life: lifeA.absoluteString, client: client)
    }
    let key = #""entry_abcdef012345""#
    api.notifiedRead = try threadNotificationRead(key: key)
    #expect(await thread.actOnNotification(.stop, route: route(51), paired: paired) == false)
    #expect(await thread.actOnNotification(.reply("No"), route: route(50, "other"), paired: paired) == false)
    api.asked = { _ in #"{"done":true}"# }
    #expect(await thread.actOnNotification(.stop, route: route(), paired: paired))
    api.notifiedRead = try threadNotificationRead(answer: #""Done""#, key: key)
    #expect(await thread.actOnNotification(.stop, route: route(), paired: paired) == false)
    #expect(api.askedKeys.withLock { $0 } == ["entry_abcdef012345"])
    #expect(await thread.actOnNotification(.reply("   "), route: route(), paired: paired) == false)
    #expect(await thread.actOnNotification(.reply("And tomorrow?"), route: route(), paired: paired))
    #expect(thread.entries.last?.words == "And tomorrow?")
    #expect(thread.entries.last?.screen?.title == "Reply to #50 · Life: Done")
    #expect(thread.entries.last?.key != "entry_abcdef012345")
    api.notifiedRead = try threadNotificationRead()
    #expect(await thread.actOnNotification(.stop, route: route(), paired: paired) == false)
}

@MainActor @Test internal func notifiedExchangeRepliesToTypedAndKeylessResults() async throws {
    let api = FakeLife()
    let thread = LifeThread(api: api) { Date() }
    let paired = PairedLife(origin: lifeA, clientID: "one", generation: 1)
    let route = NotificationRoute.thread(
        pushId: "0123456789abcdef", entryId: 50, life: lifeA.absoluteString, client: "one")
    for key in ["null", #""00000000-0000-0000-0000-000000000051""#] {
        api.notifiedRead = try threadNotificationRead(answer: #""Watered the plants""#, key: key)
        #expect(await thread.actOnNotification(.reply("Which ones?"), route: route, paired: paired))
        #expect(thread.entries.last?.screen?.title == "Reply to #50 · Life: Watered the plants")
        #expect(thread.entries.last?.words == "Which ones?")
        #expect(await thread.actOnNotification(.stop, route: route, paired: paired) == false)
    }
}

/// Regression case `reminder-reply-offline-lost-his-words`.
@MainActor @Test internal func aReplyWithNoEntryToReadIsKeptInTheChat() async throws {
    let api = FakeLife()
    let thread = LifeThread(api: api) { Date() }
    let paired = PairedLife(origin: lifeA, clientID: "one", generation: 1)
    let route = NotificationRoute.thread(
        pushId: "0123456789abcdef", entryId: nil, life: lifeA.absoluteString, client: "one")
    #expect(
        await thread.actOnNotification(.reply("Make it 11", about: "Call the bakery"), route: route, paired: paired))
    #expect(thread.entries.last?.words == "Make it 11")
    #expect(thread.entries.last?.screen?.title == "Reply to the reminder: Call the bakery")
}
