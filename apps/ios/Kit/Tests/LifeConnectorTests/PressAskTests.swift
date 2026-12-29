import Foundation
import Glance
@testable import LifeThreadState
import LifeTransport
import LifeWire
import Synchronization
import Testing

private let buttonAt = Date(timeIntervalSince1970: 1_800_000_000)
private let buttonID = UUID().uuidString.lowercased()

@MainActor @Test func pressAskSendsOnlyPressAndScreenAndKeepsHeardWordsOffActivity() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":9,"replyEntry":8,"text":""}"# }
    let thread = LifeThread(api: life)
    var told: [AskedAsk] = []
    thread.onAskedChange = { if let ask = $0 { told.append(ask) } }
    thread.showPress(id: buttonID, at: buttonAt)
    #expect(thread.entries.first?.words == "")
    #expect(told.first?.id == UUID(uuidString: buttonID))
    let press = try #require(
        MainSessionRequest.Press(
            id: buttonID, at: buttonAt,
            turns: [
                .init(who: .owner, text: "Check tomorrow"), .init(who: .other, text: "Private words"),
            ]))
    await thread.sendPress(press, screen: .init())
    #expect(life.askedKeys.withLock { $0 } == [buttonID])
    let request = try #require(life.askedRequests.withLock { $0.first })
    let data = try JSONEncoder().encode(request)
    let json = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(Set(json.keys) == ["press", "screen"])
    let body = try #require(json["press"] as? [String: Any])
    #expect(Set(body.keys) == ["id", "at", "turns"])
    #expect(body["id"] as? String == buttonID)
    #expect(body["at"] as? String == "2027-01-15T08:00:00.000Z")
    #expect(
        body["turns"] as? [[String: String]] == [
            ["who": "owner", "text": "Check tomorrow"], ["who": "other", "text": "Private words"],
        ])
    #expect(thread.entries.first?.replyEntry == 8)
    var entry = try wireEntry(9, words: "Check tomorrow", answer: "", at: buttonAt)
    entry.pressId = buttonID
    entry.replyEntry = 8
    thread.adopt([entry])
    #expect(thread.entries.count == 1)
    #expect(thread.entries.first?.words == "Check tomorrow")
    #expect(told.allSatisfy { $0.words == PressCopy.pressed })
    #expect(PressCopy.pressed == "Pendant button pressed")
}

@MainActor @Test func pressAskErrorsLeaveOnlyRecordingAndSilentEntryHasCaption() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.timedOut }
    let thread = LifeThread(api: life)
    let press = try #require(MainSessionRequest.Press(id: buttonID, at: buttonAt, turns: []))
    thread.showPress(id: buttonID, at: buttonAt)
    await thread.sendWaiting(screen: .init())
    #expect(life.askedKeys.withLock { $0.isEmpty })
    await thread.sendPress(press, screen: .init())
    await thread.sendWaiting(screen: .init())
    #expect(life.askedKeys.withLock { $0 } == [buttonID])
    var entry = try wireEntry(7, words: "", answer: "At noon.", at: buttonAt)
    entry.pressId = buttonID
    thread.adopt([entry])
    #expect(thread.entries.count == 1)
    #expect(thread.entries.first?.words == "")
    #expect(thread.entries.first?.answer == "At noon.")
}

@Test func pressAskLimitsAndWakeDecisions() throws {
    var entry = try wireEntry(3, words: "")
    #expect(entry.releasesPress == nil)
    for reason in ["noRequest", "notYou", "voiceUnknown", "wordsFailed", "unknown"] {
        entry.markedWakeEnd = reason
        #expect(entry.releasesPress == (reason == "noRequest"))
    }
    #expect(try wireEntry(4, words: "Check tomorrow").releasesPress == false)
    let turn = MainSessionRequest.Press.Turn(who: .unsure, text: "Hi")
    #expect(MainSessionRequest.Press(id: buttonID, at: buttonAt, turns: Array(repeating: turn, count: 129)) == nil)
    #expect(
        MainSessionRequest.Press(
            id: buttonID, at: buttonAt,
            turns: [
                .init(who: .other, text: String(repeating: "a", count: 8_001))
            ]) == nil)
}

@MainActor @Test(arguments: [false, true]) func pressExpiryEndsActivityEvenAfterThinking(numbered: Bool) async throws {
    let life = FakeLife()
    life.asked = { progress in
        if numbered { progress(Data(#"{"kind":"thinking","entry":52}"#.utf8)) }
        throw MCPError.timedOut
    }
    let thread = LifeThread(api: life)
    var outside = AskedOutside()
    var ended = false
    thread.onAskedChange = { ask in
        for command in outside.follow(ask, isInFront: true) {
            if case .end = command { ended = true }
        }
    }
    thread.showPress(id: buttonID, at: buttonAt)
    let press = try #require(MainSessionRequest.Press(id: buttonID, at: buttonAt, turns: []))
    await thread.sendPress(press, screen: .init())
    #expect(thread.entries.first?.entry == (numbered ? 52 : nil))
    thread.expirePress(buttonID)
    #expect(thread.entries.count == 1)
    #expect(thread.entries.first?.answer == PressCopy.heardNothing)
    #expect(ended)
}

@MainActor @Test(arguments: [false, true]) func pressAndTypedActivitiesEndWithSharedReply(press: Bool) throws {
    let thread = LifeThread(api: FakeLife())
    var outside = AskedOutside()
    var ended = false
    thread.onAskedChange = { ask in
        for command in outside.follow(ask, isInFront: true) {
            if case .end = command { ended = true }
        }
    }
    if press {
        thread.showPress(id: buttonID, at: buttonAt)
    } else {
        thread.ask("And tomorrow?", screen: .init(), at: buttonAt, key: buttonID)
    }
    var joined = try wireEntry(9, words: "And tomorrow?", answer: "", at: buttonAt, askKey: press ? nil : buttonID)
    if press { joined.pressId = buttonID }
    joined.replyEntry = 8
    thread.adopt([try wireEntry(8, words: "Today?"), joined])
    #expect(!ended)
    var working = try wireEntry(
        9, words: "And tomorrow?", answer: "", at: buttonAt, handed: [["kind": "booking", "running": true]],
        askKey: joined.askKey)
    (working.pressId, working.replyEntry) = (joined.pressId, 8)
    let answered = try wireEntry(8, words: "Today?", answer: "Both days.")
    thread.adopt([answered, working])
    #expect(!ended)
    working.handed[0].running = false
    working.handed[0].activity = "reported"
    thread.adopt([answered, working])
    #expect(ended)
}

@MainActor @Test func aHeldButtonWaitsForItsWakesRecordedEnd() throws {
    let other = try wireEntry(1, words: "Something else", answer: "Done.", at: buttonAt)
    var ended = try wireEntry(2, words: "", at: buttonAt)
    ended.wakeStart = buttonAt
    #expect([other, ended].releasesPress(heldUnder: buttonAt, now: buttonAt) == nil)
    ended.markedWakeEnd = "notYou"
    #expect([other, ended].releasesPress(heldUnder: buttonAt, now: buttonAt) == false)
    ended.markedWakeEnd = "noRequest"
    #expect([other, ended].releasesPress(heldUnder: buttonAt, now: buttonAt) == true)
    #expect([other].releasesPress(heldUnder: buttonAt, now: buttonAt.addingTimeInterval(86_401)) == false)
}

@MainActor @Test func pausedPressEncodesIsPausedRefusesTurnsAndNeverShowsOnIt() async throws {
    let paused = try #require(MainSessionRequest.Press(id: buttonID, at: buttonAt, isPaused: true))
    let data = try JSONEncoder().encode(paused)
    let json = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(json["isPaused"] as? Bool == true)
    #expect((json["turns"] as? [Any])?.isEmpty == true)
    #expect(
        MainSessionRequest.Press(
            id: buttonID, at: buttonAt, turns: [.init(who: .owner, text: "Hello")], isPaused: true) == nil)
    #expect(PressCopy.pressed != "On it")
    #expect(PressCopy.processing != "On it")

    let life = FakeLife()
    life.asked = { _ in
        #"{"kind":"reply","entry":12,"text":"Your pendant is paused, so Life didn’t hear you."}"#
    }
    let thread = LifeThread(api: life)
    // Restored paused press not yet in pending creates its row and sends cleanly.
    let ok = await thread.sendPress(paused, at: buttonAt, screen: .init())
    #expect(ok)
    #expect(thread.entries.first?.isPendantPaused == true)
    #expect(thread.entries.first?.answer == PressCopy.pausedSentence)
}
